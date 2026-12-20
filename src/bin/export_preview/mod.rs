//! Compare the proposed host loop with fresh, event-aware runs of the saved model.

mod fixed;

use rt_sym::blocks::BlockError;
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::experiment::{ExperimentAlarm, ExperimentPlan, ExperimentTarget};
use rt_sym::run::CompactRun;
use rt_sym::solver::Stepper;
use rt_sym::Document;
use std::error::Error;

pub(super) const MAX_STEPS: usize = 10_000;

pub(super) fn run(
    document: &Document,
    target: &str,
    stepper: impl Stepper + Copy,
    solver: &str,
    step: f64,
    steps: usize,
    plan: Option<ExperimentPlan>,
) -> Result<(), Box<dyn Error>> {
    println!("Standalone preview for {target} | {solver}, {steps} host steps of {step} s");
    println!("Embedded model logic starts at 0 s with saved parameters and initial state.");
    println!("The host omits experiment writes, alarm monitoring, event location, adaptive stepping and Live edits.");
    println!("Local simulation only. No artifact was built or tested. Results apply to this host interval.");

    let (host, status) = fixed::host_run(document, stepper, step, steps).map_err(|reason| {
        format!("{reason}. Comparisons unavailable without a completed host interval.")
    })?;
    let end = host.time();
    let diagram = CompiledDiagram::compile(document)?;
    for (name, &slot) in &host.names().states {
        println!(
            "  Saved initial state {name} = {}",
            diagram.initial_state()[slot]
        );
    }
    for (name, value) in host.project_variables() {
        println!("  Saved project variable {name:?} = {value}");
    }
    if let Some(plan) = &plan {
        omitted_writes(&host, plan);
        println!("Alarm outputs are comparison probes only.");
    } else {
        println!("No experiment supplied. Comparing the host with event location alone.");
    }
    let alarms = plan
        .as_ref()
        .map(|p| p.alarms().to_vec())
        .unwrap_or_default();
    report("host", &host, &alarms, &status);
    if let Err(reason) = status {
        println!("Comparisons skipped because the requested host loop did not finish.");
        return Err(format!(
            "host incomplete at index {}, {} s: {reason}",
            host.trace().len() - 1,
            end
        )
        .into());
    }
    let (events, mut complete) = comparison_run(
        "events",
        CompactRun::new_event_compact(diagram, stepper, step, None),
        end,
        &alarms,
    );
    compare("host", Some(&host), "events", events.as_ref());
    drop(host);

    if let Some(plan) = plan {
        let initial = CompactRun::new_experiment_compact(
            CompiledDiagram::compile(document)?,
            stepper,
            step,
            None,
            plan,
        );
        let (planned, finished) = comparison_run("planned", initial, end, &alarms);
        complete &= finished;
        compare("events", events.as_ref(), "planned", planned.as_ref());
    }
    if !complete {
        return Err("preview incomplete".into());
    }
    Ok(())
}

// An event-aware startup can fail even when a time-zero write in the planned
// run would let it settle. Retain partial traces and try each run independently.
fn comparison_run<S: Stepper>(
    label: &str,
    initial: Result<CompactRun<S>, BlockError>,
    end: f64,
    alarms: &[ExperimentAlarm],
) -> (Option<CompactRun<S>>, bool) {
    let mut run = match initial {
        Ok(run) => run,
        Err(error) => {
            eprintln!("{label} initialization failed: {error}");
            println!("{label} incomplete | no accepted rows");
            for alarm in alarms {
                println!(
                    "  {:?} | {} | missing evidence (no accepted rows)",
                    alarm.name, alarm.signal
                );
            }
            return (None, false);
        }
    };
    let result = fixed::advance(&mut run, MAX_STEPS, Some(end));
    let complete = result.is_ok();
    report(label, &run, alarms, &result);
    (Some(run), complete)
}

