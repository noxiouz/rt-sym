//! Generate a native library from the same resolved graph used by the solver.

use super::{CompiledDiagram, Executable, Leaf, Output, QualifiedName};
use crate::blocks::Operation;
use crate::equations::{Binary, EquationInstance, Instruction, Operand, Target};
use crate::Document;
use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::Write;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

/// Build a host-native library and C header in a new destination directory.
/// The exporter invokes `rustc` on the host and uses only the standard library.
pub fn export_native(
    document: &Document,
    destination: impl AsRef<Path>,
) -> Result<PathBuf, Box<dyn Error>> {
    let diagram = CompiledDiagram::compile(document)?;
    let destination = destination.as_ref();
    require_new_destination(destination)?;
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty());
    let mut stage = StagingDirectory::create(parent.unwrap_or_else(|| Path::new(".")))?;
    let source = stage.path.join("model.rs");
    fs::write(&source, generate(&diagram)?)?;
    let library = format!(
        "{}rt_sym_model{}",
        std::env::consts::DLL_PREFIX,
        std::env::consts::DLL_SUFFIX
    );
    let rustc = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
    let mut compiler = Command::new(rustc);
    compiler.args([
        "--edition=2021",
        "--crate-type=cdylib",
        "--crate-name=rt_sym_model",
        "-C",
        "opt-level=2",
        "-C",
        "panic=abort",
    ]);
    #[cfg(target_os = "macos")]
    compiler
        .arg("-C")
        .arg(format!("link-arg=-Wl,-install_name,@rpath/{library}"));
    let library_path = stage.path.join(&library);
    let result = compiler
        .arg(&source)
        .arg("-o")
        .arg(&library_path)
        .output()?;
    if !result.status.success() {
        return Err(io::Error::other(format!(
            "rustc failed with {}\n{}",
            result.status,
            String::from_utf8_lossy(&result.stderr)
        ))
        .into());
    }
    if !fs::symlink_metadata(&library_path)
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() > 0)
    {
        return Err(io::Error::other(format!(
            "rustc reported success without producing a nonempty regular library: {}",
            library_path.display()
        ))
        .into());
    }
    fs::remove_file(source)?;
    fs::write(
        stage.path.join("rt_sym_model.h"),
        include_str!("rt_sym_model.h"),
    )?;
    require_new_destination(destination)?;
    fs::rename(&stage.path, destination)?;
    stage.published = true;
    Ok(destination.join(library))
}

