//! Run one saved scenario case privately. Only an explicit inspection publishes it.

use super::{
    initialize, run_until::Start, AdaptiveOptions, ApiError, BatchStatus, Create, Created,
    DriveStep, Execution, ExperimentPlan, HostedRun, JsonObject, Server, Solver, StopKind,
    STEPS_PER_TURN,
};
use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::{to_raw_value, RawValue};
use std::collections::BTreeSet;
use std::time::Instant;

#[path = "scenario_checks.rs"]
mod checks;

pub(super) const REQUEST_BYTES: usize = 2 * 1024 * 1024;
const REPORT_BYTES: usize = 1024 * 1024;
const OUTPUT_VALUES: usize = 64 * 1024 * 1024 / size_of::<f64>();

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selection {
    case: usize,
    #[serde(default)]
    inspect: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Scenario {
    kind: String,
    version: u32,
    model: Box<RawValue>,
    settings: JsonObject<Settings>,
    cases: Vec<JsonObject<Case>>,
    checks: Box<RawValue>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    name: String,
    experiment: Box<RawValue>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    solver: Solver,
    step_size: f64,
    #[serde(
        default,
        deserialize_with = "adaptive",
        skip_serializing_if = "Option::is_none"
    )]
    adaptive: Option<AdaptiveOptions>,
    events: bool,
    record_states: bool,
    end_time: f64,
    max_steps: usize,
}

// Saved scenarios must specify all four options even if the creation defaults change.
fn adaptive<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<AdaptiveOptions>, D::Error> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Options {
        min_step: f64,
        max_step: f64,
        abs_tol: f64,
        rel_tol: f64,
    }
    let JsonObject(options) = JsonObject::<Options>::deserialize(deserializer)?;
    Ok(Some(AdaptiveOptions {
        min_step: options.min_step,
        max_step: options.max_step,
        abs_tol: options.abs_tol,
        rel_tol: options.rel_tol,
    }))
}

fn validate_names<'a>(names: impl Iterator<Item = &'a str>, kind: &str) -> Result<(), ApiError> {
    let mut seen = BTreeSet::new();
    for name in names {
        if name.trim().is_empty() || name.len() > 160 {
            return Err(ApiError::invalid(format!(
                "{kind} names must be nonblank and at most 160 UTF-8 bytes"
            )));
        }
        if !seen.insert(name) {
            return Err(ApiError::invalid(format!("duplicate {kind} name {name:?}")));
        }
    }
    Ok(())
}

#[derive(Serialize)]
struct Response {
    report: Box<RawValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    created: Option<Created>,
}

pub(super) async fn run(
    State(server): State<Server>,
    query: Result<Query<Selection>, QueryRejection>,
    request: Result<Json<JsonObject<Scenario>>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    let Query(selection) = query.map_err(|error| ApiError::bad_request(error.body_text()))?;
    let Json(JsonObject(mut scenario)) = request.map_err(ApiError::json)?;
    if scenario.kind != "rt-sym-scenario" || scenario.version != 1 {
        return Err(ApiError::invalid("expected a version-1 rt-sym-scenario"));
    }
    if !(1..=16).contains(&scenario.cases.len()) {
        return Err(ApiError::invalid("a scenario requires 1 to 16 cases"));
    }
    if selection.case >= scenario.cases.len() {
        return Err(ApiError::bad_request("case index is outside the scenario"));
    }
    let JsonObject(settings) = scenario.settings;
    if !settings.end_time.is_finite() || settings.end_time <= 0.0 {
        return Err(ApiError::invalid("end_time must be positive and finite"));
    }
    if matches!(settings.solver, Solver::Dopri5) && settings.adaptive.is_none() {
        return Err(ApiError::invalid(
            "a dopri5 scenario requires adaptive settings",
        ));
    }
    validate_names(
        scenario.cases.iter().map(|case| case.0.name.as_str()),
        "case",
    )?;
    let checks = checks::parse(&scenario.checks)?;
    // The compiler skips presentation metadata. Validate numbers there too,
    // keeping the original document bytes for model reads after inspection.
    serde_json::from_str::<serde_json::Value>(scenario.model.get()).map_err(ApiError::invalid)?;
    let JsonObject(case) = scenario.cases.swap_remove(selection.case);
    // All plans must be well formed. Only initialize resolves the chosen plan's
    // owners and applies its time-zero group against the diagram.
    for JsonObject(other) in scenario.cases {
        ExperimentPlan::from_json(other.experiment.get()).map_err(ApiError::invalid)?;
    }
    let creation = Create {
        model: scenario.model,
        step_size: settings.step_size,
        solver: settings.solver,
        adaptive: settings.adaptive,
        events: Some(settings.events),
        experiment: Some(case.experiment),
        record_states: Some(settings.record_states),
    };
    let mut execution = initialize(&creation, Some(OUTPUT_VALUES))?;
    replay(&mut execution, &settings).await?;
    let report = report(selection.case, &case.name, &settings, &checks, &execution)?;
    let created = if selection.inspect {
        // Subsequent controller commands are ordinary hosted batches.
        execution.max_output_rows = None;
        let hosted = HostedRun::prepare(creation.model.into(), execution)?;
        Some(server.publish(hosted))
    } else {
        None
    };
    Ok(Json(Response { report, created }))
}

async fn replay(execution: &mut Execution, settings: &Settings) -> Result<(), ApiError> {
    let generation = execution.run.trace_generation();
    let batch = execution
        .start_batch(Start::at_time(
            settings.max_steps,
            generation,
            settings.end_time,
        ))
        .map_err(|error| ApiError::invalid(error.error))?;
    loop {
        for _ in 0..STEPS_PER_TURN {
            match execution.drive_step(batch, generation, Instant::now) {
                DriveStep::Continue => {}
                DriveStep::Done => return Ok(()),
                DriveStep::Wait(_) => {
                    return Err(ApiError::new(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "unexpected paced scenario",
                    ))
                }
            }
        }
        tokio::task::yield_now().await;
    }
}

