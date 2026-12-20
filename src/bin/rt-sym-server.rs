use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rt_sym::blocks::{validate_transfer_function, BlockError, DiagramDiagnostic, Values};
use rt_sym::diagram::{
    CompiledDiagram, DisabledPlacement, ParameterReading, ProjectVariableBlocker, QualifiedName,
    SlotNames,
};
use rt_sym::equations::CompiledEquation;
use rt_sym::experiment::{ExperimentPlan, ExperimentProgress};
use rt_sym::run::{CompactRun, RunMode};
use rt_sym::solver::{
    AdaptiveOptions, AdaptiveStatus, ClockedEvaluator, DerivativeEvaluator, ForwardEuler,
    RungeKutta4, Stepper,
};
use rt_sym::Document;
use serde::de::{
    value::MapAccessDeserializer, value::SeqAccessDeserializer, MapAccess, SeqAccess, Visitor,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fmt::Write as _;
use std::marker::PhantomData;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

const MAX_STEPS: usize = 10_000;
const STEPS_PER_TURN: usize = 32;
const DEFAULT_PAGE_SIZE: usize = 128;
const MAX_PAGE_SIZE: usize = 512;

#[path = "server/transport.rs"]
mod transport;

#[path = "server/observer.rs"]
mod observer;

#[path = "server/checkpoints.rs"]
mod checkpoints;
#[path = "server/editor.rs"]
mod editor;
#[path = "server/journal.rs"]
mod journal;
#[path = "server/mimic.rs"]
mod mimic;
#[path = "server/operator_controls.rs"]
mod operator_controls;
#[path = "server/pacing.rs"]
mod pacing;
#[path = "server/playback.rs"]
mod playback;
#[path = "server/recorded_frames.rs"]
mod recorded_frames;

#[path = "server/run_until.rs"]
mod run_until;
#[path = "server/scenarios.rs"]
mod scenarios;
use pacing::{Pacer, Speed};
use run_until::{StartRequest, StopBasis, StopKind, StopReason, Until};

fn main() -> Result<(), Box<dyn Error>> {
    transport::run(router())
}

fn router() -> Router {
    Router::new()
        .merge(observer::routes())
        .merge(editor::routes())
        .merge(playback::routes())
        .merge(mimic::routes())
        .route("/journal/view.js", get(journal::script))
        .route("/journal/style.css", get(journal::style))
        .route("/v1/equations/validate", post(validate_equation))
        .route("/v1/transfer-functions/validate", post(validate_transfer))
        .route("/v1/diagrams/check", post(check_diagram))
        .route("/v1/runs", post(create))
        .route(
            "/v1/scenarios/run",
            post(scenarios::run).layer(DefaultBodyLimit::max(scenarios::REQUEST_BYTES)),
        )
        .route("/v1/runs/{id}/model", get(model))
        .route("/v1/runs/{id}/snapshot", get(snapshot))
        .route(
            "/v1/runs/{id}/parameters/query",
            post(checkpoints::parameters)
                .layer(DefaultBodyLimit::max(recorded_frames::REQUEST_BYTES)),
        )
        .route(
            "/v1/runs/{id}/checkpoints",
            get(checkpoints::list).post(checkpoints::save),
        )
        .route(
            "/v1/runs/{id}/checkpoints/{checkpoint}",
            axum::routing::delete(checkpoints::delete),
        )
        .route(
            "/v1/runs/{id}/checkpoints/{checkpoint}/restore",
            post(checkpoints::restore),
        )
        .route("/v1/runs/{id}/journal", get(journal::read))
        .route("/v1/runs/{id}/journal/alarms", get(journal::read_alarms))
        .route("/v1/runs/{id}/samples", get(samples))
        .route("/v1/runs/{id}/samples/query", post(query_samples))
        .route(
            "/v1/runs/{id}/samples/frame",
            post(recorded_frames::read)
                .layer(DefaultBodyLimit::max(recorded_frames::REQUEST_BYTES)),
        )
        .route("/v1/runs/{id}/start", post(start))
        .route("/v1/runs/{id}/speed", post(pacing::set_speed))
        .route("/v1/runs/{id}/batches/{batch}", get(batch_receipt))
        .route("/v1/runs/{id}/pause", post(pause))
        .route("/v1/runs/{id}/parameter", post(edit))
        .route(
            "/v1/runs/{id}/project-variable",
            post(edit_project_variable),
        )
        .route("/v1/runs/{id}/freeze", post(freeze))
        .route("/v1/runs/{id}/restart", post(restart))
        .route(
            "/v1/runs/{id}/panel/controls",
            get(operator_controls::read).post(operator_controls::write),
        )
        .fallback(|| async { ApiError::new(StatusCode::NOT_FOUND, "unknown route") })
        .method_not_allowed_fallback(|| async {
            ApiError::new(StatusCode::METHOD_NOT_ALLOWED, "method not allowed")
        })
        .layer(middleware::map_response(|mut response: Response| async {
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }))
        .with_state(Server::default())
}

#[derive(Clone, Default)]
struct Server {
    runs: Arc<Mutex<BTreeMap<usize, Arc<HostedRun>>>>,
    checkpoint_budget: checkpoints::Budget,
}

struct HostedRun {
    controller: String,
    observer: String,
    scope: String,
    model: Arc<RawValue>,
    names: Arc<SlotNames>,
    execution: Mutex<Execution>,
    drive_changed: Notify,
    checkpoints: Mutex<checkpoints::Archive>,
}

struct Execution {
    run: CompactRun<Solver>,
    state_frames: Option<recorded_frames::StateFrames>,
    max_output_rows: Option<usize>,
    speed: Speed,
    batch: Option<Batch>,
    last_batch_id: u64,
    panel_controls: Option<Box<operator_controls::Controls>>,
    journal: journal::Journal,
    origin: Option<Arc<checkpoints::Origin>>,
}

struct Batch {
    id: u64,
    until: Option<Box<Until>>,
    status: BatchStatus,
    pacing: Option<Pacer>,
}

enum BatchStatus {
    Active { remaining: usize },
    Finishing(Box<BatchEndpoint>),
    Completed(Box<BatchEndpoint>),
    Interrupted(InterruptedBoundary),
    Failed(String),
}

impl BatchStatus {
    fn in_flight(&self) -> bool {
        matches!(self, Self::Active { .. } | Self::Finishing(_))
    }
}

#[derive(Clone, Copy, Serialize)]
struct InterruptedBoundary {
    generation: u64,
    index: usize,
    time: f64,
}

impl InterruptedBoundary {
    fn capture(run: &CompactRun<Solver>) -> Self {
        let trace = run.trace();
        let index = trace.len() - 1;
        Self {
            generation: run.trace_generation(),
            index,
            time: trace[index].time,
        }
    }
}

struct BatchEndpoint {
    time: f64,
    trace_start_time: f64,
    reason: Option<StopReason>,
    experiment: Option<Box<ExperimentProgress>>,
    solver: Solver,
    speed: Speed,
    adaptive: Option<AdaptiveStatus>,
    events: bool,
    generation: u64,
    sample_count: usize,
    state: Vec<f64>,
    signals: Arc<Vec<f64>>,
    frozen_paths: Vec<Vec<String>>,
    project_variables: Values,
    project_variable_blockers: BTreeMap<String, ProjectVariableBlocker>,
    parameters: Vec<ParameterReading>,
}

#[derive(Clone, Copy)]
enum Role {
    Reader,
    Controller,
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|header| header.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, token)| token)
}