fn require_new_destination(destination: &Path) -> io::Result<()> {
    match fs::symlink_metadata(destination) {
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!(
                "export destination already exists: {}",
                destination.display()
            ),
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

struct StagingDirectory {
    path: PathBuf,
    published: bool,
}

impl StagingDirectory {
    fn create(parent: &Path) -> io::Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        loop {
            let index = NEXT.fetch_add(1, Ordering::Relaxed);
            let path = parent.join(format!(".rt-sym-export-{}-{index}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => {
                    return Ok(Self {
                        path,
                        published: false,
                    });
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
    }
}

impl Drop for StagingDirectory {
    fn drop(&mut self) {
        if !self.published {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

fn generate(diagram: &CompiledDiagram) -> Result<String, crate::blocks::BlockError> {
    let mut source = include_str!("runtime.rs").to_owned();
    let initial = diagram
        .initial_state
        .iter()
        .map(|&value| literal(value))
        .collect::<Vec<_>>();
    writeln!(
        source,
        "const INITIAL_STATE: &[f64] = &[{}];",
        initial.join(", ")
    )
    .unwrap();
    writeln!(
        source,
        "const SIGNAL_COUNT: usize = {};",
        diagram.outputs.len()
    )
    .unwrap();
    write_names(&mut source, "SIGNAL_NAMES", &diagram.signal_slots);
    write_names(&mut source, "STATE_NAMES", &diagram.state_slots);

    source.push_str(
        "#[allow(unused_variables)]\nfn evaluate_model(time: f64, state: &[f64], \
         history: &[Option<Sample>], endpoint: &mut Endpoint) -> Result<(), i32> {\n",
    );
    let mut sampled = 0;
    for &slot in &diagram.order {
        let output = &diagram.outputs[slot];
        let leaf = &diagram.leaves[output.leaf];
        let destination = format!("endpoint.signals[{slot}]");
        match &leaf.block {
            Executable::BuiltIn(block) => {
                let (operation, parameters) = block.resolved_operation();
                match operation {
                    Operation::Scope => unreachable!("scope has no scheduled output"),
                    Operation::Differentiator => {
                        let input = output_input(output, "u");
                        writeln!(source, "    let sample = sample_at(time, {input}, history[{sampled}])?;\n    {destination} = sample.output;\n    endpoint.history[{sampled}] = Some(sample);").unwrap();
                        sampled += 1;
                    }
                    Operation::SignedSum => {
                        source.push_str("    let mut sum = 0.0_f64;\n");
                        for (name, &sign) in parameters {
                            let input = output_input(output, name);
                            writeln!(source, "    sum += {} * {input};", literal(sign)).unwrap();
                        }
                        writeln!(source, "    {destination} = finite(sum)?;").unwrap();
                    }
                    Operation::Constant => {
                        writeln!(
                            source,
                            "    {destination} = {};",
                            literal(parameters["value"])
                        )
                        .unwrap();
                    }
                    Operation::Step => {
                        writeln!(
                            source,
                            "    {destination} = if time < {} {{ {} }} else {{ {} }};",
                            literal(parameters["time"]),
                            literal(parameters["before"]),
                            literal(parameters["after"])
                        )
                        .unwrap();
                    }
                    Operation::Gain => {
                        writeln!(
                            source,
                            "    {destination} = finite({} * {})?;",
                            literal(parameters["gain"]),
                            output_input(output, "u")
                        )
                        .unwrap();
                    }
                    Operation::Integrator => {
                        writeln!(source, "    {destination} = state[{}];", leaf.states["x"])
                            .unwrap();
                    }
                }
            }
            Executable::Equation(block) => {
                write_expression(
                    &mut source,
                    block,
                    leaf,
                    Target::Output,
                    &output.name.member,
                    &destination,
                )?;
            }
        }
    }
    for leaf in &diagram.leaves {
        for (name, &slot) in &leaf.states {
            let destination = format!("endpoint.rates[{slot}]");
            match &leaf.block {
                Executable::BuiltIn(_) => {
                    writeln!(
                        source,
                        "    {destination} = endpoint.signals[{}];",
                        leaf.inputs["u"]
                    )
                    .unwrap();
                }
                Executable::Equation(block) => {
                    write_expression(
                        &mut source,
                        block,
                        leaf,
                        Target::Derivative,
                        name,
                        &destination,
                    )?;
                }
            }
        }
    }
    source.push_str("    Ok(())\n}\n");
    writeln!(source, "const HISTORY_COUNT: usize = {sampled};").unwrap();
    Ok(source)
}

fn literal(value: f64) -> String {
    format!("f64::from_bits(0x{:016x})", value.to_bits())
}

fn output_input(output: &Output, name: &str) -> String {
    format!("endpoint.signals[{}]", output.inputs[name])
}

fn write_names(source: &mut String, table: &str, names: &BTreeMap<QualifiedName, usize>) {
    writeln!(source, "const {table}: &[Name] = &[").unwrap();
    for (name, slot) in names {
        // Rust debug string syntax escapes quotes, NULs, and other control characters.
        writeln!(
            source,
            "    Name {{ path: &{:?}, member: {:?}, slot: {slot} }},",
            name.instance, name.member
        )
        .unwrap();
    }
    source.push_str("];\n");
}

fn write_expression(
    source: &mut String,
    block: &EquationInstance,
    leaf: &Leaf,
    target: Target,
    name: &str,
    destination: &str,
) -> Result<(), crate::blocks::BlockError> {
    let (instructions, parameters) = block.resolved_expression(target, name)?;
    source.push_str("    {\n");
    let mut stack = Vec::new();
    for (index, instruction) in instructions.iter().enumerate() {
        let operand = match instruction {
            Instruction::Literal(number) => literal(*number),
            Instruction::Read(Operand::Input, name) => {
                format!("endpoint.signals[{}]", leaf.inputs[name])
            }
            Instruction::Read(Operand::Parameter, name) => literal(parameters[name]),
            Instruction::Read(Operand::State, name) => format!("state[{}]", leaf.states[name]),
            Instruction::Negate => format!("-{}", stack.pop().expect("compiled unary operand")),
            Instruction::Binary(operation) => {
                let right = stack.pop().expect("compiled right operand");
                let left = stack.pop().expect("compiled left operand");
                let operator = match operation {
                    Binary::Add => '+',
                    Binary::Subtract => '-',
                    Binary::Multiply => '*',
                    Binary::Divide => '/',
                };
                format!("finite({left} {operator} {right})?")
            }
        };
        let slot = format!("value_{index}");
        writeln!(source, "        let {slot} = {operand};").unwrap();
        stack.push(slot);
    }
    writeln!(
        source,
        "        {destination} = {};\n    }}",
        stack.pop().expect("compiled equation result")
    )
    .unwrap();
    Ok(())
}
