//! Cold parameter writes and compiled project-variable ownership.

use super::freeze::Activity;
use super::{
    at, qualify, CompiledDiagram, NumericSnapshot, ParameterGroup, ParameterRule, QualifiedName,
};
use crate::blocks::{
    validate_ordered_limits, validate_pid_tau, validate_sign, validate_sine_frequency, BlockError,
    Values,
};
use crate::experiment::ExperimentTarget;
use crate::{Definition, Instance, SubsystemBindings};
use serde::Serialize;
use std::borrow::Cow;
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

/// Ultimate adjustable source of a bound parameter.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ParameterOwner {
    ProjectVariable { name: String },
    SubsystemParameter(QualifiedName),
}

impl fmt::Display for ParameterOwner {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ProjectVariable { name } => write!(f, "project variable {name:?}"),
            Self::SubsystemParameter(parameter) => write!(f, "subsystem parameter {parameter}"),
        }
    }
}

/// Confirmed reading of an exposed or bound parameter.
#[derive(Debug, Clone, Serialize)]
pub struct ParameterReading {
    #[serde(flatten)]
    pub parameter: QualifiedName,
    pub value: f64,
    pub exposed: bool,
    pub active: bool,
    pub owner: ParameterOwner,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocker: Option<ProjectVariableBlocker>,
}

/// A confirmed runtime setting and the reason it cannot currently be changed, if any.
pub struct ParameterSetting {
    pub value: f64,
    pub blocker: Option<String>,
}

#[derive(Debug, Default)]
pub(super) struct ParameterRegistry {
    pub project_values: Values,
    subsystem_values: BTreeMap<QualifiedName, f64>,
    members: BTreeMap<QualifiedName, Member>,
    bindings: BTreeMap<ParameterOwner, Arc<[Binding]>>,
}

#[derive(Debug)]
struct Member {
    owner: ParameterOwner,
    exposed: bool,
    active: bool,
}

#[derive(Clone)]
pub(super) struct ResolvedParameter {
    owner: ParameterOwner,
    value: f64,
}

pub(super) type ForwardedParameters = BTreeMap<String, BTreeMap<String, ResolvedParameter>>;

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

impl ParameterRegistry {
    pub fn new(values: &Values) -> Self {
        Self {
            project_values: values.clone(),
            ..Self::default()
        }
    }

    pub(super) fn checkpoint_values(
        &self,
    ) -> (
        impl ExactSizeIterator<Item = &f64>,
        impl ExactSizeIterator<Item = &f64>,
    ) {
        (self.project_values.values(), self.subsystem_values.values())
    }

    pub(super) fn restore_values(
        &mut self,
        projects: &[f64],
        subsystems: &[f64],
    ) -> Result<(), BlockError> {
        if self.project_values.len() != projects.len()
            || self.subsystem_values.len() != subsystems.len()
        {
            return Err(BlockError::new(
                "checkpoint has a different parameter owner layout",
            ));
        }
        for (slot, value) in self.project_values.values_mut().zip(projects) {
            *slot = *value;
        }
        for (slot, value) in self.subsystem_values.values_mut().zip(subsystems) {
            *slot = *value;
        }
        Ok(())
    }

    fn project_source(&self, name: &str) -> ResolvedParameter {
        ResolvedParameter {
            value: self.project_values[name],
            owner: ParameterOwner::ProjectVariable { name: name.into() },
        }
    }

    pub fn forward(
        &mut self,
        path: &[String],
        instance: &Instance,
        definition: &Definition,
        bindings: &SubsystemBindings,
        mut inherited: BTreeMap<String, ResolvedParameter>,
        active: bool,
    ) -> ForwardedParameters {
        let mut children: ForwardedParameters = BTreeMap::new();
        for (member, &default) in &definition.parameters {
            let parameter = qualify(path, member);
            let source = inherited
                .remove(member)
                .or_else(|| {
                    instance
                        .parameter_refs
                        .get(member)
                        .map(|name| self.project_source(name))
                })
                .unwrap_or_else(|| {
                    let value = instance.parameters.get(member).copied().unwrap_or(default);
                    self.subsystem_values.insert(parameter.clone(), value);
                    ResolvedParameter {
                        owner: ParameterOwner::SubsystemParameter(parameter.clone()),
                        value,
                    }
                });
            for target in bindings.parameters.get(member).into_iter().flatten() {
                children
                    .entry(target.instance.clone())
                    .or_default()
                    .insert(target.member.clone(), source.clone());
            }
            self.members.insert(
                parameter,
                Member {
                    owner: source.owner,
                    exposed: true,
                    active,
                },
            );
        }
        children
    }

