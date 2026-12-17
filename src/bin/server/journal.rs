use super::{recorded_frames, ApiError, QualifiedName, Role, Server, Solver};
use axum::extract::rejection::QueryRejection;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rt_sym::blocks::BlockError;
use rt_sym::experiment::{ExperimentStamp, ExperimentTarget};
use rt_sym::run::{CompactRun, ControlMode};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::VecDeque;
use std::io::{self, Write};

const MAX_RECORDS: usize = 512;
const MAX_RETAINED_BYTES: usize = 1024 * 1024;
const MAX_RECORD_BYTES: usize = 64 * 1024;
const MAX_PAGE_BYTES: usize = 256 * 1024;
const MAX_PAGE_RECORDS: usize = 128;
const MAX_ALARM_BYTES: usize = 512 * 1024;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Basis {
    Startup,
    Accepted,
    Live,
    Failure,
}

#[derive(Serialize)]
struct Target<'a> {
    instance: &'a [String],
    #[serde(skip_serializing_if = "Option::is_none")]
    member: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
enum Mode {
    Off,
    On,
    Armed { deadline: f64 },
}

impl From<ControlMode> for Mode {
    fn from(value: ControlMode) -> Self {
        match value {
            ControlMode::Off => Self::Off,
            ControlMode::On => Self::On,
            ControlMode::Armed { deadline } => Self::Armed { deadline },
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Event<'a> {
    ScheduleApplied {
        group: &'a ExperimentStamp,
    },
    ControlTransition {
        operation: &'static str,
        previous: Mode,
        current: Mode,
    },
    AlarmRaised {
        alarm: &'a str,
    },
    AlarmCleared {
        alarm: &'a str,
    },
    BatchFailed {
        batch_id: u64,
        error: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        attempted_time: Option<f64>,
    },
}

impl Event<'_> {
    fn label(&self) -> &'static str {
        match self {
            Self::ScheduleApplied { .. } => "Scheduled settings applied",
            Self::ControlTransition { .. } => "Control changed",
            Self::AlarmRaised { .. } => "Alarm raised",
            Self::AlarmCleared { .. } => "Alarm cleared",
            Self::BatchFailed { .. } => "Batch failed",
        }
    }

    fn kind(&self) -> &'static str {
        match self {
            Self::ScheduleApplied { .. } => "schedule_applied",
            Self::ControlTransition { .. } => "control_transition",
            Self::AlarmRaised { .. } => "alarm_raised",
            Self::AlarmCleared { .. } => "alarm_cleared",
            Self::BatchFailed { .. } => "batch_failed",
        }
    }
}

#[derive(Serialize)]
struct Position {
    sequence: u64,
    index: usize,
    time: f64,
    basis: Basis,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum AlarmState {
    Active,
    Inactive,
    Unavailable,
}

fn alarm_value(value: Option<f64>) -> Option<bool> {
    match value {
        Some(1.0) => Some(true),
        Some(0.0) => Some(false),
        _ => None,
    }
}

impl From<Option<bool>> for AlarmState {
    fn from(value: Option<bool>) -> Self {
        match value {
            Some(true) => Self::Active,
            Some(false) => Self::Inactive,
            None => Self::Unavailable,
        }
    }
}

#[derive(Serialize)]
struct AlarmStatus<'a> {
    name: &'a str,
    state: AlarmState,
}

#[derive(Clone, Copy)]
struct Alarm {
    slot: Option<usize>,
    state: AlarmState,
    last_valid: Option<bool>,
}

pub(super) struct JournalBaseline {
    controls: Vec<ControlMode>,
    alarms: Vec<Alarm>,
    groups: usize,
}

fn copy<T: Copy>(values: &[T]) -> Result<Vec<T>, BlockError> {
    let mut result = Vec::new();
    result.try_reserve_exact(values.len()).map_err(|error| {
        BlockError::new(format!(
            "could not reserve checkpoint journal data: {error}"
        ))
    })?;
    result.extend_from_slice(values);
    Ok(result)
}