#[derive(Serialize)]
struct Report<'a> {
    case_index: usize,
    name: &'a str,
    settings: &'a Settings,
    stop_reason: &'static str,
    complete: bool,
    sample_count: usize,
    end_time: f64,
    checks: Vec<checks::CheckResult<'a>>,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

// A solver diagnostic can include arbitrarily long instance names. Keep the
// context and the final cause without letting either crowd out the evidence.
fn failure_reason(error: &str) -> String {
    if error.len() <= 4096 {
        return error.to_owned();
    }
    let start = &error[..error.floor_char_boundary(2048)];
    let end = &error[error.ceil_char_boundary(error.len() - 2048)..];
    format!("{start}…{end}")
}

fn report(
    case_index: usize,
    name: &str,
    settings: &Settings,
    checks: &[checks::Check],
    execution: &Execution,
) -> Result<Box<RawValue>, ApiError> {
    let (stop_reason, reason) = match execution.batch.as_ref().map(|batch| &batch.status) {
        Some(BatchStatus::Completed(endpoint))
            if matches!(endpoint.reason.map(|r| r.kind), Some(StopKind::TimeReached)) =>
        {
            ("time_reached", None)
        }
        Some(BatchStatus::Completed(endpoint))
            if matches!(endpoint.reason.map(|r| r.kind), Some(StopKind::StepLimit)) =>
        {
            (
                "step_limit",
                Some("max_steps reached before end_time".to_owned()),
            )
        }
        Some(BatchStatus::Failed(error)) => ("failed", Some(failure_reason(error))),
        _ => {
            return Err(ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "missing scenario outcome",
            ))
        }
    };
    let complete = reason.is_none();
    let run = &execution.run;
    let checks = checks::evaluate(checks, name, run, reason.as_ref().map(|_| stop_reason));
    let sample_count = run.trace().len();
    let sample_label = if sample_count == 1 {
        "sample"
    } else {
        "samples"
    };
    let end_time = run.time();
    let settings_json = serde_json::to_string(settings).map_err(ApiError::invalid)?;
    let mut text = format!(
        "Case {case_index} {name:?}\nSettings {settings_json}\n{stop_reason} at {end_time:?} s, {sample_count} accepted {sample_label}\n"
    );
    if let Some(error) = &reason {
        text.push_str(&format!("Incomplete coverage {error:?}\n"));
    }
    checks::render(&checks, &mut text);
    let result = to_raw_value(&Report {
        case_index,
        name,
        settings,
        stop_reason,
        complete,
        sample_count,
        end_time,
        checks,
        text,
        reason,
    })
    .map_err(ApiError::invalid)?;
    if result.get().len() > REPORT_BYTES {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "scenario report exceeds 1 MiB",
        ));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn scenario_keeps_the_cause_of_a_long_solver_diagnostic() {
        let detail = format!(
            "scheduled step in {} failed: division by zero",
            "水".repeat(REPORT_BYTES)
        );
        let bounded = failure_reason(&detail);
        assert!(bounded.len() <= 4096 + '…'.len_utf8());
        assert!(bounded.starts_with("scheduled step in "));
        assert!(bounded.ends_with("division by zero"));
    }

    #[tokio::test]
    async fn scenario_output_limit_precedes_acceptance_and_counts_stored_slots_once() {
        let model: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/unit_delay_feedback.json"
        ))
        .unwrap();
        let request: Create = serde_json::from_str(&json!({
            "model": model, "step_size":0.125, "events":true, "record_states":true,
            "experiment":{"kind":"rt-sym-experiment","version":1,"writes":[
                {"time":0.25, "target":{"kind":"parameter","path":["gain"],"member":"gain"},"value":3}
            ]}
        }).to_string()).unwrap();
        // Four names, three slots per row. The initial row and one step fit.
        assert!(initialize(&request, Some(2)).is_err());
        let mut execution =
            initialize(&request, Some(6)).unwrap_or_else(|error| panic!("{}", error.error));
        assert_eq!(execution.run.names().signals.len(), 4);
        let settings: Settings = serde_json::from_value(json!({
            "solver":"euler","step_size":0.125,"events":true,"record_states":true,
            "end_time":0.25, "max_steps":2
        }))
        .unwrap();
        replay(&mut execution, &settings)
            .await
            .unwrap_or_else(|error| panic!("{}", error.error));
        assert_eq!(execution.run.trace().len(), 2);
        assert_eq!(execution.run.experiment_applied(), 0);
        assert_eq!(execution.run.state(), &[0.125]);
        let checks = checks::parse(&to_raw_value(&json!([
            {"kind":"range","name":"limit","signal":{"instance":["memory"],"member":"y"},"max":1}
        ])).unwrap()).unwrap_or_else(|error| panic!("{}", error.error));
        let result = report(0, "bounded", &settings, &checks, &execution)
            .unwrap_or_else(|error| panic!("{}", error.error));
        let result: Value = serde_json::from_str(result.get()).unwrap();
        assert_eq!(result["stop_reason"], "failed");
        assert_eq!(result["complete"], false);
        assert!(result["reason"].as_str().unwrap().contains("64 MiB"));
        assert_eq!(result["checks"][0]["status"], "fail");
        assert_eq!(
            result["checks"][0]["first_violation"]["failure"]["index"],
            1
        );
    }
}
