use rt_sym::diagram::standalone::{export_native, export_wasm};
use rt_sym::Document;
use std::error::Error;
use std::fs;

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let usage = "usage: rt-sym-export [--target native|wasm] MODEL.json NEW_OUTPUT_DIRECTORY";
    let first = args.next().ok_or(usage)?;
    if first == "--help" || first == "-h" {
        println!("{usage}");
        return Ok(());
    }
    let (wasm, model) = if first == "--target" {
        let target = args.next().ok_or(usage)?;
        let wasm = match target.to_str() {
            Some("native") => false,
            Some("wasm") => true,
            _ => return Err(format!("unsupported export target {target:?}\n{usage}").into()),
        };
        (wasm, args.next().ok_or(usage)?)
    } else {
        (false, first)
    };
    let destination = args.next().ok_or(usage)?;
    if args.next().is_some() {
        return Err(usage.into());
    }
    let document = Document::from_json(&fs::read_to_string(model)?)?;
    let artifact = if wasm {
        export_wasm(&document, destination)?
    } else {
        export_native(&document, destination)?
    };
    println!("{}", artifact.display());
    Ok(())
}