pub(super) struct Journal {
    entries: VecDeque<Box<RawValue>>,
    bytes: usize,
    head: u64,
    controls: Vec<ControlMode>,
    alarms: Vec<Alarm>,
    groups: usize,
}

impl Journal {
    pub(super) fn checkpoint_bytes(&self) -> Option<usize> {
        size_of::<JournalBaseline>()
            .checked_add(self.controls.len().checked_mul(size_of::<ControlMode>())?)?
            .checked_add(self.alarms.len().checked_mul(size_of::<Alarm>())?)
    }

    pub(super) fn checkpoint(&self) -> Result<JournalBaseline, BlockError> {
        Ok(JournalBaseline {
            controls: copy(&self.controls)?,
            alarms: copy(&self.alarms)?,
            groups: self.groups,
        })
    }

    pub(super) fn from_checkpoint(saved: &JournalBaseline) -> Result<Self, BlockError> {
        Ok(Self {
            entries: VecDeque::new(),
            bytes: 0,
            head: 0,
            controls: copy(&saved.controls)?,
            alarms: copy(&saved.alarms)?,
            groups: saved.groups,
        })
    }

    pub fn new(run: &CompactRun<Solver>) -> Self {
        let mut journal = Self {
            entries: VecDeque::new(),
            bytes: 0,
            head: 0,
            controls: run
                .committed_controls()
                .map(|(_, _, initial, _)| initial)
                .collect(),
            alarms: run
                .experiment_alarms()
                .iter()
                .map(|alarm| Alarm {
                    slot: run.condition_slot(&alarm.signal).ok(),
                    state: AlarmState::Unavailable,
                    last_valid: None,
                })
                .collect(),
            groups: 0,
        };
        journal.observe(run, Basis::Startup);
        journal
    }

    pub fn reset(&mut self, run: &CompactRun<Solver>) {
        self.entries.clear();
        self.bytes = 0;
        self.head = 0;
        self.groups = 0;
        for (last, (_, _, initial, _)) in self.controls.iter_mut().zip(run.committed_controls()) {
            *last = initial;
        }
        for alarm in &mut self.alarms {
            alarm.last_valid = None;
            alarm.state = AlarmState::Unavailable;
        }
        self.observe(run, Basis::Startup);
    }

    pub fn observe(&mut self, run: &CompactRun<Solver>, basis: Basis) {
        if let Some(group) = run
            .experiment_stamp()
            .filter(|group| group.group_index >= self.groups)
        {
            self.groups = group.group_index + 1;
            let targets = group
                .writes
                .iter()
                .filter_map(|write| match &write.target {
                    ExperimentTarget::Parameter { path, .. } => Some(Target {
                        instance: path,
                        member: None,
                    }),
                    ExperimentTarget::ProjectVariable { .. } => None,
                })
                .collect();
            self.push(run, basis, Event::ScheduleApplied { group }, targets);
        }
        if !self.controls.is_empty() {
            let mut changes = Vec::new();
            for (last, (name, operation, _, current)) in
                self.controls.iter_mut().zip(run.committed_controls())
            {
                if *last != current {
                    changes.push((name, operation, *last, current));
                    *last = current;
                }
            }
            changes.sort_unstable_by_key(|(name, ..)| *name);
            for (name, operation, previous, current) in changes {
                self.push(
                    run,
                    basis,
                    Event::ControlTransition {
                        operation,
                        previous: previous.into(),
                        current: current.into(),
                    },
                    vec![Target {
                        instance: &name.instance,
                        member: Some(&name.member),
                    }],
                );
            }
        }
        for (index, definition) in run.experiment_alarms().iter().enumerate() {
            let alarm = &mut self.alarms[index];
            let value = alarm_value(alarm.slot.map(|slot| run.observation()[slot]));
            alarm.state = value.into();
            let Some(value) = value else { continue };
            let previous = alarm.last_valid.replace(value).unwrap_or(false);
            if previous == value {
                continue;
            }
            let name = &definition.name;
            let event = if value {
                Event::AlarmRaised { alarm: name }
            } else {
                Event::AlarmCleared { alarm: name }
            };
            let signal = &definition.signal;
            self.push(
                run,
                basis,
                event,
                vec![Target {
                    instance: &signal.instance,
                    member: Some(&signal.member),
                }],
            );
        }
    }

