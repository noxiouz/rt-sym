//! A checked schedule of exact parameter-owner writes for an event-aware run.

use crate::blocks::BlockError;
use crate::diagram::{CompiledDiagram, QualifiedName};
use serde::de::{value::MapAccessDeserializer, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::marker::PhantomData;

const MAX_PLAN_BYTES: usize = 256 * 1024;
const MAX_WRITES: usize = 1024;
const MAX_LABEL_BYTES: usize = 160;

/// The exact owner addressed by a schedule, using the same target shape as panel controls.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ExperimentTarget {
    ProjectVariable { name: String },
    Parameter { path: Vec<String>, member: String },
}

impl fmt::Display for ExperimentTarget {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ProjectVariable { name } => write!(f, "project variable {name:?}"),
            Self::Parameter { path, member } => write!(f, "parameter {path:?}.{member:?}"),
        }
    }
}

impl ExperimentTarget {
    pub(crate) fn parameter(&self) -> Option<QualifiedName> {
        match self {
            Self::Parameter { path, member } => Some(QualifiedName {
                instance: path.clone(),
                member: member.clone(),
            }),
            Self::ProjectVariable { .. } => None,
        }
    }
}

/// One setting at an absolute model time.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ExperimentWrite {
    pub time: f64,
    #[serde(deserialize_with = "named_target")]
    pub target: ExperimentTarget,
    pub value: f64,
    #[serde(default, deserialize_with = "label")]
    pub label: Option<String>,
}

fn named_target<'de, D: Deserializer<'de>>(deserializer: D) -> Result<ExperimentTarget, D::Error> {
    Named::<ExperimentTarget>::deserialize(deserializer).map(|Named(target)| target)
}

fn label<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

struct Named<T>(T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Named<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct NamedVisitor<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for NamedVisitor<T> {
            type Value = Named<T>;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a named experiment JSON object")
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Named)
            }
        }
        deserializer.deserialize_map(NamedVisitor(PhantomData))
    }
}

/// A validated, stable time-ordered experiment schedule independent of a model file.
pub struct ExperimentPlan(Vec<ExperimentWrite>);

impl ExperimentPlan {
    /// Read and validate a version-1 experiment JSON document.
    pub fn from_json(json: &str) -> Result<Self, BlockError> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Plan {
            kind: String,
            version: u32,
            writes: Vec<Named<ExperimentWrite>>,
        }

        if json.len() > MAX_PLAN_BYTES {
            return Err(BlockError::new("experiment plan exceeds 256 KiB"));
        }
        let Named(plan) = serde_json::from_str::<Named<Plan>>(json)
            .map_err(|error| BlockError::new(format!("invalid experiment plan: {error}")))?;
        if plan.kind != "rt-sym-experiment" || plan.version != 1 {
            return Err(BlockError::new(
                "expected a version-1 rt-sym-experiment plan",
            ));
        }
        if plan.writes.len() > MAX_WRITES {
            return Err(BlockError::new("experiment plan exceeds 1024 writes"));
        }
        let mut writes = Vec::with_capacity(plan.writes.len());
        for Named(mut write) in plan.writes {
            if !write.time.is_finite() || write.time < 0.0 || !write.value.is_finite() {
                return Err(BlockError::new(
                    "experiment writes require finite nonnegative times and finite values",
                ));
            }
            if write
                .label
                .as_ref()
                .is_some_and(|label| label.len() > MAX_LABEL_BYTES)
            {
                return Err(BlockError::new(
                    "experiment write label exceeds 160 UTF-8 bytes",
                ));
            }
            if matches!(&write.target, ExperimentTarget::Parameter { path, .. } if path.is_empty())
            {
                return Err(BlockError::new(
                    "experiment parameter target needs a nonempty instance path",
                ));
            }
            if write.time == 0.0 {
                write.time = 0.0;
            }
            if write.value == 0.0 {
                write.value = 0.0;
            }
            writes.push(write);
        }
        writes.sort_by(|first, second| first.time.total_cmp(&second.time));
        let mut seen = BTreeSet::new();
        for write in &writes {
            if !seen.insert((write.time.to_bits(), &write.target)) {
                return Err(BlockError::new(format!(
                    "duplicate experiment write at {} s for {}",
                    write.time, write.target
                )));
            }
        }
        Ok(Self(writes))
    }
}

