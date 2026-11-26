use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::{Run, RunMode};
use rt_sym::solver::ForwardEuler;
use rt_sym::Document;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::Write as _;
use std::sync::{Arc, Mutex};
use std::time::Duration;

const MAX_STEPS: usize = 10_000;
const STEPS_PER_TURN: usize = 32;
const DEFAULT_PAGE_SIZE: usize = 128;
const MAX_PAGE_SIZE: usize = 512;

#[path = "server/transport.rs"]
mod transport;

fn main() -> Result<(), Box<dyn Error>> {
    transport::run(router())
}

fn router() -> Router {
    Router::new()
        .route("/v1/runs", post(create))
        .route("/v1/runs/{id}/model", get(model))
        .route("/v1/runs/{id}/snapshot", get(snapshot))
        .route("/v1/runs/{id}/samples", get(samples))
        .route("/v1/runs/{id}/start", post(start))
        .route("/v1/runs/{id}/pause", post(pause))
        .route("/v1/runs/{id}/parameter", post(edit))
        .route("/v1/runs/{id}/restart", post(restart))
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
}

struct HostedRun {
    controller: String,
    observer: String,
    model: Box<RawValue>,
    execution: Mutex<Execution>,
}

struct Execution {
    run: Run<ForwardEuler>,
    batch: Option<Batch>,
    failure: Option<String>,
}

struct Batch {
    identity: Arc<()>,
    remaining: usize,
}

#[derive(Clone, Copy)]
enum Role {
    Reader,
    Controller,
}

impl Server {
    fn authorized_run(
        &self,
        id: &str,
        headers: &HeaderMap,
        required: Role,
    ) -> Result<Arc<HostedRun>, ApiError> {
        let token = headers
            .get(header::AUTHORIZATION)
            .and_then(|header| header.to_str().ok())
            .and_then(|value| value.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
            .map(|(_, token)| token)
            .ok_or_else(ApiError::unauthorized)?;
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
struct Create {
    model: Box<RawValue>,
    step_size: f64,
}

#[derive(Serialize)]
struct Created {
    run_id: usize,
    controller: String,
    observer: String,
}

async fn create(
    State(server): State<Server>,
    request: Result<Json<Create>, JsonRejection>,
) -> Result<impl IntoResponse, ApiError> {
    let Json(request) = request.map_err(ApiError::json)?;
    let document = Document::from_json(request.model.get()).map_err(ApiError::invalid)?;
    let diagram = CompiledDiagram::compile(&document).map_err(ApiError::invalid)?;
    let mut run = Run::new(diagram, ForwardEuler, request.step_size).map_err(ApiError::invalid)?;
    run.pause();

    let controller = token()?;
    let observer = token()?;
    // A run must never grant its observer the controller's authority.
    if controller == observer {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not create distinct credentials",
        ));
    }
    let hosted = HostedRun {
        controller: controller.clone(),
        observer: observer.clone(),
        model: request.model,
        execution: Mutex::new(Execution {
            run,
            batch: None,
            failure: None,
        }),
    };
    let mut runs = server.runs.lock().unwrap();
    let run_id = runs.len() + 1;
    runs.insert(run_id, Arc::new(hosted));
    Ok((
        StatusCode::CREATED,
        Json(Created {
            run_id,
            controller,
            observer,
        }),
    ))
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    steps: usize,
}

async fn start(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Start>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(request) = request.map_err(ApiError::json)?;
    if !(1..=MAX_STEPS).contains(&request.steps) {
        return Err(ApiError::bad_request(format!(
            "steps must be between 1 and {MAX_STEPS}"
        )));
    }
    let identity = Arc::new(());
    let response = {
        let mut execution = run.execution.lock().unwrap();
        if execution.batch.is_some() {
            return Err(ApiError::conflict("a step batch is already active"));
        }
        execution.run.resume();
        execution.failure = None;
        execution.batch = Some(Batch {
            identity: identity.clone(),
            remaining: request.steps,
        });
        execution.response(StatusCode::ACCEPTED)
    };
    tokio::spawn(drive(run, identity));
    Ok(response)
}

async fn drive(run: Arc<HostedRun>, identity: Arc<()>) {
    loop {
        for _ in 0..STEPS_PER_TURN {
            let mut execution = run.execution.lock().unwrap();
            let Some(batch) = &execution.batch else {
                return;
            };
            if !Arc::ptr_eq(&identity, &batch.identity) {
                return;
            }
            let remaining = batch.remaining - 1;
            if let Err(error) = execution.run.step() {
                execution.failure = Some(error.to_string());
                execution.pause();
                return;
            }
            if remaining == 0 {
                execution.pause();
                return;
            }
            execution.batch.as_mut().expect("active batch").remaining = remaining;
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
    Ok(execution.response(StatusCode::OK))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    instance: Vec<String>,
    member: String,
    value: f64,
}

async fn edit(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<Edit>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(edit) = request.map_err(ApiError::json)?;
    let mut execution = run.execution.lock().unwrap();
    if execution.batch.is_some() {
        return Err(ApiError::conflict("parameter edits require a paused run"));
    }
    let parameter = QualifiedName {
        instance: edit.instance,
        member: edit.member,
    };
    execution
        .run
        .edit_parameter(&parameter, edit.value)
        .map_err(ApiError::invalid)?;
    Ok(execution.response(StatusCode::OK))
}

async fn restart(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Controller)?;
    let mut execution = run.execution.lock().unwrap();
    // The core restart preserves the mode. Cancel this HTTP batch only after it succeeds.
    execution.run.restart().map_err(ApiError::invalid)?;
    execution.pause();
    execution.failure = None;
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
    let limit = request.limit.unwrap_or(DEFAULT_PAGE_SIZE);
    if !(1..=MAX_PAGE_SIZE).contains(&limit) {
        return Err(ApiError::bad_request(format!(
            "limit must be between 1 and {MAX_PAGE_SIZE}"
        )));
    }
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
            signals: signals(&record.snapshot),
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

fn signals(snapshot: &Snapshot) -> Vec<NamedValue<'_>> {
    snapshot
        .signals
        .iter()
        .map(|(name, &value)| NamedValue {
            instance: &name.instance,
            member: &name.member,
            value,
        })
        .collect()
}

#[derive(Serialize)]
struct Observation<'a> {
    time: f64,
    mode: &'static str,
    generation: u64,
    sample_count: usize,
    remaining_steps: usize,
    failure: Option<&'a str>,
    state: Vec<NamedValue<'a>>,
    signals: Vec<NamedValue<'a>>,
}

impl Execution {
    fn pause(&mut self) {
        self.batch = None;
        self.run.pause();
    }

    fn response(&self, status: StatusCode) -> Response {
        let mode = match self.run.mode() {
            RunMode::Paused => "paused",
            RunMode::Running => "running",
        };
        (
            status,
            Json(Observation {
                time: self.run.time(),
                mode,
                generation: self.run.trace_generation(),
                sample_count: self.run.trace().len(),
                remaining_steps: self.batch.as_ref().map_or(0, |batch| batch.remaining),
                failure: self.failure.as_deref(),
                state: self
                    .run
                    .named_state()
                    .map(|(name, value)| NamedValue {
                        instance: &name.instance,
                        member: &name.member,
                        value,
                    })
                    .collect(),
                signals: signals(self.run.observation()),
            }),
        )
            .into_response()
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
