//! Saved panel control capabilities and bounded request replay for a hosted run.

use super::{ApiError, Execution, JsonObject, Role, Server, Solver};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use rt_sym::diagram::{ParameterSetting, QualifiedName};
use rt_sym::run::CompactRun;
use rt_sym::{DefinitionKind, Document};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Target {
    ProjectVariable { name: String },
    Parameter { path: Vec<String>, member: String },
}

enum Owner {
    ProjectVariable(String),
    Parameter(QualifiedName),
    Disabled { value: f64, blocker: String },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Widget {
    Knob {
        minimum: f64,
        increment: f64,
        increments: f64,
    },
    Switch {
        off: JsonObject<Position>,
        on: JsonObject<Position>,
    },
}

#[derive(Deserialize)]
struct Position {
    label: String,
    value: f64,
}

impl Widget {
    fn valid(&self) -> bool {
        match self {
            Self::Knob {
                minimum,
                increment,
                increments,
            } => {
                if !minimum.is_finite()
                    || !increment.is_finite()
                    || *increment <= 0.0
                    || !(1.0..=1000.0).contains(increments)
                    || increments.fract() != 0.0
                {
                    return false;
                }
                let mut previous = *minimum;
                for tick in 1..=*increments as u16 {
                    let next = minimum + increment * f64::from(tick);
                    if !next.is_finite() || next <= previous {
                        return false;
                    }
                    previous = next;
                }
                true
            }
            Self::Switch {
                off: JsonObject(off),
                on: JsonObject(on),
            } => {
                !off.label.trim().is_empty()
                    && !on.label.trim().is_empty()
                    && off.label.trim() != on.label.trim()
                    && off.value.is_finite()
                    && on.value.is_finite()
                    && off.value != on.value
            }
        }
    }

    fn value(&self, setting: &Setting) -> Result<f64, &'static str> {
        match (self, setting) {
            (
                Self::Knob {
                    minimum,
                    increment,
                    increments,
                },
                Setting::Knob(JsonObject(tick)),
            ) => {
                let tick = u16::try_from(tick.tick)
                    .ok()
                    .filter(|tick| f64::from(*tick) <= *increments)
                    .ok_or("the knob tick lies outside its saved range")?;
                Ok(minimum + increment * f64::from(tick))
            }
            (
                Self::Switch {
                    off: JsonObject(off),
                    on: JsonObject(on),
                },
                Setting::Switch(JsonObject(position)),
            ) => match position.position.as_str() {
                "off" => Ok(off.value),
                "on" => Ok(on.value),
                _ => Err("switch position must be off or on"),
            },
            _ => Err("the setting does not match the saved control kind"),
        }
    }
}

struct Control {
    id: String,
    owner: Owner,
    widget: Widget,
}

impl Owner {
    fn reading(&self, run: &CompactRun<Solver>) -> Result<ParameterSetting, String> {
        match self {
            Self::ProjectVariable(name) => run.project_variable_setting(name),
            Self::Parameter(parameter) => run.parameter_setting(parameter),
            Self::Disabled { value, blocker } => Some(ParameterSetting {
                value: *value,
                blocker: Some(blocker.clone()),
            }),
        }
        .ok_or_else(|| "the saved target no longer owns an editable parameter".into())
    }

    fn apply(&self, run: &mut CompactRun<Solver>, value: f64) -> Result<(), String> {
        match self {
            Self::ProjectVariable(name) => run.edit_project_variable_at_boundary(name, value),
            Self::Parameter(parameter) => run.edit_parameter_at_boundary(parameter, value),
            Self::Disabled { blocker, .. } => return Err(blocker.clone()),
        }
        .map_err(|error| error.to_string())
    }
}