    pub fn failure(&mut self, run: &CompactRun<Solver>, batch_id: u64, error: &BlockError) {
        let message = error.to_string();
        let targets = error
            .affected_member()
            .map(|(qualified, output)| Target {
                instance: &qualified.instance,
                member: output.then_some(qualified.member.as_str()),
            })
            .into_iter()
            .collect();
        self.push(
            run,
            Basis::Failure,
            Event::BatchFailed {
                batch_id,
                error: &message,
                attempted_time: error.attempted_time(),
            },
            targets,
        );
    }

    fn push(
        &mut self,
        run: &CompactRun<Solver>,
        basis: Basis,
        event: Event<'_>,
        targets: Vec<Target<'_>>,
    ) {
        #[derive(Serialize)]
        struct Record<'a> {
            #[serde(flatten)]
            position: &'a Position,
            label: &'static str,
            targets: &'a [Target<'a>],
            #[serde(flatten)]
            event: &'a Event<'a>,
        }

        #[derive(Serialize)]
        struct Omitted<'a> {
            #[serde(flatten)]
            position: &'a Position,
            kind: &'static str,
            label: &'static str,
            targets: [(); 0],
            omitted_details: bool,
            omitted_targets: usize,
            #[serde(skip_serializing_if = "Option::is_none")]
            batch_id: Option<u64>,
            #[serde(skip_serializing_if = "Option::is_none")]
            attempted_time: Option<f64>,
        }

        let position = Position {
            sequence: self.head,
            index: run.trace().len() - 1,
            time: run.time(),
            basis,
        };
        let kind = event.kind();
        let label = event.label();
        let mut buffer = JournalBuffer(Vec::new(), MAX_RECORD_BYTES);
        let entry = if serde_json::to_writer(
            &mut buffer,
            &Record {
                position: &position,
                label,
                targets: &targets,
                event: &event,
            },
        )
        .is_ok()
        {
            RawValue::from_string(String::from_utf8(buffer.0).expect("journal JSON is UTF-8"))
                .expect("journal JSON is valid")
        } else {
            let (batch_id, attempted_time) = match event {
                Event::BatchFailed {
                    batch_id,
                    attempted_time,
                    ..
                } => (Some(batch_id), attempted_time),
                _ => (None, None),
            };
            let omitted_targets = match event {
                Event::ScheduleApplied { group } => group.writes.len(),
                _ => targets.len(),
            };
            serde_json::value::to_raw_value(&Omitted {
                position: &position,
                kind,
                label,
                targets: [],
                omitted_details: true,
                omitted_targets,
                batch_id,
                attempted_time,
            })
            .expect("omitted journal record serializes")
        };
        self.head += 1;
        self.bytes += entry.get().len();
        self.entries.push_back(entry);
        while self.entries.len() > MAX_RECORDS || self.bytes > MAX_RETAINED_BYTES {
            self.bytes -= self
                .entries
                .pop_front()
                .expect("journal exceeds its bounds")
                .get()
                .len();
        }
    }

    fn page(&self, run: &CompactRun<Solver>, query: JournalQuery) -> Result<Response, ApiError> {
        let limit = query.limit.unwrap_or(MAX_PAGE_RECORDS);
        if !(1..=MAX_PAGE_RECORDS).contains(&limit) {
            return Err(ApiError::invalid("journal limit must be between 1 and 128"));
        }
        let generation = run.trace_generation();
        let reset = query
            .generation
            .is_some_and(|requested| requested != generation);
        let requested = if reset { 0 } else { query.sequence };
        let oldest_sequence = self.head - self.entries.len() as u64;
        let start = requested.clamp(oldest_sequence, self.head);
        let alarms: Vec<_> = run
            .experiment_alarms()
            .iter()
            .zip(&self.alarms)
            .map(|(alarm, current)| AlarmStatus {
                name: &alarm.name,
                state: current.state,
            })
            .collect();
        let mut page = JournalPage {
            generation,
            reset,
            oldest_sequence,
            next_sequence: start,
            head_sequence: self.head,
            gap: (requested < oldest_sequence).then_some(Gap {
                start: requested,
                end: oldest_sequence,
            }),
            records: Vec::new(),
            alarms,
        };
        // Account for the actual alarm names (including JSON escaping). Leave room for
        // the growing sequence field and one comma per row.
        let mut bytes = serde_json::to_vec(&page)
            .expect("journal page serializes")
            .len()
            + 20;
        for entry in self
            .entries
            .iter()
            .skip((start - oldest_sequence) as usize)
            .take(limit)
        {
            bytes += entry.get().len() + 1;
            if bytes > MAX_PAGE_BYTES {
                break;
            }
            page.records.push(entry);
            page.next_sequence += 1;
        }
        Ok(Json(page).into_response())
    }
}