impl Server {
    fn authorized_run(
        &self,
        id: &str,
        headers: &HeaderMap,
        required: Role,
    ) -> Result<Arc<HostedRun>, ApiError> {
        let token = bearer(headers).ok_or_else(ApiError::unauthorized)?;
        let id = id
            .parse()
            .map_err(|_| ApiError::bad_request("invalid run id"))?;
        let run = self
            .runs
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .ok_or_else(ApiError::unauthorized)?;
        if token == run.controller {
            Ok(run)
        } else if token != run.observer {
            Err(ApiError::unauthorized())
        } else if matches!(required, Role::Controller) {
            Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "observer credential is read-only",
            ))
        } else {
            Ok(run)
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DefinitionValidation {
    model: Box<RawValue>,
    definition: String,
}

#[derive(Serialize)]
struct ValidationResult {
    valid: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DiagramCheck {
    model: Box<RawValue>,
}

async fn check_diagram(
    request: Result<Json<JsonObject<DiagramCheck>>, JsonRejection>,
) -> Result<Response, ApiError> {
    #[derive(Serialize)]
    struct CheckError<'a> {
        error: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        diagnostic: Option<&'a DiagramDiagnostic>,
    }

    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    let document = Document::from_json(request.model.get()).map_err(ApiError::invalid)?;
    Ok(match CompiledDiagram::compile(&document) {
        Ok(_) => Json(ValidationResult { valid: true }).into_response(),
        Err(error) => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(CheckError {
                error: error.to_string(),
                diagnostic: error.diagnostic(),
            }),
        )
            .into_response(),
    })
}

async fn validate_equation(
    request: Result<Json<JsonObject<DefinitionValidation>>, JsonRejection>,
) -> Result<Json<ValidationResult>, ApiError> {
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    let document = Document::from_json(request.model.get()).map_err(ApiError::invalid)?;
    CompiledEquation::compile(&document, &request.definition).map_err(ApiError::invalid)?;
    Ok(Json(ValidationResult { valid: true }))
}