fn omitted_writes(host: &CompactRun<impl Stepper>, plan: &ExperimentPlan) {
    println!(
        "Experiment writes omitted by the host ({})",
        plan.writes().len()
    );
    for write in plan.writes() {
        let saved = match &write.target {
            ExperimentTarget::ProjectVariable { name } => host.project_variable_setting(name),
            ExperimentTarget::Parameter { path, member } => {
                host.parameter_setting(&QualifiedName {
                    instance: path.clone(),
                    member: member.clone(),
                })
            }
        };
        print!("  {} s | {} = {}", write.time, write.target, write.value);
        if let Some(setting) = saved {
            print!(" | saved {}", setting.value);
        }
        if let Some(label) = &write.label {
            print!(" | {label:?}");
        }
        if write.time > host.time() {
            print!(" | beyond preview");
        }
        println!();
    }
}

fn report(
    label: &str,
    run: &CompactRun<impl Stepper>,
    alarms: &[ExperimentAlarm],
    result: &Result<(), String>,
) {
    let status = match result {
        Ok(()) => "complete".to_owned(),
        Err(reason) => format!("incomplete ({reason})"),
    };
    println!(
        "{label} {status} | last accepted index {} at {} s ({} rows)",
        run.trace().len() - 1,
        run.time(),
        run.trace().len()
    );
    for alarm in alarms {
        println!(
            "  {:?} | {} | {}",
            alarm.name,
            alarm.signal,
            probe(run, &alarm.signal)
        );
    }
}

fn probe(run: &CompactRun<impl Stepper>, signal: &QualifiedName) -> String {
    let slot = match run.condition_slot(signal) {
        Ok(slot) => slot,
        Err(error) => return format!("missing evidence ({error})"),
    };
    let rows = run.trace();
    let mut evidence = Vec::new();
    if rows[0].snapshot[slot] == 1.0 {
        evidence.push("initial high at index 0, 0 s".into());
    }
    let gap = rows
        .iter()
        .enumerate()
        .find(|(_, row)| !matches!(row.snapshot[slot], 0.0 | 1.0));
    if let Some((i, row)) = gap {
        evidence.push(format!(
            "missing evidence (non-Boolean {} at index {i}, {} s)",
            row.snapshot[slot], row.time
        ));
    }
    if let Some(i) = rows
        .windows(2)
        .position(|pair| pair[0].snapshot[slot] == 0.0 && pair[1].snapshot[slot] == 1.0)
    {
        evidence.push(format!(
            "first 0->1 at index {}, {} s",
            i + 1,
            rows[i + 1].time
        ));
    } else if gap.is_none() {
        evidence.push("no rise in accepted rows".into());
    }
    evidence.join(" | ")
}

fn compare<S: Stepper>(
    left: &str,
    a: Option<&CompactRun<S>>,
    right: &str,
    b: Option<&CompactRun<S>>,
) {
    let (Some(a), Some(b)) = (a, b) else {
        println!("{left} vs {right} unavailable");
        return;
    };
    // Each diagram was compiled from the same document, including slot assignments.
    debug_assert_eq!(a.names(), b.names());
    println!("{left} vs {right} through {} s", a.time().min(b.time()));
    let (mut i, mut j) = (0, 0);
    let (mut boundary, mut output) = (false, false);
    while let (Some(x), Some(y)) = (a.trace().get(i), b.trace().get(j)) {
        if x.time != y.time && !boundary {
            let (label, index, time) = if x.time < y.time {
                (left, i, x.time)
            } else {
                (right, j, y.time)
            };
            println!("  First extra boundary in {label} at index {index}, {time} s");
            boundary = true;
        }
        if x.time == y.time && !output && x.snapshot != y.snapshot {
            for (name, &slot) in &a.names().signals {
                let (first, second) = (x.snapshot[slot], y.snapshot[slot]);
                if first != second {
                    println!("  First output difference at {} s | {name} | {left}[{i}] = {first}, {right}[{j}] = {second}", x.time);
                    output = true;
                    break;
                }
            }
        }
        if output && boundary {
            return;
        }
        // Consume the earlier row, or both when their exact timestamps match.
        if x.time <= y.time {
            i += 1;
        }
        if y.time <= x.time {
            j += 1;
        }
    }
    if !boundary {
        println!("  No extra boundary");
    }
    if !output {
        println!("  No output difference at shared times");
    }
}
