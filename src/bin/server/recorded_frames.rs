//! Hosted continuous-state capture and random access to one accepted boundary.

use super::{
    ApiError, BlockError, DisabledPlacement, JsonObject, QualifiedName, Role, Server,
    SignalSelector,
};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Write};
use std::sync::Arc;

pub(super) const REQUEST_BYTES: usize = 128 * 1024;
const RESPONSE_BYTES: usize = 256 * 1024;
pub(super) const MAX_SELECTORS: usize = 512;
const STATE_VALUES: usize = 64 * 1024 * 1024 / size_of::<f64>();

pub(super) struct StateFrames {
    width: usize,
    max_values: usize,
    values: Vec<f64>,
}

impl StateFrames {
    pub(super) fn new(initial: &[f64]) -> Result<Self, BlockError> {
        let mut frames = Self {
            width: initial.len(),
            max_values: STATE_VALUES,
            values: Vec::new(),
        };
        frames.reserve_row()?;
        frames.append(initial);
        Ok(frames)
    }

    pub(super) fn reserve_row(&mut self) -> Result<(), BlockError> {
        let required = self
            .values
            .len()
            .checked_add(self.width)
            .filter(|&required| required <= self.max_values)
            .ok_or_else(|| {
                BlockError::new("continuous state recording reached its 64 MiB limit")
            })?;
        if required > self.values.capacity() {
            let capacity = required
                .max(self.values.capacity().saturating_mul(2))
                .min(self.max_values);
            self.values
                .try_reserve_exact(capacity - self.values.len())
                .map_err(|error| {
                    BlockError::new(format!("could not reserve a continuous state row: {error}"))
                })?;
        }
        Ok(())
    }

    pub(super) fn append(&mut self, state: &[f64]) {
        debug_assert_eq!(state.len(), self.width);
        debug_assert!(self.values.capacity() - self.values.len() >= self.width);
        self.values.extend_from_slice(state);
    }

    pub(super) fn reset(&mut self, initial: &[f64]) {
        self.values.clear();
        self.append(initial);
    }

    fn row(&self, index: usize) -> &[f64] {
        let start = index * self.width;
        &self.values[start..start + self.width]
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FrameQuery {
    generation: u64,
    #[serde(default, deserialize_with = "present")]
    index: Option<usize>,
    #[serde(default, deserialize_with = "present")]
    time: Option<f64>,
    #[serde(default)]
    signals: Vec<JsonObject<SignalSelector>>,
    #[serde(default)]
    states: Vec<JsonObject<SignalSelector>>,
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

enum Seek {
    Index(usize),
    Time(f64),
}

#[derive(Serialize)]
struct Frame<'a> {
    generation: u64,
    index: usize,
    time: f64,
    first_index: usize,
    first_time: f64,
    last_index: usize,
    last_time: f64,
    record_states: bool,
    signals: Vec<Reading<'a>>,
    states: Vec<Reading<'a>>,
}

#[derive(Serialize)]
struct Reading<'a> {
    instance: &'a [String],
    member: &'a str,
    value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable: Option<Unavailable>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Unavailable {
    Inactive,
    StateNotRecorded,
}

#[derive(Clone, Copy)]
enum Projection {
    Signal,
    State,
}

pub(super) async fn read(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<FrameQuery>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    let Json(JsonObject(request)) = request.map_err(|error| {
        if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError::new(
                error.status(),
                "frame request exceeds 128 KiB; split the projection",
            )
        } else {
            ApiError::json(error)
        }
    })?;
    let seek = match (request.index, request.time) {
        (Some(index), None) => Seek::Index(index),
        (None, Some(time)) if time.is_finite() => Seek::Time(time),
        _ => {
            return Err(ApiError::invalid(
                "provide exactly one index or finite time",
            ))
        }
    };
    if request.signals.len() + request.states.len() > MAX_SELECTORS {
        return Err(ApiError::bad_request(
            "a frame supports up to 512 selectors in total; split the projection",
        ));
    }
    let signals = selection(request.signals);
    let states = selection(request.states);
    let frame = {
        let execution = run.execution.lock().unwrap();
        let generation = execution.run.trace_generation();
        if request.generation != generation {
            drop(execution);
            return Ok(generation_conflict(generation));
        }
        let trace = execution.run.trace();
        let last_index = trace.len() - 1;
        let index = match seek {
            Seek::Index(index) if index <= last_index => index,
            Seek::Index(_) => {
                return Err(ApiError::bad_request("index is beyond the current trace"))
            }
            Seek::Time(time) => trace
                .partition_point(|row| row.time <= time)
                .saturating_sub(1),
        };
        let sample = &trace[index];
        let disabled = execution.run.disabled_paths();
        let state_row = execution
            .state_frames
            .as_ref()
            .map(|frames| frames.row(index));
        Frame {
            generation,
            index,
            time: sample.time,
            first_index: 0,
            first_time: trace[0].time,
            last_index,
            last_time: trace[last_index].time,
            record_states: state_row.is_some(),
            signals: project(
                &signals,
                &run.names.signals,
                Some(&sample.snapshot),
                disabled,
                Projection::Signal,
            )?,
            states: project(
                &states,
                &run.names.states,
                state_row,
                disabled,
                Projection::State,
            )?,
        }
    };
    let mut body = FrameBody(Vec::new());
    serde_json::to_writer(&mut body, &frame).map_err(|error| {
        if error.is_io() {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "frame exceeds 256 KiB; split the projection",
            )
        } else {
            ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "could not encode frame")
        }
    })?;
    Ok(([(header::CONTENT_TYPE, "application/json")], body.0).into_response())
}