async fn validate_transfer(
    request: Result<Json<JsonObject<DefinitionValidation>>, JsonRejection>,
) -> Result<Json<ValidationResult>, ApiError> {
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    let document = Document::from_json(request.model.get()).map_err(ApiError::invalid)?;
    validate_transfer_function(&document, &request.definition).map_err(ApiError::invalid)?;
    Ok(Json(ValidationResult { valid: true }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    model: Box<RawValue>,
    step_size: f64,
    #[serde(default)]
    solver: Solver,
    #[serde(default, deserialize_with = "present_object")]
    adaptive: Option<AdaptiveOptions>,
    #[serde(default, deserialize_with = "present_bool")]
    events: Option<bool>,
    #[serde(default, deserialize_with = "present_experiment")]
    experiment: Option<Box<RawValue>>,
    #[serde(default, deserialize_with = "present_bool")]
    record_states: Option<bool>,
}

fn present_experiment<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Box<RawValue>>, D::Error> {
    Box::<RawValue>::deserialize(deserializer).map(Some)
}

fn present_bool<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<bool>, D::Error> {
    bool::deserialize(deserializer).map(Some)
}

fn is_false(value: &bool) -> bool {
    !value
}

struct CreateRequest(Create);

impl<'de> Deserialize<'de> for CreateRequest {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct CreateVisitor;
        impl<'de> Visitor<'de> for CreateVisitor {
            type Value = CreateRequest;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("run creation settings")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                Create::deserialize(MapAccessDeserializer::new(map)).map(CreateRequest)
            }

            fn visit_seq<S: SeqAccess<'de>>(self, seq: S) -> Result<Self::Value, S::Error> {
                let request = Create::deserialize(SeqAccessDeserializer::new(seq))?;
                if request.events.is_some() || request.experiment.is_some() {
                    return Err(serde::de::Error::custom(
                        "event-aware run creation requires named JSON fields",
                    ));
                }
                if matches!(request.solver, Solver::Dopri5) || request.adaptive.is_some() {
                    return Err(serde::de::Error::custom(
                        "adaptive run creation requires named JSON fields",
                    ));
                }
                if request.record_states.is_some() {
                    return Err(serde::de::Error::custom(
                        "state recording requires named JSON fields",
                    ));
                }
                Ok(CreateRequest(request))
            }
        }
        deserializer.deserialize_any(CreateVisitor)
    }
}

fn present_object<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    JsonObject::<T>::deserialize(deserializer).map(|JsonObject(value)| Some(value))
}

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "lowercase")]
enum Solver {
    #[default]
    Euler,
    Rk4,
    Dopri5,
}

impl<'de> Deserialize<'de> for Solver {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match String::deserialize(deserializer)?.as_str() {
            "euler" => Ok(Self::Euler),
            "rk4" => Ok(Self::Rk4),
            "dopri5" => Ok(Self::Dopri5),
            name => Err(serde::de::Error::unknown_variant(
                name,
                &["euler", "rk4", "dopri5"],
            )),
        }
    }
}

impl Solver {
    fn algorithm(self) -> &'static dyn Stepper {
        match self {
            Self::Euler => &ForwardEuler,
            Self::Rk4 => &RungeKutta4,
            Self::Dopri5 => unreachable!("adaptive integration advances through its own run path"),
        }
    }
}

impl Stepper for Solver {
    fn step(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
    ) -> Result<Vec<f64>, BlockError> {
        self.algorithm().step(derivatives, time, state, elapsed)
    }

    fn step_to(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
        endpoint: f64,
    ) -> Result<Vec<f64>, BlockError> {
        self.algorithm()
            .step_to(derivatives, time, state, elapsed, endpoint)
    }

    fn supports_block_clocks(&self) -> bool {
        true
    }

    fn step_with_clocks(
        &self,
        derivatives: &ClockedEvaluator<'_>,
        state: &[f64],
        widths: &[f64],
    ) -> Result<Vec<f64>, BlockError> {
        self.algorithm()
            .step_with_clocks(derivatives, state, widths)
    }
}

#[derive(Serialize)]
struct Created {
    run_id: usize,
    controller: String,
    observer: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<checkpoints::Origin>,
}

async fn create(
    State(server): State<Server>,
    request: Result<Json<CreateRequest>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    let Json(CreateRequest(request)) = request.map_err(ApiError::json)?;
    let execution = initialize(&request, None)?;
    let hosted = HostedRun::prepare(request.model.into(), execution)?;
    Ok((StatusCode::CREATED, Json(server.publish(hosted))))
}

fn initialize(request: &Create, max_output_values: Option<usize>) -> Result<Execution, ApiError> {
    let experiment = if let Some(plan) = &request.experiment {
        if request.events != Some(true) {
            return Err(ApiError::invalid(
                "an experiment plan requires explicit events: true",
            ));
        }
        Some(ExperimentPlan::from_json(plan.get()).map_err(ApiError::invalid)?)
    } else {
        None
    };
    let document = Document::from_json(request.model.get()).map_err(ApiError::invalid)?;
    let diagram = CompiledDiagram::compile(&document).map_err(ApiError::invalid)?;
    // Compact traces store each physical output once, even with subsystem aliases.
    // An empty output row costs no signal payload.
    let max_output_rows =
        max_output_values.and_then(|n| n.checked_div(diagram.output_slot_count()));
    if max_output_rows == Some(0) {
        return Err(ApiError::invalid(
            "initial outputs exceed the scenario recording limit",
        ));
    }
    if !matches!(request.solver, Solver::Dopri5) && request.adaptive.is_some() {
        return Err(ApiError::invalid(
            "adaptive settings require the dopri5 solver",
        ));
    }
    let mut run = if let Some(plan) = experiment {
        CompactRun::new_experiment_compact(
            diagram,
            request.solver,
            request.step_size,
            matches!(request.solver, Solver::Dopri5).then(|| request.adaptive.unwrap_or_default()),
            plan,
        )
    } else {
        match (request.events.unwrap_or(false), request.solver) {
            (true, solver) => CompactRun::new_event_compact(
                diagram,
                solver,
                request.step_size,
                matches!(solver, Solver::Dopri5).then(|| request.adaptive.unwrap_or_default()),
            ),
            (false, Solver::Dopri5) => CompactRun::new_adaptive_compact(
                diagram,
                request.solver,
                request.step_size,
                request.adaptive.unwrap_or_default(),
            ),
            (false, _) => CompactRun::new_compact(diagram, request.solver, request.step_size),
        }
    }
    .map_err(ApiError::invalid)?;
    run.pause();
    let state_frames = request
        .record_states
        .unwrap_or(false)
        .then(|| recorded_frames::StateFrames::new(run.state()))
        .transpose()
        .map_err(ApiError::invalid)?;
    let panel_controls = operator_controls::Controls::load(&request.model, &document, &run);
    let journal = journal::Journal::new(&run);

    Ok(Execution {
        run,
        state_frames,
        max_output_rows,
        panel_controls,
        journal,
        origin: None,
        speed: Speed::default(),
        batch: None,
        last_batch_id: 0,
    })
}

