//! Generate a native library from the same resolved graph used by the solver.

use super::plan::{NumericInstruction, NumericOp, PidOutput, Value};
use super::{CompiledDiagram, QualifiedName};
use crate::equations::Binary;
use crate::Document;
use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::Write;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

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
    fs::write(&source, generate(&diagram))?;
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

fn generate(diagram: &CompiledDiagram) -> String {
    let mut source = include_str!("runtime.rs").to_owned();
    source.push_str("\nmod rk4 {\n");
    source.push_str(include_str!("../solver/rk4.rs"));
    source.push_str("}\n");
    source.push_str("\n#[allow(dead_code)]\nmod delay {\n");
    source.push_str(include_str!("../delay.rs"));
    source.push_str("}\n");
    source.push_str("\n#[allow(dead_code)]\nmod pid {\n");
    source.push_str(include_str!("../pid.rs"));
    source.push_str("}\n");
    source.push_str("\n#[allow(dead_code)]\nmod sine {\n");
    source.push_str(include_str!("../sine.rs"));
    source.push_str("}\n");
    source.push_str("\n#[allow(dead_code)]\nmod sampled_signal {\n");
    source.push_str(include_str!("../sampled_signal.rs"));
    source.push_str("}\n");
    for (name, values) in [
        ("INITIAL_STATE", diagram.initial_state.as_slice()),
        ("PARAMETERS", diagram.parameters.as_slice()),
    ] {
        let values = values
            .iter()
            .map(|&value| literal(value))
            .collect::<Vec<_>>();
        writeln!(source, "const {name}: &[f64] = &[{}];", values.join(", ")).unwrap();
    }
    writeln!(
        source,
        "const SIGNAL_COUNT: usize = {};",
        diagram.plan.outputs.len()
    )
    .unwrap();
    let minimum_delay = diagram
        .delay_limit
        .as_ref()
        .map_or(f64::INFINITY, |(delay, _)| *delay);
    writeln!(
        source,
        "const MINIMUM_DELAY: f64 = {};",
        literal(minimum_delay)
    )
    .unwrap();
    source.push_str("const DELAY_CAPTURES: &[DelayCapture] = &[\n");
    for capture in &diagram.plan.delays {
        writeln!(
            source,
            "    DelayCapture {{ input: {}, output: {}, delay: {} }},",
            capture.input, capture.output, capture.delay
        )
        .unwrap();
    }
    source.push_str("];\nconst UNIT_CAPTURES: &[UnitCapture] = &[\n");
    for capture in &diagram.plan.units {
        writeln!(
            source,
            "    UnitCapture {{ history: {}, input: {}, output: {} }},",
            capture.history, capture.input, capture.output
        )
        .unwrap();
    }
    source.push_str("];\n");
    writeln!(
        source,
        "const HISTORY_COUNT: usize = {};",
        diagram.plan.history_count
    )
    .unwrap();
    write_names(&mut source, "SIGNAL_NAMES", &diagram.names.signals);
    write_names(&mut source, "STATE_NAMES", &diagram.names.states);

    source.push_str(
        "#[allow(unused_variables)]\nfn evaluate_model(time: f64, state: &[f64], \
         history: &[Option<Sample>], delays: &[DelayHistory], phase: SamplePhase, endpoint: &mut Endpoint) -> Result<(), i32> {\n",
    );
    for output in &diagram.plan.outputs {
        write_assignment(
            &mut source,
            &format!("endpoint.signals[{}]", output.slot),
            &output.operation,
        );
    }
    for derivative in &diagram.plan.derivatives {
        write_assignment(
            &mut source,
            &format!("endpoint.rates[{}]", derivative.slot),
            &derivative.operation,
        );
    }
    source.push_str("    Ok(())\n}\n");
    source
}

fn literal(value: f64) -> String {
    format!("f64::from_bits(0x{:016x})", value.to_bits())
}

fn read(value: Value) -> String {
    match value {
        Value::Signal(slot) => format!("endpoint.signals[{slot}]"),
        Value::Parameter(slot) => format!("PARAMETERS[{slot}]"),
        Value::State(slot) => format!("state[{slot}]"),
    }
}