pub(super) fn generation_conflict(generation: u64) -> Response {
    #[derive(Serialize)]
    struct Reset {
        error: &'static str,
        generation: u64,
    }
    (
        StatusCode::CONFLICT,
        Json(Reset {
            error: "trace generation changed",
            generation,
        }),
    )
        .into_response()
}

pub(super) fn selection(selectors: Vec<JsonObject<SignalSelector>>) -> BTreeSet<QualifiedName> {
    selectors
        .into_iter()
        .map(|JsonObject(SignalSelector { instance, member })| QualifiedName { instance, member })
        .collect()
}

fn project<'a>(
    names: &'a BTreeSet<QualifiedName>,
    slots: &BTreeMap<Arc<QualifiedName>, usize>,
    values: Option<&[f64]>,
    disabled: &[DisabledPlacement],
    projection: Projection,
) -> Result<Vec<Reading<'a>>, ApiError> {
    let namespace = match projection {
        Projection::Signal => "output",
        Projection::State => "state",
    };
    names
        .iter()
        .map(|name| {
            let &slot = slots
                .get(name)
                .ok_or_else(|| ApiError::bad_request(format!("unknown {namespace} {name}")))?;
            let inactive = disabled.iter().any(|placement| {
                name.instance.starts_with(&placement.path)
                    && (matches!(projection, Projection::State)
                        || name.instance.len() > placement.path.len())
            });
            let (value, unavailable) = match (inactive, values) {
                (true, _) => (None, Some(Unavailable::Inactive)),
                (false, None) => (None, Some(Unavailable::StateNotRecorded)),
                (false, Some(values)) => (Some(values[slot]), None),
            };
            Ok(Reading {
                instance: &name.instance,
                member: &name.member,
                value,
                unavailable,
            })
        })
        .collect()
}

struct FrameBody(Vec<u8>);

impl Write for FrameBody {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > RESPONSE_BYTES - self.0.len() {
            return Err(io::Error::other("frame exceeds 256 KiB"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{batch_receipt, create, drive, Batch, BatchStatus, CreateRequest, ReceiptQuery};
    use axum::body::to_bytes;
    use axum::extract::Query;
    use serde_json::{json, Value};

    #[tokio::test]
    async fn exhausted_state_capture_fails_before_a_scheduled_boundary() {
        let server = Server::default();
        let model: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/unit_delay_feedback.json"
        ))
        .unwrap();
        let request: CreateRequest = serde_json::from_str(
            &json!({
                "model": model, "step_size": 0.125, "events": true, "record_states": true,
                "experiment": {
                    "kind": "rt-sym-experiment", "version": 1, "writes": [{
                        "time": 0.25, "target": {"kind": "parameter", "path": ["gain"], "member": "gain"},
                        "value": 3
                    }]
                }
            })
            .to_string(),
        )
        .unwrap();
        create(State(server.clone()), Ok(Json(request)))
            .await
            .unwrap_or_else(|error| panic!("{}", error.error));
        let hosted = Arc::clone(&server.runs.lock().unwrap()[&1]);
        {
            let mut execution = hosted.execution.lock().unwrap();
            execution.state_frames.as_mut().unwrap().max_values = 2;
            execution.run.resume();
            execution.last_batch_id = 1;
            execution.batch = Some(Batch {
                id: 1,
                status: BatchStatus::Active { remaining: 2 },
                until: None,
                pacing: None,
            });
        }
        drive(Arc::clone(&hosted), 1, 0).await;

        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer {}", hosted.observer).parse().unwrap(),
        );
        let receipt = batch_receipt(
            State(server.clone()),
            Path(("1".into(), "1".into())),
            headers.clone(),
            Ok(Query(ReceiptQuery {
                run_scope: hosted.scope.clone(),
            })),
        )
        .await
        .unwrap_or_else(|error| panic!("{}", error.error));
        let payload: Value =
            serde_json::from_slice(&to_bytes(receipt.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(payload["status"], "failed");
        assert!(payload["failure"].as_str().unwrap().contains("64 MiB"));
        {
            let execution = hosted.execution.lock().unwrap();
            assert_eq!(execution.run.time(), 0.125);
            assert_eq!(execution.run.state(), &[0.125]);
            assert_eq!(execution.run.trace().len(), 2);
            assert_eq!(execution.run.experiment_applied(), 0);
            assert_eq!(execution.run.mode(), rt_sym::run::RunMode::Paused);
        }
        let frame = read(
            State(server),
            Path("1".into()),
            headers,
            Ok(Json(
                serde_json::from_value(json!({
                    "generation": 0, "index": 1,
                    "signals": [{"instance": ["memory"], "member": "y"}],
                    "states": [{"instance": ["plant"], "member": "x"}],
                }))
                .unwrap(),
            )),
        )
        .await
        .unwrap_or_else(|error| panic!("{}", error.error));
        let payload: Value =
            serde_json::from_slice(&to_bytes(frame.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(payload["last_index"], 1);
        assert_eq!(payload["signals"][0]["value"], 2.0);
        assert_eq!(payload["states"][0]["value"], 0.125);
    }

    #[test]
    fn frame_body_stops_at_its_byte_limit() {
        let mut body = FrameBody(Vec::new());
        assert!(body.write_all(&vec![0; RESPONSE_BYTES]).is_ok());
        assert!(body.write_all(&[0]).is_err());
        assert_eq!(body.0.len(), RESPONSE_BYTES);
    }
}