impl HostedRun {
    fn prepare(model: Arc<RawValue>, execution: Execution) -> Result<Self, ApiError> {
        let controller = token()?;
        let observer = token()?;
        let scope = token()?;
        if controller == observer || scope == controller || scope == observer {
            return Err(ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "could not create distinct credentials",
            ));
        }
        Ok(Self {
            controller,
            observer,
            scope,
            model,
            names: Arc::clone(execution.run.names()),
            drive_changed: Notify::new(),
            execution: Mutex::new(execution),
            checkpoints: Mutex::default(),
        })
    }
}

impl Server {
    fn publish(&self, hosted: HostedRun) -> Created {
        let origin = hosted.execution.lock().unwrap().origin.as_deref().cloned();
        let mut runs = self.runs.lock().unwrap();
        let run_id = runs.len() + 1;
        let created = Created {
            run_id,
            controller: hosted.controller.clone(),
            observer: hosted.observer.clone(),
            origin,
        };
        runs.insert(run_id, Arc::new(hosted));
        created
    }
}

fn token() -> Result<String, ApiError> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not create credentials",
        )
    })?;
    let mut token = String::with_capacity(2 * bytes.len());
    for byte in bytes {
        write!(&mut token, "{byte:02x}").expect("write token to String");
    }
    Ok(token)
}

async fn model(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    Ok(Json(run.model.as_ref()).into_response())
}

async fn snapshot(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    let execution = run.execution.lock().unwrap();
    Ok(execution.response(StatusCode::OK))
}

async fn start(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<StartRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(StartRequest(request)) = request.map_err(ApiError::json)?;
    let (batch_id, generation, response, drive_batch) = {
        let mut execution = run.execution.lock().unwrap();
        let batch_id = execution.start_batch(request)?;
        let drive_batch = execution.batch_active();
        let response = (
            StatusCode::ACCEPTED,
            Json(StartAcknowledgement {
                batch_id,
                run_scope: &run.scope,
                observation: execution.observation(),
            }),
        )
            .into_response();
        (
            batch_id,
            execution.run.trace_generation(),
            response,
            drive_batch,
        )
    };
    if drive_batch {
        tokio::spawn(drive(run, batch_id, generation));
    }
    Ok(response)
}

#[derive(Serialize)]
struct StartAcknowledgement<'a> {
    batch_id: u64,
    run_scope: &'a str,
    #[serde(flatten)]
    observation: Observation<'a>,
}

#[derive(Serialize)]
struct BatchReceipt<'a> {
    batch_id: u64,
    status: &'static str,
    endpoint: Option<Observation<'a>>,
    failure: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stop_reason: Option<StopReason>,
    #[serde(skip_serializing_if = "Option::is_none")]
    interrupted_at: Option<InterruptedBoundary>,
}

#[derive(Deserialize)]
struct ReceiptQuery {
    run_scope: String,
}

async fn batch_receipt(
    State(server): State<Server>,
    Path((id, batch)): Path<(String, String)>,
    headers: HeaderMap,
    request: Result<Query<ReceiptQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    let Query(request) = request.map_err(|error| ApiError::bad_request(error.body_text()))?;
    if request.run_scope != run.scope {
        return Err(ApiError::conflict(
            "batch acknowledgement belongs to another run",
        ));
    }
    let batch_id = batch
        .parse::<u64>()
        .map_err(|_| ApiError::bad_request("invalid batch id"))?;
    let execution = run.execution.lock().unwrap();
    if batch_id == 0 || batch_id > execution.last_batch_id {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "unknown batch id"));
    }
    let current = execution
        .batch
        .as_ref()
        .filter(|batch| batch.id == batch_id);
    let (status, endpoint, failure, stop_reason, interrupted_at) =
        match current.map(|batch| &batch.status) {
            Some(BatchStatus::Active { .. } | BatchStatus::Finishing(_)) => {
                ("active", None, None, None, None)
            }
            Some(BatchStatus::Completed(endpoint)) => (
                "completed",
                Some(endpoint.observation(
                    &run.names,
                    execution.run.disabled_paths(),
                    execution.state_frames.is_some(),
                    execution.origin.as_deref(),
                )),
                None,
                endpoint.reason,
                None,
            ),
            Some(BatchStatus::Interrupted(boundary)) => {
                ("interrupted", None, None, None, Some(*boundary))
            }
            Some(BatchStatus::Failed(error)) => ("failed", None, Some(error.as_str()), None, None),
            None => ("superseded", None, None, None, None),
        };
    Ok(Json(BatchReceipt {
        batch_id,
        status,
        endpoint,
        failure,
        stop_reason,
        interrupted_at,
    })
    .into_response())
}