#[derive(Clone, Serialize)]
pub struct AppliedExperimentWrite {
    pub target: ExperimentTarget,
    pub previous: f64,
    pub value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct ExperimentStamp {
    pub generation: u64,
    pub group_index: usize,
    pub index: usize,
    pub time: f64,
    pub writes: Vec<AppliedExperimentWrite>,
}

#[derive(Clone, Serialize)]
pub struct ExperimentProgress {
    pub total_writes: usize,
    pub applied_writes: usize,
    pub applied_groups: usize,
    pub next_time: Option<f64>,
    pub latest: Option<ExperimentStamp>,
}

pub(crate) struct RuntimeExperiment {
    plan: ExperimentPlan,
    baseline: BTreeMap<ExperimentTarget, f64>,
    applied: usize,
    applied_groups: usize,
    latest: Option<ExperimentStamp>,
}

impl RuntimeExperiment {
    pub fn new(plan: ExperimentPlan, diagram: &CompiledDiagram) -> Result<Self, BlockError> {
        let mut baseline = BTreeMap::new();
        for write in &plan.0 {
            if let std::collections::btree_map::Entry::Vacant(entry) =
                baseline.entry(write.target.clone())
            {
                let value = diagram
                    .experiment_setting(&write.target, &[])
                    .map_err(|error| {
                        error.in_context(format_args!(
                            "experiment write at {} s for {}",
                            write.time, write.target
                        ))
                    })?;
                entry.insert(value);
            }
        }
        Ok(Self {
            plan,
            baseline,
            applied: 0,
            applied_groups: 0,
            latest: None,
        })
    }

    fn group_at(&self, index: usize) -> &[ExperimentWrite] {
        let remaining = &self.plan.0[index..];
        let Some(first) = remaining.first() else {
            return remaining;
        };
        &remaining[..remaining.partition_point(|write| write.time == first.time)]
    }

    pub fn next(&self) -> &[ExperimentWrite] {
        self.group_at(self.applied)
    }

    pub fn initial_settings(&self) -> Vec<(&ExperimentTarget, f64)> {
        let mut settings: BTreeMap<_, _> = self
            .baseline
            .iter()
            .map(|(target, value)| (target, *value))
            .collect();
        for write in self.group_at(0).iter().filter(|write| write.time == 0.0) {
            settings.insert(&write.target, write.value);
        }
        settings.into_iter().collect()
    }

    pub fn restarted(&mut self, generation: u64) {
        self.applied = 0;
        self.applied_groups = 0;
        self.latest = None;
        let previous: Vec<_> = self
            .next()
            .iter()
            .filter(|write| write.time == 0.0)
            .map(|write| self.baseline[&write.target])
            .collect();
        if !previous.is_empty() {
            self.accept(generation, 0, 0.0, previous);
        }
    }

    pub fn accept(&mut self, generation: u64, index: usize, time: f64, previous: Vec<f64>) {
        let writes = self
            .next()
            .iter()
            .zip(previous)
            .map(|(write, previous)| AppliedExperimentWrite {
                target: write.target.clone(),
                previous,
                value: write.value,
                label: write.label.clone(),
            })
            .collect::<Vec<_>>();
        self.applied += writes.len();
        self.latest = Some(ExperimentStamp {
            generation,
            group_index: self.applied_groups,
            index,
            time,
            writes,
        });
        self.applied_groups += 1;
    }

    pub fn progress(&self) -> ExperimentProgress {
        ExperimentProgress {
            total_writes: self.plan.0.len(),
            applied_writes: self.applied,
            applied_groups: self.applied_groups,
            next_time: self.plan.0.get(self.applied).map(|write| write.time),
            latest: self.latest.clone(),
        }
    }

    pub fn applied(&self) -> usize {
        self.applied
    }
}