fn owner(target: Target, document: &Document, run: &CompactRun<Solver>) -> Option<Owner> {
    match target {
        Target::ProjectVariable { name } => run
            .project_variables()
            .contains_key(&name)
            .then_some(Owner::ProjectVariable(name)),
        Target::Parameter { path, member } => {
            let parameter = QualifiedName {
                instance: path,
                member,
            };
            if run.parameter_setting(&parameter).is_some() {
                return Some(Owner::Parameter(parameter));
            }

            // A dormant unbound leaf has no numerical slot. Keep its declaration readable and blocked.
            let mut graph = &document.root;
            let mut enclosing = None;
            let mut disabled = None;
            for (index, id) in parameter.instance.iter().enumerate() {
                let placement = graph.instances.get(id)?;
                let definition = document.definitions.get(&placement.definition)?;
                if disabled.is_none() && placement.disabled.is_some() {
                    disabled = Some(&parameter.instance[..=index]);
                }
                if index + 1 == parameter.instance.len() {
                    let path = disabled?;
                    if placement.parameter_refs.contains_key(&parameter.member)
                        || enclosing.is_some_and(|bindings: &rt_sym::SubsystemBindings| {
                            bindings.parameters.values().flatten().any(|target| {
                                target.instance == *id && target.member == parameter.member
                            })
                        })
                    {
                        return None;
                    }
                    let default = *definition.parameters.get(&parameter.member)?;
                    let value = placement
                        .parameters
                        .get(&parameter.member)
                        .copied()
                        .unwrap_or(default);
                    return Some(Owner::Disabled {
                        value,
                        blocker: format!(
                            "parameter {parameter} is inactive under disabled placement {path:?}"
                        ),
                    });
                }
                let DefinitionKind::Subsystem {
                    graph: inner,
                    bindings,
                } = &definition.kind
                else {
                    return None;
                };
                graph = inner;
                enclosing = Some(bindings);
            }
            None
        }
    }
}

#[derive(Deserialize)]
struct ModelPanel<'a> {
    #[serde(borrow)]
    operator_panel: Option<JsonObject<Panel<'a>>>,
}

#[derive(Deserialize)]
struct Panel<'a> {
    #[serde(borrow)]
    cards: Vec<&'a RawValue>,
}

#[derive(Deserialize)]
struct CardIdentity<'a> {
    id: std::borrow::Cow<'a, str>,
}

#[derive(Deserialize)]
struct SavedControl {
    id: String,
    label: String,
    #[serde(default, rename = "units", deserialize_with = "some_text")]
    _units: Option<String>,
    target: JsonObject<Target>,
    #[serde(flatten)]
    widget: Widget,
}

fn some_text<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

pub(super) struct Controls {
    cards: Vec<Control>,
    revision: u64,
    receipt: Option<Receipt>,
}