fn write_names(source: &mut String, table: &str, names: &BTreeMap<Arc<QualifiedName>, usize>) {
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

fn write_assignment(source: &mut String, destination: &str, operation: &NumericOp) {
    match operation {
        NumericOp::Read(value) => {
            writeln!(source, "    {destination} = {};", read(*value)).unwrap()
        }
        NumericOp::Step {
            time,
            before,
            after,
        } => {
            writeln!(source, "    {destination} = if time < PARAMETERS[{time}] {{ PARAMETERS[{before}] }} else {{ PARAMETERS[{after}] }};").unwrap();
        }
        NumericOp::Sine {
            amplitude,
            frequency,
            phase,
            offset,
        } => {
            writeln!(
                source,
                "    {destination} = sine::evaluate(time, PARAMETERS[{amplitude}], PARAMETERS[{frequency}], PARAMETERS[{phase}], PARAMETERS[{offset}]).map_err(|_| NUMERICAL_ERROR)?;"
            ).unwrap();
        }
        NumericOp::SampledSignal(table) => {
            writeln!(
                source,
                "    {destination} = {{\n        static KNOTS: &[(f64, f64)] = &["
            )
            .unwrap();
            for &(time, value) in &table.knots {
                writeln!(
                    source,
                    "            ({}, {}),",
                    literal(time),
                    literal(value)
                )
                .unwrap();
            }
            writeln!(
                source,
                "        ];\n        sampled_signal::evaluate(time, KNOTS, sampled_signal::Interpolation::{:?})\n    }};",
                table.interpolation
            )
            .unwrap();
        }
        NumericOp::Gain { factor, input } => {
            writeln!(
                source,
                "    {destination} = finite(PARAMETERS[{factor}] * endpoint.signals[{input}])?;"
            )
            .unwrap();
        }
        NumericOp::Saturation {
            input,
            lower,
            upper,
        } => {
            writeln!(
                source,
                "    {destination} = endpoint.signals[{input}].clamp(PARAMETERS[{lower}], PARAMETERS[{upper}]);"
            )
            .unwrap();
        }
        NumericOp::DeadZone {
            input,
            lower,
            upper,
        } => {
            writeln!(
                source,
                "    {destination} = {{ let input = endpoint.signals[{input}]; finite(input - input.clamp(PARAMETERS[{lower}], PARAMETERS[{upper}]))? }};"
            )
            .unwrap();
        }
        NumericOp::Sum(terms) => {
            source.push_str("    let mut sum = 0.0_f64;\n");
            for (parameter, input) in terms {
                writeln!(
                    source,
                    "    sum += PARAMETERS[{parameter}] * endpoint.signals[{input}];"
                )
                .unwrap();
            }
            writeln!(source, "    {destination} = finite(sum)?;").unwrap();
        }
        NumericOp::Linear(terms) => {
            source.push_str("    let mut sum = 0.0_f64;\n");
            for &(coefficient, operand) in terms {
                writeln!(
                    source,
                    "    sum += {} * {};",
                    literal(coefficient),
                    read(operand)
                )
                .unwrap();
            }
            writeln!(source, "    {destination} = finite(sum)?;").unwrap();
        }
        NumericOp::PidOutput(slots) => {
            let PidOutput {
                input,
                integral,
                filter,
                kp,
                ki,
                kd,
                tau,
            } = **slots;
            writeln!(
                source,
                "    {destination} = finite(pid::Gains {{ kp: PARAMETERS[{kp}], ki: PARAMETERS[{ki}], kd: PARAMETERS[{kd}], tau: PARAMETERS[{tau}] }}.output(endpoint.signals[{input}], || Ok::<_, i32>(state[{integral}]), || Ok(state[{filter}]))?)?;"
            ).unwrap();
        }
        NumericOp::PidIntegral { input, ki } => {
            writeln!(source, "    {destination} = pid::integral_rate(endpoint.signals[{input}], PARAMETERS[{ki}]);").unwrap();
        }
        NumericOp::PidFilter {
            input,
            filter,
            kd,
            tau,
        } => {
            writeln!(source, "    {destination} = finite(pid::filter_rate(endpoint.signals[{input}], PARAMETERS[{kd}], PARAMETERS[{tau}], || Ok::<_, i32>(state[{filter}]))?)?;").unwrap();
        }
        NumericOp::Differentiator { input, history } => {
            writeln!(source, "    let sample = sample_at(time, endpoint.signals[{input}], history[{history}])?;\n    {destination} = sample.output;\n    endpoint.history[{history}] = Some(sample);").unwrap();
        }
        NumericOp::TransportDelay {
            history,
            delay,
            initial,
        } => {
            writeln!(source, "    {destination} = match delays.get({history}) {{ Some(history) => history.output(time, PARAMETERS[{delay}], PARAMETERS[{initial}]).map_err(|_| NUMERICAL_ERROR)?, None => PARAMETERS[{initial}] }};").unwrap();
        }
        NumericOp::UnitDelay { history, initial } => {
            writeln!(source, "    {destination} = Sample::unit_delay_output(history[{history}], time, PARAMETERS[{initial}], phase).map_err(|_| NUMERICAL_ERROR)?;").unwrap();
        }
        NumericOp::Expression { instructions, .. } => {
            write_expression(source, instructions, destination)
        }
    }
}

fn write_expression(source: &mut String, instructions: &[NumericInstruction], destination: &str) {
    source.push_str("    {\n");
    let mut stack = Vec::new();
    for (index, instruction) in instructions.iter().enumerate() {
        let operand = match instruction {
            NumericInstruction::Literal(number) => literal(*number),
            NumericInstruction::Read(value) => read(*value),
            NumericInstruction::Negate => {
                format!("-{}", stack.pop().expect("compiled unary operand"))
            }
            NumericInstruction::Binary(operation) => {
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
}
