//! Process-lifetime checkpoints and atomic publication of independent branches.

use super::{
    journal, named_value, operator_controls, recorded_frames, ApiError, CompiledDiagram, Created,
    Document, Execution, HostedRun, JsonObject, Role, RunMode, Server, SignalSelector, Solver,
    Speed,
};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rt_sym::experiment::ExperimentPosition;
use rt_sym::run::{CompactCheckpoint, CompactRun};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

const MAX_CHECKPOINTS: usize = 8;
const MAX_ATTEMPTS: usize = 8;
const ARCHIVE_BYTES: usize = 64 * 1024 * 1024;
// Covers the table entry, descriptors, shared pointers, and all bounded
// successful receipts including labels, attempt strings and credentials.
const ADMIN_BYTES: usize = 16 * 1024;

#[derive(Clone, Default)]
pub(super) struct Budget(Arc<Mutex<usize>>);

impl Budget {
    fn reserve(&self, bytes: usize) -> Result<Charge, ApiError> {
        let mut used = self.0.lock().unwrap();
        *used = used
            .checked_add(bytes)
            .filter(|&total| total <= ARCHIVE_BYTES)
            .ok_or_else(|| {
                ApiError::conflict("the server checkpoint archive reached its 64 MiB limit")
            })?;
        Ok(Charge {
            used: Arc::clone(&self.0),
            bytes,
        })
    }
}

struct Charge {
    used: Arc<Mutex<usize>>,
    bytes: usize,
}

impl Drop for Charge {
    fn drop(&mut self) {
        *self.used.lock().unwrap() -= self.bytes;
    }
}

#[derive(Default)]
pub(super) struct Archive {
    next_id: u64,
    entries: BTreeMap<u64, Arc<Saved>>,
}

#[derive(Clone, Serialize)]
struct Descriptor {
    checkpoint_id: u64,
    source_run_id: usize,
    source_generation: u64,
    index: usize,
    time: f64,
    label: String,
}

#[derive(Clone, Copy, Serialize)]
struct SourceSchedule {
    run_id: usize,
    #[serde(flatten)]
    position: ExperimentPosition,
}

#[derive(Clone, Serialize)]
pub(super) struct Origin {
    #[serde(flatten)]
    checkpoint: Descriptor,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_schedule: Option<SourceSchedule>,
}

struct Saved {
    origin: Origin,
    capture: CompactCheckpoint<Solver>,
    journal: journal::JournalBaseline,
    speed: Speed,
    record_states: bool,
    gate: Mutex<RestoreGate>,
    _charge: Charge,
}

struct RestoreGate {
    deleted: bool,
    receipts: Vec<(String, Created)>,
}

fn lookup(hosted: &HostedRun, checkpoint: &str) -> Result<Arc<Saved>, ApiError> {
    let checkpoint = checkpoint
        .parse()
        .map_err(|_| ApiError::bad_request("invalid checkpoint ID"))?;
    hosted
        .checkpoints
        .lock()
        .unwrap()
        .entries
        .get(&checkpoint)
        .cloned()
        .ok_or_else(missing)
}

fn missing() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "unknown checkpoint")
}

fn worker_error(error: tokio::task::JoinError) -> ApiError {
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())
}