enum DriveStep {
    Continue,
    Wait(Duration),
    Done,
}

async fn drive(run: Arc<HostedRun>, batch: u64, generation: u64) {
    'batch: loop {
        for _ in 0..STEPS_PER_TURN {
            let (delay, changed) = {
                let mut execution = run.execution.lock().unwrap();
                match execution.drive_step(batch, generation, Instant::now) {
                    DriveStep::Continue => continue,
                    DriveStep::Done => return,
                    // notify_waiters wakes futures created before the notification, even
                    // before polling. Register under the lock that guards the decision.
                    DriveStep::Wait(delay) => (delay, run.drive_changed.notified()),
                }
            };
            tokio::select! {
                _ = tokio::time::sleep(delay) => {},
                _ = changed => {},
            }
            continue 'batch;
        }
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
}

async fn pause(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let mut execution = run.execution.lock().unwrap();
    execution.pause();
    run.drive_changed.notify_waiters();
    Ok(execution.response(StatusCode::OK))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    instance: Vec<String>,
    member: String,
    value: f64,
    #[serde(default, deserialize_with = "optional_generation")]
    generation: Option<u64>,
}

fn optional_generation<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u64>, D::Error> {
    u64::deserialize(deserializer).map(Some)
}

async fn edit(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<Edit>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(edit)) = request.map_err(ApiError::json)?;
    let mut execution = run.execution.lock().unwrap();
    if execution.batch_active() {
        return Err(ApiError::conflict("parameter edits require a paused run"));
    }
    let parameter = QualifiedName {
        instance: edit.instance,
        member: edit.member,
    };
    if let Some(generation) = edit.generation {
        if generation != execution.run.trace_generation() {
            return Err(ApiError::conflict(
                "trace generation changed. Read the current snapshot before editing a parameter",
            ));
        }
    } else if execution.run.is_exposed_parameter(&parameter) {
        return Err(ApiError::invalid(BlockError::new(format!(
            "parameter {parameter}: expected generation is required for a subsystem parameter"
        ))));
    }
    execution
        .run
        .edit_parameter(&parameter, edit.value)
        .map_err(ApiError::invalid)?;
    execution.observe_live();
    execution.revise_panel();
    Ok(execution.response(StatusCode::OK))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditProjectVariable {
    name: String,
    value: f64,
    generation: u64,
}

async fn edit_project_variable(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<EditProjectVariable>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(edit)) = request.map_err(ApiError::json)?;
    let mut execution = run.execution.lock().unwrap();
    if edit.generation != execution.run.trace_generation() {
        return Err(ApiError::conflict("trace generation changed. Read the current snapshot before changing a project variable"));
    }
    if execution.run.mode() != RunMode::Paused || execution.batch_active() {
        return Err(ApiError::conflict(
            "project variable edits require a paused run",
        ));
    }
    execution
        .run
        .edit_project_variable(&edit.name, edit.value)
        .map_err(ApiError::invalid)?;
    execution.observe_live();
    execution.revise_panel();
    Ok(execution.response(StatusCode::OK))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Freeze {
    instance: Vec<String>,
    frozen: bool,
    generation: u64,
}

async fn freeze(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<Freeze>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    let mut execution = run.execution.lock().unwrap();
    if request.generation != execution.run.trace_generation() {
        return Err(ApiError::conflict(
            "trace generation changed. Read the current snapshot before changing a freeze",
        ));
    }
    let changed = execution.run.frozen_paths().contains(&request.instance) != request.frozen;
    execution
        .run
        .set_frozen(&request.instance, request.frozen)
        .map_err(ApiError::invalid)?;
    if changed {
        execution.observe_live();
        execution.revise_panel();
    }
    Ok(execution.response(StatusCode::OK))
}

async fn restart(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let mut execution = hosted.execution.lock().unwrap();
    // The core restart preserves the mode. Cancel this HTTP batch only after it succeeds.
    let Execution {
        run, state_frames, ..
    } = &mut *execution;
    run.restart().map_err(ApiError::invalid)?;
    if let Some(frames) = state_frames {
        frames.reset(run.state());
    }
    execution.reset_journal();
    if let Some(panel) = &mut execution.panel_controls {
        panel.restart();
    }
    execution.batch = None;
    execution.run.pause();
    hosted.drive_changed.notify_waiters();
    Ok(execution.response(StatusCode::OK))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PageQuery {
    generation: Option<u64>,
    #[serde(default)]
    index: usize,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectedPageQuery {
    generation: Option<u64>,
    #[serde(default)]
    index: usize,
    limit: Option<usize>,
    signals: Vec<JsonObject<SignalSelector>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SignalSelector {
    instance: Vec<String>,
    member: String,
}

// Serde's derived structs also accept positional sequences. This API uses objects.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(transparent)]
struct JsonObject<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for JsonObject<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectVisitor<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for ObjectVisitor<T> {
            type Value = JsonObject<T>;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("a JSON object")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(JsonObject)
            }
        }

        deserializer.deserialize_map(ObjectVisitor(PhantomData))
    }
}

