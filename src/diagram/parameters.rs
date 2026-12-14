//! Cold parameter writes and compiled project-variable ownership.

use super::freeze::Activity;
use super::{
    at, qualify, CompiledDiagram, Leaf, NumericSnapshot, ParameterGroup, ParameterRule,
    QualifiedName,
};
use crate::blocks::{
    validate_ordered_limits, validate_pid_tau, validate_sign, validate_sine_frequency, BlockError,
    Values,
};
use crate::delay::SamplePhase;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProjectVariableBlocker {
    pub instance: Vec<String>,
    pub member: String,
    #[serde(flatten)]
    pub reason: ProjectVariableBlockerReason,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProjectVariableBlockerReason {
    Frozen { frozen_by: Vec<String> },
    CompileFixed,
}

impl fmt::Display for ProjectVariableBlocker {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}.{:?}", self.instance, self.member)?;
        match &self.reason {
            ProjectVariableBlockerReason::Frozen { frozen_by } => {
                write!(f, " is held by frozen placement {frozen_by:?}")
            }
            ProjectVariableBlockerReason::CompileFixed => {
                f.write_str(" is a compile-fixed parameter. Edit the draft and create a new run")
            }
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct ProjectVariables {
    pub values: Values,
    owners: BTreeMap<QualifiedName, String>,
    bindings: BTreeMap<String, Arc<[Binding]>>,
}

#[derive(Debug)]
struct Binding {
    source: QualifiedName,
    target: Option<Slot>,
}

#[derive(Debug, Clone, Copy)]
struct Slot {
    index: usize,
    rule: ParameterRule,
}

struct SlotEdit<'a> {
    parameter: &'a QualifiedName,
    target: Slot,
    value: f64,
}

impl ProjectVariables {
    pub fn compile(
        values: &Values,
        leaves: &[Leaf],
        groups: &BTreeMap<Vec<String>, ParameterGroup>,
    ) -> Self {
        if values.is_empty() {
            return Self::default();
        }
        let mut owners = BTreeMap::new();
        let mut bindings: BTreeMap<String, Vec<Binding>> = BTreeMap::new();
        for leaf in leaves.iter().filter(|leaf| !leaf.parameter_refs.is_empty()) {
            let group = &groups[&leaf.path];
            for (member, variable) in &leaf.parameter_refs {
                let source = qualify(&leaf.path, member);
                owners.insert(source.clone(), variable.clone());
                let target = group.slots.get(member).map(|&index| Slot {
                    index,
                    rule: group.rule,
                });
                bindings
                    .entry(variable.clone())
                    .or_default()
                    .push(Binding { source, target });
            }
        }
        Self {
            values: values.clone(),
            owners,
            bindings: bindings
                .into_iter()
                .map(|(name, entries)| (name, entries.into()))
                .collect(),
        }
    }

    pub fn blockers(&self, frozen: &[Vec<String>]) -> BTreeMap<String, ProjectVariableBlocker> {
        self.bindings
            .iter()
            .filter_map(|(name, bindings)| {
                blocker(bindings, frozen).map(|blocker| (name.clone(), blocker))
            })
            .collect()
    }
}

fn blocker(bindings: &[Binding], frozen: &[Vec<String>]) -> Option<ProjectVariableBlocker> {
    let make = |source: &QualifiedName, reason| ProjectVariableBlocker {
        instance: source.instance.clone(),
        member: source.member.clone(),
        reason,
    };
    // Freeze applies to the occurrence path even when a dormant recipient has no slot.
    for binding in bindings {
        if let Some(path) = frozen
            .iter()
            .find(|path| binding.source.instance.starts_with(path))
        {
            return Some(make(
                &binding.source,
                ProjectVariableBlockerReason::Frozen {
                    frozen_by: path.clone(),
                },
            ));
        }
    }
    bindings
        .iter()
        .find(|binding| {
            matches!(
                binding.target,
                Some(Slot {
                    rule: ParameterRule::Fixed(_),
                    ..
                })
            )
        })
        .map(|binding| make(&binding.source, ProjectVariableBlockerReason::CompileFixed))
}

impl CompiledDiagram {
    pub(crate) fn project_variables(&self) -> &Values {
        &self.project_variables.values
    }

    pub(crate) fn project_variable_blockers(
        &self,
        frozen: &[Vec<String>],
    ) -> BTreeMap<String, ProjectVariableBlocker> {
        self.project_variables.blockers(frozen)
    }

    fn edit_slots(
        &mut self,
        edits: &[SlotEdit<'_>],
        time: f64,
        state: &[f64],
        activity: impl Activity,
        refresh_error: impl FnOnce(BlockError) -> BlockError,
    ) -> Result<NumericSnapshot, BlockError> {
        // Stage every slot before checking coupled constraints such as the two limits.
        let previous: Vec<_> = edits
            .iter()
            .map(|edit| {
                let slot = edit.target.index;
                (
                    slot,
                    std::mem::replace(&mut self.parameters[slot], edit.value),
                )
            })
            .collect();
        let result = (|| {
            for edit in edits {
                let member = &edit.parameter.member;
                let validate = match edit.target.rule {
                    ParameterRule::Finite => Ok(()),
                    ParameterRule::Signs => validate_sign(member, edit.value),
                    ParameterRule::Pid if member == "tau" => validate_pid_tau(edit.value),
                    ParameterRule::Sine if member == "frequency" => validate_sine_frequency(edit.value),
                    ParameterRule::OrderedLimits { operation, lower, upper } =>
                        validate_ordered_limits(operation, self.parameters[lower], self.parameters[upper]),
                    ParameterRule::Fixed(operation) => Err(BlockError::new(format!(
                        "{operation} parameters are fixed for this run. Return to the draft and create a new run."
                    ))),
                    _ => Ok(()),
                };
                validate
                    .map_err(|error| at(format_args!("parameter {}", edit.parameter), error))?;
            }
            // This is a preview of the accepted boundary. Do not commit its staged history.
            self.evaluate_with_activity(time, state, false, SamplePhase::Endpoint, activity)
                .map(|(snapshot, _)| snapshot)
                .map_err(refresh_error)
        })();
        if result.is_err() {
            for (slot, value) in previous.into_iter().rev() {
                self.parameters[slot] = value;
            }
        }
        result
    }

    pub(crate) fn edit_parameter(
        &mut self,
        parameter: &QualifiedName,
        value: f64,
        time: f64,
        state: &[f64],
        activity: impl Activity,
    ) -> Result<NumericSnapshot, BlockError> {
        if let Some(owner) = self.project_variables.owners.get(parameter) {
            return Err(BlockError::new(format!(
                "parameter {parameter} is bound to project variable {owner:?}"
            )));
        }
        self.require_enabled(&parameter.instance)?;
        let group = self
            .parameter_slots
            .get(&parameter.instance)
            .ok_or_else(|| {
                BlockError::new(format!("unknown executable leaf {:?}", parameter.instance))
            })?;
        if activity.held(group.leaf) {
            return Err(BlockError::new(format!(
                "parameter {parameter}: unfreeze the block before editing its parameters"
            )));
        }
        if !value.is_finite() {
            return Err(BlockError::new(format!(
                "parameter {parameter}: non-finite parameter {:?}",
                parameter.member
            )));
        }
        let index = group.slots.get(&parameter.member).copied().ok_or_else(|| {
            BlockError::new(format!(
                "parameter {parameter}: undeclared parameter {:?}",
                parameter.member
            ))
        })?;
        let target = Slot {
            index,
            rule: group.rule,
        };
        self.edit_slots(
            &[SlotEdit {
                parameter,
                target,
                value,
            }],
            time,
            state,
            activity,
            |error| at(format_args!("parameter {parameter}"), error),
        )
    }

    pub(crate) fn edit_project_variable(
        &mut self,
        name: &str,
        value: f64,
        time: f64,
        state: &[f64],
        frozen: &[Vec<String>],
        activity: impl Activity,
    ) -> Result<NumericSnapshot, BlockError> {
        if !self.project_variables.values.contains_key(name) {
            return Err(BlockError::new(format!(
                "unknown project variable {name:?}"
            )));
        }
        if !value.is_finite() {
            return Err(BlockError::new(format!(
                "project variable {name:?} requires a finite value"
            )));
        }
        let bindings = self.project_variables.bindings.get(name).cloned();
        let bindings = bindings.as_deref().unwrap_or_default();
        if let Some(blocker) = blocker(bindings, frozen) {
            return Err(BlockError::new(format!(
                "project variable {name:?}: {blocker}"
            )));
        }
        let edits: Vec<_> = bindings
            .iter()
            .filter_map(|binding| {
                binding.target.map(|target| SlotEdit {
                    parameter: &binding.source,
                    target,
                    value,
                })
            })
            .collect();
        let snapshot = self
            .edit_slots(&edits, time, state, activity, std::convert::identity)
            .map_err(|error| at(format_args!("project variable {name:?}"), error))?;
        *self
            .project_variables
            .values
            .get_mut(name)
            .expect("variable was preflighted") = value;
        Ok(snapshot)
    }
}