pub(super) async fn list(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    #[derive(Serialize)]
    struct Listing<'a> {
        checkpoints: Vec<&'a Descriptor>,
    }
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let archive = hosted.checkpoints.lock().unwrap();
    Ok(Json(Listing {
        checkpoints: archive
            .entries
            .values()
            .map(|saved| &saved.origin.checkpoint)
            .collect(),
    })
    .into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Save {
    generation: u64,
    index: usize,
    label: String,
}

pub(super) async fn save(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<Save>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    if request.label.trim().is_empty() || request.label.len() > 160 {
        return Err(ApiError::invalid(
            "checkpoint label must be nonblank and at most 160 UTF-8 bytes",
        ));
    }
    let id = id.parse().expect("authorized run ID");
    let descriptor = tokio::task::spawn_blocking(move || capture(&server, &hosted, id, request))
        .await
        .map_err(worker_error)??;
    Ok((StatusCode::CREATED, Json(descriptor)).into_response())
}

fn capture(
    server: &Server,
    hosted: &HostedRun,
    id: usize,
    request: Save,
) -> Result<Descriptor, ApiError> {
    // The execution lock also serializes captures for this source. Delete can
    // only make room while the bounded copy is in progress.
    let execution = hosted.execution.lock().unwrap();
    if execution.run.mode() != RunMode::Paused || execution.batch_active() {
        return Err(ApiError::conflict(
            "saving a checkpoint requires a paused run",
        ));
    }
    let run = &execution.run;
    if request.generation != run.trace_generation() || request.index != run.trace().len() - 1 {
        return Err(ApiError::conflict(
            "the accepted checkpoint boundary changed",
        ));
    }
    let checkpoint_id = {
        let archive = hosted.checkpoints.lock().unwrap();
        if archive.entries.len() >= MAX_CHECKPOINTS {
            return Err(ApiError::conflict(
                "a source run can hold up to eight checkpoints",
            ));
        }
        archive
            .next_id
            .checked_add(1)
            .ok_or_else(|| ApiError::conflict("checkpoint identifier exhausted"))?
    };
    let runtime_bytes = run
        .checkpoint_bytes()
        .map_err(|error| ApiError::conflict(error.to_string()))?;
    let bytes = execution
        .journal
        .checkpoint_bytes()
        .and_then(|journal| journal.checked_add(runtime_bytes))
        .and_then(|bytes| bytes.checked_add(ADMIN_BYTES))
        .ok_or_else(|| ApiError::conflict("checkpoint size exceeds the supported range"))?;
    let charge = server.checkpoint_budget.reserve(bytes)?;
    let mut receipts = Vec::new();
    receipts.try_reserve_exact(MAX_ATTEMPTS).map_err(|error| {
        ApiError::conflict(format!("could not reserve checkpoint receipts: {error}"))
    })?;
    let capture = run
        .capture_checkpoint()
        .map_err(|error| ApiError::conflict(error.to_string()))?;
    let journal = execution
        .journal
        .checkpoint()
        .map_err(|error| ApiError::conflict(error.to_string()))?;
    let descriptor = Descriptor {
        checkpoint_id,
        source_run_id: id,
        source_generation: request.generation,
        index: request.index,
        time: run.time(),
        label: request.label,
    };
    let source_schedule = capture
        .source_schedule()
        .map(|position| SourceSchedule {
            run_id: id,
            position,
        })
        .or_else(|| {
            // Restart begins a fresh schedule. Only the initial generation of a
            // branch can inherit its recorded ancestor position.
            (request.generation == 0)
                .then(|| execution.origin.as_ref()?.source_schedule)
                .flatten()
        });
    let saved = Arc::new(Saved {
        origin: Origin {
            checkpoint: descriptor.clone(),
            source_schedule,
        },
        capture,
        journal,
        speed: execution.speed,
        record_states: execution.state_frames.is_some(),
        gate: Mutex::new(RestoreGate {
            deleted: false,
            receipts,
        }),
        _charge: charge,
    });
    let mut archive = hosted.checkpoints.lock().unwrap();
    archive.entries.insert(checkpoint_id, saved);
    archive.next_id = checkpoint_id;
    Ok(descriptor)
}

pub(super) async fn delete(
    State(server): State<Server>,
    Path((id, checkpoint)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let saved = lookup(&hosted, &checkpoint)?;
    tokio::task::spawn_blocking(move || {
        let mut gate = saved.gate.lock().unwrap();
        if gate.deleted {
            return Err(missing());
        }
        gate.deleted = true;
        gate.receipts.clear();
        hosted
            .checkpoints
            .lock()
            .unwrap()
            .entries
            .remove(&saved.origin.checkpoint.checkpoint_id);
        Ok(())
    })
    .await
    .map_err(worker_error)??;
    Ok(Json(serde_json::json!({ "deleted": true })).into_response())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Restore {
    attempt_id: String,
}

pub(super) async fn restore(
    State(server): State<Server>,
    Path((id, checkpoint)): Path<(String, String)>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<Restore>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    if !(1..=64).contains(&request.attempt_id.len())
        || !request
            .attempt_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(ApiError::invalid(
            "attempt_id must contain 1 to 64 ASCII letters, digits, underscores or hyphens",
        ));
    }
    let saved = lookup(&hosted, &checkpoint)?;
    tokio::task::spawn_blocking(move || {
        let mut gate = saved.gate.lock().unwrap();
        if gate.deleted {
            return Err(missing());
        }
        if let Some((_, receipt)) = gate
            .receipts
            .iter()
            .find(|(id, _)| id == &request.attempt_id)
        {
            return Ok((StatusCode::CREATED, Json(receipt)).into_response());
        }
        if gate.receipts.len() >= MAX_ATTEMPTS {
            return Err(ApiError::conflict(
                "this checkpoint reached eight distinct successful restores",
            ));
        }
        let branch = prepare(&hosted.model, &saved)?;
        // The gate orders Delete and retries. No global registry lock is taken
        // until the branch is fully prepared; the receipt slot is preallocated.
        gate.receipts
            .push((request.attempt_id, server.publish(branch)));
        let (_, receipt) = gate.receipts.last().expect("published restore receipt");
        Ok((StatusCode::CREATED, Json(receipt)).into_response())
    })
    .await
    .map_err(worker_error)?
}

fn prepare(model: &Arc<RawValue>, saved: &Saved) -> Result<HostedRun, ApiError> {
    let document = Document::from_json(model.get()).map_err(ApiError::invalid)?;
    let diagram = CompiledDiagram::compile(&document).map_err(ApiError::invalid)?;
    let run = CompactRun::restore_checkpoint(diagram, &saved.capture).map_err(ApiError::invalid)?;
    let state_frames = saved
        .record_states
        .then(|| recorded_frames::StateFrames::new(run.state()))
        .transpose()
        .map_err(ApiError::invalid)?;
    let panel_controls = operator_controls::Controls::load(model, &document, &run);
    let journal = journal::Journal::from_checkpoint(&saved.journal).map_err(ApiError::invalid)?;
    HostedRun::prepare(
        Arc::clone(model),
        Execution {
            run,
            state_frames,
            max_output_rows: None,
            panel_controls,
            journal,
            origin: Some(Arc::new(saved.origin.clone())),
            speed: saved.speed,
            batch: None,
            last_batch_id: 0,
        },
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ParameterQuery {
    generation: u64,
    parameters: Vec<JsonObject<SignalSelector>>,
}

pub(super) async fn parameters(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<ParameterQuery>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    if request.parameters.len() > recorded_frames::MAX_SELECTORS {
        return Err(ApiError::bad_request(
            "a parameter query supports up to 512 selectors; split the projection",
        ));
    }
    let names = recorded_frames::selection(request.parameters);
    let parameters = {
        let execution = hosted.execution.lock().unwrap();
        if request.generation != execution.run.trace_generation() {
            return Ok(recorded_frames::generation_conflict(
                execution.run.trace_generation(),
            ));
        }
        names
            .iter()
            .map(|name| {
                execution
                    .run
                    .direct_parameter_value(name)
                    .map(|value| named_value(name, value))
                    .ok_or_else(|| {
                        ApiError::bad_request(format!("unknown direct leaf parameter {name}"))
                    })
            })
            .collect::<Result<Vec<_>, _>>()?
    };
    #[derive(Serialize)]
    struct Readback<'a> {
        generation: u64,
        parameters: Vec<super::NamedValue<'a>>,
    }
    Ok(Json(Readback {
        generation: request.generation,
        parameters,
    })
    .into_response())
}