#[derive(Serialize)]
struct Page<'a> {
    generation: u64,
    reset: bool,
    next_index: usize,
    samples: Vec<WireSample<'a>>,
}

#[derive(Serialize)]
struct WireSample<'a> {
    index: usize,
    time: f64,
    signals: Vec<NamedValue<'a>>,
}

async fn samples(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Query<PageQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    let Query(request) = request.map_err(|error| ApiError::bad_request(error.body_text()))?;
    sample_page(&run, request, None)
}

async fn query_samples(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<SelectedPageQuery>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    let selection = request
        .signals
        .into_iter()
        .map(|JsonObject(signal)| QualifiedName {
            instance: signal.instance,
            member: signal.member,
        })
        .collect();
    sample_page(
        &run,
        PageQuery {
            generation: request.generation,
            index: request.index,
            limit: request.limit,
        },
        Some(&selection),
    )
}

fn sample_page(
    run: &HostedRun,
    request: PageQuery,
    selection: Option<&BTreeSet<QualifiedName>>,
) -> Result<Response, ApiError> {
    let limit = request.limit.unwrap_or(DEFAULT_PAGE_SIZE);
    if !(1..=MAX_PAGE_SIZE).contains(&limit) {
        return Err(ApiError::bad_request(format!(
            "limit must be between 1 and {MAX_PAGE_SIZE}"
        )));
    }
    let slots = selection
        .map(|names| {
            names
                .iter()
                .map(|name| {
                    run.names
                        .signals
                        .get(name)
                        .copied()
                        .map(|slot| (name, slot))
                        .ok_or_else(|| ApiError::bad_request(format!("unknown output {name}")))
                })
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    let (generation, reset, start, records) = {
        let execution = run.execution.lock().unwrap();
        let generation = execution.run.trace_generation();
        let reset = request
            .generation
            .is_some_and(|cursor| cursor != generation);
        let start = if reset { 0 } else { request.index };
        let trace = execution.run.trace();
        if start > trace.len() {
            return Err(ApiError::bad_request("index is beyond the current trace"));
        }
        let end = start.saturating_add(limit).min(trace.len());
        (generation, reset, start, trace[start..end].to_vec())
    };
    let samples = records
        .iter()
        .enumerate()
        .map(|(index, record)| WireSample {
            index: start + index,
            time: record.time,
            signals: match &slots {
                Some(slots) => slots
                    .iter()
                    .map(|(name, slot)| named_value(name, record.snapshot[*slot]))
                    .collect(),
                None => named_values(&run.names.signals, &record.snapshot),
            },
        })
        .collect();
    Ok(Json(Page {
        generation,
        reset,
        next_index: start + records.len(),
        samples,
    })
    .into_response())
}

#[derive(Serialize)]
struct NamedValue<'a> {
    instance: &'a [String],
    member: &'a str,
    value: f64,
}

fn named_values<'a>(
    names: &'a BTreeMap<Arc<QualifiedName>, usize>,
    values: &[f64],
) -> Vec<NamedValue<'a>> {
    names
        .iter()
        .map(|(name, &slot)| named_value(name, values[slot]))
        .collect()
}

fn named_value(name: &QualifiedName, value: f64) -> NamedValue<'_> {
    NamedValue {
        instance: &name.instance,
        member: &name.member,
        value,
    }
}

#[derive(Serialize)]
struct Observation<'a> {
    time: f64,
    #[serde(skip_serializing_if = "zero_time")]
    trace_start_time: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<&'a checkpoints::Origin>,
    solver: Solver,
    #[serde(skip_serializing_if = "Speed::is_max")]
    speed: Speed,
    #[serde(skip_serializing_if = "is_false")]
    pace_pending: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    adaptive: Option<AdaptiveStatus>,
    #[serde(skip_serializing_if = "is_false")]
    events: bool,
    #[serde(skip_serializing_if = "is_false")]
    record_states: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    experiment: Option<std::borrow::Cow<'a, ExperimentProgress>>,
    mode: &'static str,
    generation: u64,
    sample_count: usize,
    remaining_steps: usize,
    frozen_paths: &'a [Vec<String>],
    disabled_paths: &'a [DisabledPlacement],
    project_variables: &'a Values,
    project_variable_blockers: std::borrow::Cow<'a, BTreeMap<String, ProjectVariableBlocker>>,
    parameters: std::borrow::Cow<'a, [ParameterReading]>,
    failure: Option<&'a str>,
    state: Vec<NamedValue<'a>>,
    signals: Vec<NamedValue<'a>>,
}

fn zero_time(time: &f64) -> bool {
    *time == 0.0
}

impl BatchEndpoint {
    fn capture(run: &CompactRun<Solver>, speed: Speed, reason: Option<StopReason>) -> Box<Self> {
        let sample = run
            .trace()
            .last()
            .expect("completed batch has an accepted sample");
        Box::new(Self {
            time: sample.time,
            trace_start_time: run.trace()[0].time,
            reason,
            experiment: run.experiment_progress().map(Box::new),
            solver: *run.stepper(),
            speed,
            adaptive: run.adaptive_status(),
            events: run.events(),
            generation: run.trace_generation(),
            sample_count: run.trace().len(),
            state: run.state().to_vec(),
            signals: if reason.is_some_and(|reason| matches!(reason.basis, StopBasis::Live)) {
                Arc::new(run.observation().clone())
            } else {
                Arc::clone(&sample.snapshot)
            },
            frozen_paths: run.frozen_paths().to_vec(),
            project_variables: run.project_variables().clone(),
            project_variable_blockers: run.project_variable_blockers(),
            parameters: run.parameter_readings(),
        })
    }