struct JournalBuffer(Vec<u8>, usize);

impl Write for JournalBuffer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > self.1 - self.0.len() {
            return Err(io::Error::other("journal response exceeded its byte limit"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct JournalQuery {
    generation: Option<u64>,
    #[serde(default)]
    sequence: u64,
    limit: Option<usize>,
}

#[derive(Serialize)]
struct Gap {
    start: u64,
    end: u64,
}

#[derive(Serialize)]
struct JournalPage<'a> {
    generation: u64,
    reset: bool,
    oldest_sequence: u64,
    next_sequence: u64,
    head_sequence: u64,
    gap: Option<Gap>,
    records: Vec<&'a RawValue>,
    alarms: Vec<AlarmStatus<'a>>,
}

pub(super) async fn read(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    query: Result<Query<JournalQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    let Query(query) = query.map_err(|error| ApiError::bad_request(error.body_text()))?;
    let execution = run.execution.lock().unwrap();
    execution.journal.page(&execution.run, query)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AlarmQuery {
    generation: u64,
    index: usize,
}

#[derive(Serialize)]
struct RecordedAlarm<'a> {
    name: &'a str,
    signal: &'a QualifiedName,
    state: AlarmState,
}

#[derive(Serialize)]
struct RecordedAlarms<'a> {
    generation: u64,
    index: usize,
    time: f64,
    alarms: Vec<RecordedAlarm<'a>>,
}

pub(super) async fn read_alarms(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    query: Result<Query<AlarmQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Reader)?;
    let Query(query) = query.map_err(|error| ApiError::bad_request(error.body_text()))?;
    let execution = hosted.execution.lock().unwrap();
    let run = &execution.run;
    let generation = run.trace_generation();
    if query.generation != generation {
        return Ok(recorded_frames::generation_conflict(generation));
    }
    let row = run
        .trace()
        .get(query.index)
        .ok_or_else(|| ApiError::bad_request("index is beyond the current trace"))?;
    let alarms = run
        .experiment_alarms()
        .iter()
        .zip(&execution.journal.alarms)
        .map(|(definition, alarm)| RecordedAlarm {
            name: &definition.name,
            signal: &definition.signal,
            state: alarm_value(alarm.slot.map(|slot| row.snapshot[slot])).into(),
        })
        .collect();
    let mut buffer = JournalBuffer(Vec::new(), MAX_ALARM_BYTES);
    serde_json::to_writer(
        &mut buffer,
        &RecordedAlarms {
            generation,
            index: query.index,
            time: row.time,
            alarms,
        },
    )
    .map_err(|error| {
        if error.is_io() {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "recorded alarms exceed 512 KiB",
            )
        } else {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "could not encode recorded alarms",
            )
        }
    })?;
    Ok(([(header::CONTENT_TYPE, "application/json")], buffer.0).into_response())
}

pub(super) async fn script() -> impl IntoResponse {
    (
        [(
            axum::http::header::CONTENT_TYPE,
            "text/javascript; charset=utf-8",
        )],
        include_str!("journal/view.js"),
    )
}

pub(super) async fn style() -> impl IntoResponse {
    (
        [(axum::http::header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("journal/style.css"),
    )
}