impl Controls {
    pub(super) fn load(
        raw: &RawValue,
        document: &Document,
        run: &CompactRun<Solver>,
    ) -> Option<Box<Self>> {
        let JsonObject(panel) = serde_json::from_str::<ModelPanel<'_>>(raw.get())
            .ok()?
            .operator_panel?;
        let mut counts = BTreeMap::new();
        for card in &panel.cards {
            if let Ok(identity) = serde_json::from_str::<JsonObject<CardIdentity<'_>>>(card.get()) {
                *counts.entry(identity.0.id).or_insert(0) += 1;
            }
        }
        let cards: Vec<_> = panel
            .cards
            .into_iter()
            .filter_map(|raw| {
                let JsonObject(card) =
                    serde_json::from_str::<JsonObject<SavedControl>>(raw.get()).ok()?;
                if card.id.trim().is_empty()
                    || card.label.trim().is_empty()
                    || counts.get(card.id.as_str()) != Some(&1)
                    || !card.widget.valid()
                {
                    return None;
                }
                Some(Control {
                    id: card.id,
                    owner: owner(card.target.0, document, run)?,
                    widget: card.widget,
                })
            })
            .collect();
        (!cards.is_empty()).then(|| {
            Box::new(Self {
                cards,
                revision: 0,
                receipt: None,
            })
        })
    }

    pub(super) fn revise(&mut self) {
        self.revision += 1;
    }

    pub(super) fn restart(&mut self) {
        self.revision = 0;
        self.receipt = None;
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Tick {
    tick: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct SwitchSetting {
    position: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged)]
enum Setting {
    Knob(JsonObject<Tick>),
    Switch(JsonObject<SwitchSetting>),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Write {
    card_id: String,
    generation: u64,
    expected_revision: u64,
    request_id: String,
    setting: Setting,
}

impl Write {
    fn bounded(&self) -> bool {
        (1..=64).contains(&self.request_id.len())
            && self
                .request_id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
            && match &self.setting {
                Setting::Knob(_) => true,
                Setting::Switch(JsonObject(position)) => position.position.len() <= 16,
            }
    }
}

#[derive(Serialize)]
struct Receipt {
    #[serde(flatten)]
    request: Write,
    revision: u64,
    index: usize,
    time: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl Receipt {
    fn response(&self) -> Response {
        let status = if self.error.is_some() {
            StatusCode::UNPROCESSABLE_ENTITY
        } else {
            StatusCode::OK
        };
        (status, Json(self)).into_response()
    }
}

#[derive(Serialize)]
struct Reading<'a> {
    card_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocker: Option<String>,
}

#[derive(Serialize)]
struct Readback<'a> {
    generation: u64,
    revision: u64,
    controls: Vec<Reading<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    receipt: Option<&'a Receipt>,
}

pub(super) async fn read(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let run = server.authorized_run(&id, &headers, Role::Reader)?;
    let controller = super::bearer(&headers) == Some(run.controller.as_str());
    let execution = run.execution.lock().unwrap();
    let controls = execution.panel_controls.as_deref();
    Ok(Json(Readback {
        generation: execution.run.trace_generation(),
        revision: controls.map_or(0, |panel| panel.revision),
        controls: controls
            .into_iter()
            .flat_map(|panel| &panel.cards)
            .map(|card| {
                let reading = card.owner.reading(&execution.run);
                let (value, blocker) = match reading {
                    Ok(setting) => (Some(setting.value), setting.blocker),
                    Err(error) => (None, Some(error)),
                };
                Reading {
                    card_id: &card.id,
                    value,
                    blocker,
                }
            })
            .collect(),
        receipt: controls
            .filter(|_| controller)
            .and_then(|panel| panel.receipt.as_ref()),
    })
    .into_response())
}

pub(super) async fn write(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<Write>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    if !request.bounded() {
        return Err(ApiError::invalid(
            "invalid panel control request identity or setting",
        ));
    }
    let mut execution = hosted.execution.lock().unwrap();
    let Execution {
        run,
        panel_controls,
        journal,
        ..
    } = &mut *execution;
    if request.generation != run.trace_generation() {
        return Err(ApiError::conflict(
            "trace generation changed. Read current panel controls before editing",
        ));
    }
    let panel = panel_controls
        .as_mut()
        .ok_or_else(|| ApiError::invalid("no saved panel controls"))?;
    if let Some(old) = &panel.receipt {
        if old.request == request {
            return Ok(old.response());
        }
        if old.request.request_id == request.request_id {
            return Err(ApiError::conflict(
                "panel request ID conflicts with the last receipt",
            ));
        }
    }
    if request.expected_revision != panel.revision {
        return Err(ApiError::conflict(
            "panel revision changed. Read current panel controls before editing",
        ));
    }
    let card = panel
        .cards
        .iter()
        .find(|card| card.id == request.card_id)
        .ok_or_else(|| ApiError::invalid("that saved panel control is unavailable"))?;
    let result = card
        .widget
        .value(&request.setting)
        .map_err(str::to_owned)
        .and_then(|value| card.owner.apply(run, value));
    if result.is_ok() {
        journal.observe(run, super::journal::Basis::Live);
    }
    let value = card.owner.reading(run).ok().map(|setting| setting.value);
    panel.revise();
    let receipt = Receipt {
        request,
        revision: panel.revision,
        index: run.trace().len() - 1,
        time: run.time(),
        value,
        error: result.err(),
    };
    let response = receipt.response();
    panel.receipt = Some(receipt);
    Ok(response)
}