    fn observation<'a>(
        &'a self,
        names: &'a SlotNames,
        disabled_paths: &'a [DisabledPlacement],
        record_states: bool,
        origin: Option<&'a checkpoints::Origin>,
    ) -> Observation<'a> {
        Observation {
            time: self.time,
            trace_start_time: self.trace_start_time,
            origin,
            solver: self.solver,
            speed: self.speed,
            pace_pending: false,
            adaptive: self.adaptive,
            events: self.events,
            record_states,
            experiment: self.experiment.as_deref().map(std::borrow::Cow::Borrowed),
            mode: "paused",
            generation: self.generation,
            sample_count: self.sample_count,
            remaining_steps: 0,
            frozen_paths: &self.frozen_paths,
            disabled_paths,
            project_variables: &self.project_variables,
            project_variable_blockers: std::borrow::Cow::Borrowed(&self.project_variable_blockers),
            parameters: std::borrow::Cow::Borrowed(&self.parameters),
            failure: None,
            state: named_values(&names.states, &self.state),
            signals: named_values(&names.signals, &self.signals),
        }
    }
}

impl Execution {
    fn start_batch(&mut self, request: run_until::Start) -> Result<u64, ApiError> {
        if !(1..=MAX_STEPS).contains(&request.steps) {
            return Err(ApiError::bad_request(format!(
                "steps must be between 1 and {MAX_STEPS}"
            )));
        }
        if self.batch_active() {
            return Err(ApiError::conflict("a step batch is already active"));
        }
        let until = match (request.until, request.generation) {
            (None, None) => None,
            (Some(target), Some(generation)) => {
                if generation != self.run.trace_generation() {
                    return Err(ApiError::conflict("trace generation changed"));
                }
                Some(Box::new(Until::resolve(target, &self.run)?))
            }
            _ => {
                return Err(ApiError::invalid(
                    "run until requires both a stop target and its generation",
                ))
            }
        };
        let batch_id = self
            .last_batch_id
            .checked_add(1)
            .ok_or_else(|| ApiError::conflict("step batch identifier exhausted"))?;
        self.last_batch_id = batch_id;
        let matched = until.as_deref().and_then(|until| until.matched(&self.run));
        let (status, until) = if let Some(kind) = matched {
            self.run.pause();
            (
                BatchStatus::Completed(BatchEndpoint::capture(
                    &self.run,
                    self.speed,
                    Some(StopReason {
                        kind,
                        basis: StopBasis::Live,
                    }),
                )),
                None,
            )
        } else {
            self.run.resume();
            (
                BatchStatus::Active {
                    remaining: request.steps,
                },
                until,
            )
        };
        let drive_batch = matched.is_none();
        let pacing = (drive_batch && self.speed != Speed::Max)
            .then(|| Pacer::new(Instant::now(), self.run.time()));
        self.batch = Some(Batch {
            id: batch_id,
            status,
            until,
            pacing,
        });
        Ok(batch_id)
    }

    fn drive_step(
        &mut self,
        batch_id: u64,
        generation: u64,
        now: impl FnOnce() -> Instant,
    ) -> DriveStep {
        let Self {
            run,
            state_frames,
            speed,
            batch,
            panel_controls,
            journal,
            ..
        } = self;
        let Some(batch) = batch
            .as_mut()
            .filter(|batch| batch.id == batch_id && batch.status.in_flight())
        else {
            return DriveStep::Done;
        };
        if run.trace_generation() != generation {
            return DriveStep::Done;
        }
        if let Some(pacer) = &mut batch.pacing {
            if let Some(delay) = pacer.wait(now(), run.time(), *speed) {
                return DriveStep::Wait(delay);
            }
        }
        let remaining = match batch.status {
            BatchStatus::Active { remaining } => remaining - 1,
            BatchStatus::Finishing(_) => {
                let BatchStatus::Finishing(endpoint) = std::mem::replace(
                    &mut batch.status,
                    BatchStatus::Interrupted(InterruptedBoundary::capture(run)),
                ) else {
                    unreachable!("finishing batch");
                };
                batch.status = BatchStatus::Completed(endpoint);
                run.pause();
                return DriveStep::Done;
            }
            _ => unreachable!("drive has an in-flight batch"),
        };

        let before_experiment = run.experiment_applied();
        let result = if self
            .max_output_rows
            .is_some_and(|limit| run.trace().len() >= limit)
        {
            Err(BlockError::new(
                "scenario output recording reached its 64 MiB limit",
            ))
        } else {
            state_frames
                .as_mut()
                .map_or(Ok(()), recorded_frames::StateFrames::reserve_row)
        }
        .and_then(|()| match batch.until.as_deref() {
            Some(until) => until.step(run),
            None => run.step().map(|_| ()),
        });
        if run.experiment_applied() != before_experiment {
            if let Some(panel) = panel_controls {
                panel.revise();
            }
        }
        if let Err(error) = result {
            journal.failure(run, batch_id, &error);
            batch.status = BatchStatus::Failed(error.to_string());
            batch.until = None;
            run.pause();
            return DriveStep::Done;
        }
        if let Some(frames) = state_frames {
            frames.append(run.state());
        }
        journal.observe(run, journal::Basis::Accepted);
        let reason = batch
            .until
            .as_deref()
            .and_then(|until| {
                until
                    .matched(run)
                    .or_else(|| (remaining == 0).then_some(StopKind::StepLimit))
            })
            .map(|kind| StopReason {
                kind,
                basis: StopBasis::Accepted,
            });
        if remaining > 0 && reason.is_none() {
            batch.status = BatchStatus::Active { remaining };
            return DriveStep::Continue;
        }
        let endpoint = BatchEndpoint::capture(run, *speed, reason);
        batch.until = None;
        if batch.pacing.is_some() {
            batch.status = BatchStatus::Finishing(endpoint);
            DriveStep::Continue
        } else {
            batch.status = BatchStatus::Completed(endpoint);
            run.pause();
            DriveStep::Done
        }
    }

