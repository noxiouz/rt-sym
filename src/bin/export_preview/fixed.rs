use rt_sym::diagram::CompiledDiagram;
use rt_sym::run::CompactRun;
use rt_sym::solver::Stepper;
use rt_sym::Document;

// Match the scenario runner's per-trace limit. Aliases share a physical slot.
const OUTPUT_VALUES: usize = 64 * 1024 * 1024 / size_of::<f64>();

pub(super) fn host_run<S: Stepper>(
    document: &Document,
    stepper: S,
    step: f64,
    steps: usize,
) -> Result<(CompactRun<S>, Result<(), String>), String> {
    let diagram = CompiledDiagram::compile(document).map_err(|error| error.to_string())?;
    if diagram.output_slot_count() > OUTPUT_VALUES {
        return Err("initial outputs exceed the 64 MiB output trace limit".into());
    }
    let mut run = CompactRun::new_compact(diagram, stepper, step)
        .map_err(|error| format!("host initialization failed: {error}"))?;
    let status = advance(&mut run, steps, None);
    Ok((run, status))
}

// Only the comparisons clip proposals at a time limit. The host always requests
// the same interval, including its final step.
pub(super) fn advance(
    run: &mut CompactRun<impl Stepper>,
    steps: usize,
    end: Option<f64>,
) -> Result<(), String> {
    let max_rows = OUTPUT_VALUES / run.observation().len().max(1);
    for _ in 0..steps {
        if end == Some(run.time()) {
            return Ok(());
        }
        if run.trace().len() >= max_rows {
            return Err("64 MiB output trace limit reached".into());
        }
        match end {
            None => run.step(),
            Some(time) => run.step_to_time(time),
        }
        .map_err(|error| error.to_string())?;
    }
    if let Some(time) = end.filter(|&time| time != run.time()) {
        return Err(format!("{steps} steps exhausted before {time} s"));
    }
    Ok(())
}