    pub fn resolve_leaf<'a>(
        &mut self,
        path: &[String],
        instance: &'a Instance,
        inherited: BTreeMap<String, ResolvedParameter>,
        active: bool,
    ) -> Cow<'a, Instance> {
        for (member, variable) in &instance.parameter_refs {
            self.members.insert(
                qualify(path, member),
                Member {
                    owner: ParameterOwner::ProjectVariable {
                        name: variable.clone(),
                    },
                    exposed: false,
                    active,
                },
            );
        }
        if inherited.is_empty() {
            return Cow::Borrowed(instance);
        }
        let mut resolved = instance.clone();
        for (member, source) in inherited {
            self.members.insert(
                qualify(path, &member),
                Member {
                    owner: source.owner,
                    exposed: false,
                    active,
                },
            );
            resolved.parameters.insert(member, source.value);
        }
        Cow::Owned(resolved)
    }

    pub fn bind_slots(&mut self, groups: &BTreeMap<Vec<String>, ParameterGroup>) {
        let mut bindings: BTreeMap<_, Vec<Binding>> = BTreeMap::new();
        for (source, member) in &self.members {
            let target = groups.get(&source.instance).and_then(|group| {
                group.slots.get(&source.member).map(|&index| Slot {
                    index,
                    rule: group.rule,
                })
            });
            bindings
                .entry(member.owner.clone())
                .or_default()
                .push(Binding {
                    source: source.clone(),
                    target,
                });
        }
        self.bindings = bindings
            .into_iter()
            .map(|(owner, mut recipients)| {
                // For a held exposed owner, report a forwarded recipient if one identifies the hold.
                if let ParameterOwner::SubsystemParameter(parameter) = &owner {
                    if recipients.len() > 1 {
                        let self_index = recipients
                            .iter()
                            .position(|binding| binding.source == *parameter)
                            .expect("exposed owner is recorded");
                        let entry = recipients.remove(self_index);
                        recipients.push(entry);
                    }
                }
                (owner, recipients.into())
            })
            .collect();
    }

    fn readings(&self, frozen: &[Vec<String>]) -> Vec<ParameterReading> {
        let blockers: BTreeMap<_, _> = self
            .bindings
            .iter()
            .filter_map(|(owner, bindings)| {
                blocker(bindings, frozen).map(|blocked| (owner, blocked))
            })
            .collect();
        self.members
            .iter()
            .map(|(parameter, member)| ParameterReading {
                parameter: parameter.clone(),
                owner: member.owner.clone(),
                value: match &member.owner {
                    ParameterOwner::ProjectVariable { name } => self.project_values[name],
                    ParameterOwner::SubsystemParameter(parameter) => {
                        self.subsystem_values[parameter]
                    }
                },
                exposed: member.exposed,
                active: member.active,
                blocker: blockers.get(&member.owner).cloned(),
            })
            .collect()
    }

    fn project_blockers(&self, frozen: &[Vec<String>]) -> BTreeMap<String, ProjectVariableBlocker> {
        self.bindings
            .iter()
            .filter_map(|(owner, bindings)| match owner {
                ParameterOwner::ProjectVariable { name } => {
                    blocker(bindings, frozen).map(|blocked| (name.clone(), blocked))
                }
                ParameterOwner::SubsystemParameter(_) => None,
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
    pub(crate) fn direct_parameter_value(&self, parameter: &QualifiedName) -> Option<f64> {
        if self.parameter_registry.members.contains_key(parameter) {
            return None;
        }
        let group = self.parameter_slots.get(&parameter.instance)?;
        let slot = group.slots.get(&parameter.member)?;
        Some(self.parameters[*slot])
    }

    pub(crate) fn project_variable_setting(
        &self,
        name: &str,
        frozen: &[Vec<String>],
    ) -> Option<ParameterSetting> {
        let value = *self.parameter_registry.project_values.get(name)?;
        let owner = ParameterOwner::ProjectVariable { name: name.into() };
        Some(ParameterSetting {
            value,
            blocker: self.setting_blocker(&owner, frozen),
        })
    }

    pub(crate) fn parameter_setting(
        &self,
        parameter: &QualifiedName,
        frozen: &[Vec<String>],
    ) -> Option<ParameterSetting> {
        if let Some(member) = self.parameter_registry.members.get(parameter) {
            let owner = ParameterOwner::SubsystemParameter(parameter.clone());
            if !member.exposed || member.owner != owner {
                return None;
            }
            return Some(ParameterSetting {
                value: self.parameter_registry.subsystem_values[parameter],
                blocker: self
                    .require_enabled(&parameter.instance)
                    .err()
                    .map(|error| error.to_string())
                    .or_else(|| self.setting_blocker(&owner, frozen)),
            });
        }
        let group = self.parameter_slots.get(&parameter.instance)?;
        let value = self.parameters[*group.slots.get(&parameter.member)?];
        let reason = frozen
            .iter()
            .find(|path| parameter.instance.starts_with(path))
            .map(|path| ProjectVariableBlockerReason::Frozen {
                frozen_by: path.clone(),
            })
            .or(match group.rule {
                ParameterRule::Fixed(_) => Some(ProjectVariableBlockerReason::CompileFixed),
                _ => None,
            });
        Some(ParameterSetting {
            value,
            blocker: reason.map(|reason| {
                ProjectVariableBlocker {
                    instance: parameter.instance.clone(),
                    member: parameter.member.clone(),
                    reason,
                }
                .to_string()
            }),
        })
    }

    fn setting_blocker(&self, owner: &ParameterOwner, frozen: &[Vec<String>]) -> Option<String> {
        self.parameter_registry
            .bindings
            .get(owner)
            .and_then(|bindings| blocker(bindings, frozen))
            .map(|blocker| blocker.to_string())
    }

    pub(crate) fn project_variables(&self) -> &Values {
        &self.parameter_registry.project_values
    }

    pub(crate) fn project_variable_blockers(
        &self,
        frozen: &[Vec<String>],
    ) -> BTreeMap<String, ProjectVariableBlocker> {
        self.parameter_registry.project_blockers(frozen)
    }

    pub(crate) fn parameter_readings(&self, frozen: &[Vec<String>]) -> Vec<ParameterReading> {
        self.parameter_registry.readings(frozen)
    }

    pub(crate) fn is_exposed_parameter(&self, target: &QualifiedName) -> bool {
        self.parameter_registry
            .members
            .get(target)
            .is_some_and(|member| member.exposed)
    }

    fn edit_slots(
        &mut self,
        edits: &[SlotEdit<'_>],
        time: f64,
        state: &[f64],
        activity: impl Activity,
        refresh_error: impl FnOnce(BlockError) -> BlockError,
    ) -> Result<NumericSnapshot, BlockError> {
        self.stage_slots(edits, |diagram| {
            diagram
                .refresh(time, state, activity)
                .map_err(refresh_error)
        })
    }

    fn stage_slots<T>(
        &mut self,
        edits: &[SlotEdit<'_>],
        accepted: impl FnOnce(&mut Self) -> Result<T, BlockError>,
    ) -> Result<T, BlockError> {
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
                validate.map_err(|error| {
                    at(
                        format_args!("parameter {}", edit.parameter),
                        error.with_member(Arc::new(edit.parameter.clone()), false),
                    )
                })?;
            }
            accepted(self)
        })();
        if result.is_err() {
            for (slot, value) in previous.into_iter().rev() {
                self.parameters[slot] = value;
            }
        }
        result
    }

    pub(crate) fn experiment_setting(
        &self,
        target: &ExperimentTarget,
        frozen: &[Vec<String>],
    ) -> Result<f64, BlockError> {
        let reading = match target {
            ExperimentTarget::ProjectVariable { name } => {
                let value = self
                    .parameter_registry
                    .project_values
                    .get(name)
                    .ok_or_else(|| BlockError::new(format!("unknown project variable {name:?}")))?;
                let owner = ParameterOwner::ProjectVariable { name: name.clone() };
                if let Some(blocker) = self
                    .parameter_registry
                    .bindings
                    .get(&owner)
                    .and_then(|bindings| blocker(bindings, frozen))
                {
                    let message = format!("{target}: {blocker}");
                    let member = Arc::new(QualifiedName {
                        instance: blocker.instance,
                        member: blocker.member,
                    });
                    return Err(BlockError::new(message).with_member(member, false));
                }
                return Ok(*value);
            }
            ExperimentTarget::Parameter { .. } => {
                let parameter = target.parameter().expect("parameter target");
                self.require_enabled(&parameter.instance)?;
                if let Some(member) = self.parameter_registry.members.get(&parameter) {
                    if !member.exposed
                        || member.owner != ParameterOwner::SubsystemParameter(parameter.clone())
                    {
                        return Err(BlockError::new(format!(
                            "{target} is bound to {}",
                            member.owner
                        )));
                    }
                }
                self.parameter_setting(&parameter, frozen)
                    .ok_or_else(|| BlockError::new(format!("unknown writable {target}")))?
            }
        };
        if let Some(blocker) = reading.blocker {
            return Err(BlockError::new(format!("{target}: {blocker}")));
        }
        Ok(reading.value)
    }

    pub(crate) fn commit_experiment(
        &mut self,
        settings: &[(&ExperimentTarget, f64)],
        time: f64,
        state: &[f64],
        restart: bool,
        activity: impl Activity,
        frozen: &[Vec<String>],
    ) -> Result<(NumericSnapshot, Vec<f64>), BlockError> {
        let mut previous = Vec::with_capacity(settings.len());
        let mut owners = Vec::new();
        let mut targets = Vec::new();
        for &(target, value) in settings {
            previous.push(self.experiment_setting(target, frozen).map_err(|error| {
                let error = match target.parameter() {
                    Some(name) => error.with_member(Arc::new(name), false),
                    None => error,
                };
                at(format_args!("experiment write at {time} s"), error).terminal_trial()
            })?);
            let owner = match target {
                ExperimentTarget::ProjectVariable { name } => {
                    ParameterOwner::ProjectVariable { name: name.clone() }
                }
                ExperimentTarget::Parameter { .. } => {
                    let parameter = target.parameter().expect("parameter target");
                    if !self.parameter_registry.members.contains_key(&parameter) {
                        let group = &self.parameter_slots[&parameter.instance];
                        let slot = Slot {
                            index: group.slots[&parameter.member],
                            rule: group.rule,
                        };
                        targets.push((parameter, slot, value));
                        continue;
                    }
                    ParameterOwner::SubsystemParameter(parameter)
                }
            };
            if let Some(bindings) = self.parameter_registry.bindings.get(&owner) {
                targets.extend(bindings.iter().filter_map(|binding| {
                    binding
                        .target
                        .map(|slot| (binding.source.clone(), slot, value))
                }));
            }
            owners.push((owner, value));
        }
        let edits: Vec<_> = targets
            .iter()
            .map(|(parameter, target, value)| SlotEdit {
                parameter,
                target: *target,
                value: *value,
            })
            .collect();
        let snapshot = self
            .stage_slots(&edits, |diagram| {
                diagram.commit_with_activity(time, state, restart, activity)
            })
            .map_err(|error| {
                let owners = settings
                    .iter()
                    .map(|(target, _)| target.to_string())
                    .collect::<Vec<_>>()
                    .join(", ");
                at(
                    format_args!("experiment write at {time} s for {owners}"),
                    error,
                )
                .terminal_trial()
            })?;
        for (owner, value) in owners {
            let reading = match &owner {
                ParameterOwner::ProjectVariable { name } => {
                    self.parameter_registry.project_values.get_mut(name)
                }
                ParameterOwner::SubsystemParameter(parameter) => {
                    self.parameter_registry.subsystem_values.get_mut(parameter)
                }
            };
            *reading.expect("experiment owner was preflighted") = value;
        }
        Ok((snapshot, previous))
    }

    pub(crate) fn edit_parameter(
        &mut self,
        parameter: &QualifiedName,
        value: f64,
        time: f64,
        state: &[f64],
        frozen: &[Vec<String>],
        activity: impl Activity,
    ) -> Result<NumericSnapshot, BlockError> {
        if let Some(member) = self.parameter_registry.members.get(parameter) {
            let owner = ParameterOwner::SubsystemParameter(parameter.clone());
            if !member.exposed || member.owner != owner {
                return Err(BlockError::new(format!(
                    "parameter {parameter} is bound to {}",
                    member.owner
                )));
            }
            self.require_enabled(&parameter.instance)?;
            return self.edit_owned(owner, value, time, state, frozen, activity);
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
        if !self.parameter_registry.project_values.contains_key(name) {
            return Err(BlockError::new(format!(
                "unknown project variable {name:?}"
            )));
        }
        self.edit_owned(
            ParameterOwner::ProjectVariable { name: name.into() },
            value,
            time,
            state,
            frozen,
            activity,
        )
    }

    fn edit_owned(
        &mut self,
        owner: ParameterOwner,
        value: f64,
        time: f64,
        state: &[f64],
        frozen: &[Vec<String>],
        activity: impl Activity,
    ) -> Result<NumericSnapshot, BlockError> {
        if !value.is_finite() {
            return Err(BlockError::new(format!("{owner} requires a finite value")));
        }
        let bindings = self.parameter_registry.bindings.get(&owner).cloned();
        let bindings = bindings.as_deref().unwrap_or_default();
        if let Some(blocker) = blocker(bindings, frozen) {
            return Err(BlockError::new(format!("{owner}: {blocker}")));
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
            .map_err(|error| at(format_args!("{owner}"), error))?;
        let reading = match &owner {
            ParameterOwner::ProjectVariable { name } => {
                self.parameter_registry.project_values.get_mut(name)
            }
            ParameterOwner::SubsystemParameter(parameter) => {
                self.parameter_registry.subsystem_values.get_mut(parameter)
            }
        };
        *reading.expect("parameter owner was preflighted") = value;
        Ok(snapshot)
    }
}
