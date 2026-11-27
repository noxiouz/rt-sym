use rt_sym::diagram::standalone::export_native;
use rt_sym::Document;
use std::error::Error;
use std::fs;

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args_os().skip(1);
    let usage = "usage: rt-sym-export MODEL.json NEW_OUTPUT_DIRECTORY";
    let model = args.next().ok_or(usage)?;
    if model == "--help" || model == "-h" {
        println!("{usage}");
        return Ok(());
    }
    let destination = args.next().ok_or(usage)?;
    if args.next().is_some() {
        return Err(usage.into());
    }
    let document = Document::from_json(&fs::read_to_string(model)?)?;
    println!("{}", export_native(&document, destination)?.display());
    Ok(())
}