    fn batch_active(&self) -> bool {
        self.batch
            .as_ref()
            .is_some_and(|batch| batch.status.in_flight())
    }

    fn set_speed(&mut self, speed: Speed, now: Instant) -> bool {
        if self.speed == speed {
            return false;
        }
        let previous = std::mem::replace(&mut self.speed, speed);
        if let Some(batch) = self.batch.as_mut().filter(|batch| batch.status.in_flight()) {
            let boundary = self.run.time();
            if speed.is_max() {
                batch.pacing = None;
            } else if let Some(pacing) = &mut batch.pacing {
                pacing.retime(now, boundary, previous, speed);
            } else {
                batch.pacing = Some(Pacer::new(now, boundary));
            }
        }
        true
    }

    fn observe_live(&mut self) {
        self.journal.observe(&self.run, journal::Basis::Live);
    }

    fn reset_journal(&mut self) {
        self.journal.reset(&self.run);
    }

    fn revise_panel(&mut self) {
        if let Some(panel) = &mut self.panel_controls {
            panel.revise();
        }
    }

    fn remaining_steps(&self) -> usize {
        match self.batch.as_ref().map(|batch| &batch.status) {
            Some(BatchStatus::Active { remaining }) => *remaining,
            _ => 0,
        }
    }

    fn pause(&mut self) {
        if let Some(batch) = &mut self.batch {
            if batch.status.in_flight() {
                batch.status = BatchStatus::Interrupted(InterruptedBoundary::capture(&self.run));
                batch.until = None;
                batch.pacing = None;
            }
        }
        self.run.pause();
    }

    fn observation(&self) -> Observation<'_> {
        let mode = match self.run.mode() {
            RunMode::Paused => "paused",
            RunMode::Running => "running",
        };
        let failure = match self.batch.as_ref().map(|batch| &batch.status) {
            Some(BatchStatus::Failed(error)) => Some(error.as_str()),
            _ => None,
        };
        Observation {
            time: self.run.time(),
            trace_start_time: self.run.trace()[0].time,
            origin: self.origin.as_deref(),
            solver: *self.run.stepper(),
            speed: self.speed,
            pace_pending: self
                .batch
                .as_ref()
                .is_some_and(|batch| matches!(batch.status, BatchStatus::Finishing(_))),
            adaptive: self.run.adaptive_status(),
            events: self.run.events(),
            record_states: self.state_frames.is_some(),
            experiment: self.run.experiment_progress().map(std::borrow::Cow::Owned),
            mode,
            generation: self.run.trace_generation(),
            sample_count: self.run.trace().len(),
            remaining_steps: self.remaining_steps(),
            frozen_paths: self.run.frozen_paths(),
            disabled_paths: self.run.disabled_paths(),
            project_variables: self.run.project_variables(),
            project_variable_blockers: std::borrow::Cow::Owned(
                self.run.project_variable_blockers(),
            ),
            parameters: std::borrow::Cow::Owned(self.run.parameter_readings()),
            failure,
            state: self
                .run
                .named_state()
                .map(|(name, value)| named_value(name, value))
                .collect(),
            signals: named_values(&self.run.names().signals, self.run.observation()),
        }
    }

    fn response(&self, status: StatusCode) -> Response {
        (status, Json(self.observation())).into_response()
    }
}

struct ApiError {
    status: StatusCode,
    error: String,
}

impl ApiError {
    fn new(status: StatusCode, error: impl Into<String>) -> Self {
        Self {
            status,
            error: error.into(),
        }
    }

    fn unauthorized() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "a valid credential for this run is required",
        )
    }

    fn bad_request(error: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, error)
    }

    fn conflict(error: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, error)
    }

    fn invalid(error: impl std::fmt::Display) -> Self {
        Self::new(StatusCode::UNPROCESSABLE_ENTITY, error.to_string())
    }

    fn json(error: JsonRejection) -> Self {
        Self::new(error.status(), error.body_text())
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        #[derive(Serialize)]
        struct ErrorBody {
            error: String,
        }
        let mut response = (self.status, Json(ErrorBody { error: self.error })).into_response();
        if self.status == StatusCode::UNAUTHORIZED {
            response
                .headers_mut()
                .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        }
        response
    }
}
