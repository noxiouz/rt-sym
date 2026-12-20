use rt_sym::diagram::standalone::{export_native, export_wasm};
use rt_sym::experiment::ExperimentPlan;
use rt_sym::solver::{ForwardEuler, RungeKutta4};
use rt_sym::Document;
use std::error::Error;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::Path;

mod export_preview;

const USAGE: &str = "usage: rt-sym-export [--target native|wasm] MODEL.json NEW_OUTPUT_DIRECTORY
       rt-sym-export [--target native|wasm] --preview --solver euler|rk4 --step SECONDS --steps COUNT [--experiment PLAN.json] MODEL.json
Preview a positive finite interval for 1 to 10000 steps without building an artifact.";

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    // Reserve preview before interpreting positional paths. Ordinary export
    // consumes its destination literally, including names starting with '-'.
    if args.iter().any(|arg| arg == "--preview") {
        return preview(args);
    }
    let (target, model, destination) = match args.as_slice() {
        [first, ..] if first == "--help" || first == "-h" => {
            println!("{USAGE}");
            return Ok(());
        }
        [flag, name, model, destination] if flag == "--target" => {
            (target(name)?, model, destination)
        }
        [model, destination] if model != "--target" => ("native", model, destination),
        _ => return Err(USAGE.into()),
    };
    let document = Document::from_json(&read("model", model)?)?;
    let artifact = if target == "wasm" {
        export_wasm(&document, destination)?
    } else {
        export_native(&document, destination)?
    };
    println!("{}", artifact.display());
    Ok(())
}

fn target(name: &OsStr) -> Result<&str, String> {
    match name.to_str() {
        Some(name @ ("native" | "wasm")) => Ok(name),
        _ => Err(format!("unsupported export target {name:?}")),
    }
}

fn read(kind: &str, path: &OsStr) -> Result<String, String> {
    fs::read_to_string(path).map_err(|error| {
        format!(
            "could not read {kind} {}: {error}",
            Path::new(path).display()
        )
    })
}

fn preview(args: Vec<OsString>) -> Result<(), Box<dyn Error>> {
    let mut args = args.into_iter();
    let mut paths = Vec::new();
    let mut preview = false;
    let (mut name, mut solver, mut step, mut steps, mut experiment) =
        (None, None, None, None, None);
    while let Some(arg) = args.next() {
        let option = match arg.to_str() {
            Some("--help" | "-h") => {
                println!("{USAGE}");
                return Ok(());
            }
            Some("--preview") => {
                if preview {
                    return Err("duplicate --preview".into());
                }
                preview = true;
                continue;
            }
            Some("--target") => &mut name,
            Some("--solver") => &mut solver,
            Some("--step") => &mut step,
            Some("--steps") => &mut steps,
            Some("--experiment") => &mut experiment,
            Some(flag) if flag.starts_with("--") => {
                return Err(format!("unknown option {flag}").into())
            }
            _ => {
                paths.push(arg);
                continue;
            }
        };
        if option.is_some() {
            return Err(format!("duplicate {arg:?}").into());
        }
        *option = Some(
            args.next()
                .filter(|value| !value.is_empty() && !value.as_encoded_bytes().starts_with(b"--"))
                .ok_or_else(|| format!("expected a value after {arg:?}"))?,
        );
    }
    let target = target(name.as_deref().unwrap_or("native".as_ref()))?;
    let [model] = paths.as_slice() else {
        return Err("preview requires one MODEL.json and takes no output directory".into());
    };
    let solver = solver.ok_or("preview requires --solver euler|rk4")?;
    let step = step
        .and_then(|v| v.to_str()?.parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v > 0.0)
        .ok_or("preview requires a finite positive --step in seconds")?;
    let steps = steps
        .and_then(|v| v.to_str()?.parse::<usize>().ok())
        .filter(|v| (1..=export_preview::MAX_STEPS).contains(v))
        .ok_or("preview requires --steps between 1 and 10000")?;
    let document = Document::from_json(&read("model", model)?)?;
    let plan = if let Some(path) = experiment {
        Some(ExperimentPlan::from_json(&read("experiment", &path)?)?)
    } else {
        None
    };
    match solver.to_str() {
        Some("euler") => {
            export_preview::run(&document, target, ForwardEuler, "euler", step, steps, plan)?
        }
        Some("rk4") => {
            export_preview::run(&document, target, RungeKutta4, "rk4", step, steps, plan)?
        }
        _ => {
            return Err(
                format!("unsupported standalone solver {solver:?}, expected euler or rk4").into(),
            )
        }
    }
    Ok(())
}
