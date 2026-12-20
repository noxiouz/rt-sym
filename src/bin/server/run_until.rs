use super::{optional_generation, ApiError, JsonObject, SignalSelector, Solver};
use rt_sym::{
    blocks::BlockError,
    diagram::QualifiedName,
    run::{CompactRun, SignalGuard, SignalRelation},
};
use serde::de::{
    value::MapAccessDeserializer, value::SeqAccessDeserializer, MapAccess, SeqAccess, Visitor,
};
use serde::{Deserialize, Deserializer, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Start {
    pub steps: usize,
    #[serde(default, deserialize_with = "optional_generation")]
    pub generation: Option<u64>,
    #[serde(default, deserialize_with = "present_target")]
    pub until: Option<Target>,
}

impl Start {
    pub fn at_time(steps: usize, generation: u64, time: f64) -> Self {
        Self {
            steps,
            generation: Some(generation),
            until: Some(Target::Time(JsonObject(TimeTarget { time }))),
        }
    }
}

fn present_target<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Target>, D::Error> {
    Target::deserialize(deserializer).map(Some)
}

pub(super) struct StartRequest(pub Start);

impl<'de> Deserialize<'de> for StartRequest {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct StartVisitor;

        impl<'de> Visitor<'de> for StartVisitor {
            type Value = StartRequest;

            fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                formatter.write_str("batch start settings")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                Start::deserialize(MapAccessDeserializer::new(map)).map(StartRequest)
            }

            fn visit_seq<S: SeqAccess<'de>>(self, seq: S) -> Result<Self::Value, S::Error> {
                let request = Start::deserialize(SeqAccessDeserializer::new(seq))?;
                if request.generation.is_some() || request.until.is_some() {
                    return Err(serde::de::Error::custom(
                        "run until requires named JSON settings",
                    ));
                }
                Ok(StartRequest(request))
            }
        }

        deserializer.deserialize_any(StartVisitor)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Target {
    Time(JsonObject<TimeTarget>),
    Condition(JsonObject<SignalTarget>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TimeTarget {
    time: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SignalTarget {
    condition: JsonObject<Condition>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Condition {
    signal: JsonObject<SignalSelector>,
    relation: String,
    threshold: f64,
    #[serde(default)]
    locate: bool,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum StopKind {
    TimeReached,
    ConditionMet,
    StepLimit,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum StopBasis {
    Live,
    Accepted,
}

#[derive(Clone, Copy, Serialize)]
pub(super) struct StopReason {
    pub kind: StopKind,
    pub basis: StopBasis,
}

pub(super) enum Until {
    Time(f64),
    Signal {
        slot: usize,
        relation: SignalRelation,
        threshold: f64,
        guard: Option<SignalGuard>,
    },
}

impl Until {
    pub fn resolve(target: Target, run: &CompactRun<Solver>) -> Result<Self, ApiError> {
        match target {
            Target::Time(JsonObject(target)) => {
                if !target.time.is_finite() || target.time < run.time() {
                    return Err(ApiError::invalid(
                        "target time must be finite and at or after the current model time",
                    ));
                }
                Ok(Self::Time(target.time))
            }
            Target::Condition(JsonObject(target)) => {
                let JsonObject(condition) = target.condition;
                let relation = match condition.relation.as_str() {
                    "ge" => SignalRelation::GreaterOrEqual,
                    "le" => SignalRelation::LessOrEqual,
                    _ => return Err(ApiError::invalid("signal relation must be ge or le")),
                };
                if !condition.threshold.is_finite() {
                    return Err(ApiError::invalid("signal threshold must be finite"));
                }
                let JsonObject(signal) = condition.signal;
                let name = QualifiedName {
                    instance: signal.instance,
                    member: signal.member,
                };
                let slot = run.condition_slot(&name).map_err(ApiError::invalid)?;
                let guard = condition
                    .locate
                    .then(|| run.signal_guard(&name, relation, condition.threshold))
                    .transpose()
                    .map_err(ApiError::invalid)?;
                Ok(Self::Signal {
                    slot,
                    relation,
                    threshold: condition.threshold,
                    guard,
                })
            }
        }
    }

    pub fn matched(&self, run: &CompactRun<Solver>) -> Option<StopKind> {
        match *self {
            Self::Time(time) if run.time() == time => Some(StopKind::TimeReached),
            Self::Signal {
                slot,
                relation,
                threshold,
                ..
            } if relation.matches(run.observation()[slot], threshold) => {
                Some(StopKind::ConditionMet)
            }
            _ => None,
        }
    }

    pub fn step(&self, run: &mut CompactRun<Solver>) -> Result<(), BlockError> {
        match self {
            Self::Time(time) => run.step_to_time(*time),
            Self::Signal {
                guard: Some(guard), ..
            } => run.step_until_signal(guard),
            Self::Signal { guard: None, .. } => run.step(),
        }
        .map(|_| ())
    }
}
