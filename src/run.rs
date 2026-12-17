//! Synchronous run controls and accepted signal traces.

use crate::blocks::BlockError;
pub use crate::diagram::events::{SignalGuard, SignalRelation};
use crate::diagram::freeze::{AllActive, FreezeOverlay};
use crate::diagram::{CompiledDiagram, NumericSnapshot, QualifiedName, SlotNames, Snapshot};
pub use crate::discrete::Mode as ControlMode;
use crate::experiment::{
    ExperimentAlarm, ExperimentPlan, ExperimentProgress, ExperimentStamp, RuntimeExperiment,
};
use crate::solver::{
    advance_clocked, advance_events, advance_numeric, step_endpoint, AdaptiveOptions,
    AdaptiveState, AdaptiveStatus, StepLimit, StepRequest, Stepper,
};
use std::sync::Arc;

mod checkpoint;
pub use checkpoint::CompactCheckpoint;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunMode {
    Running,
    Paused,
}

/// One immutable snapshot recorded at an accepted time.
#[derive(Debug)]
pub struct TraceSample<T: ?Sized = Snapshot> {
    pub time: f64,
    pub snapshot: Arc<T>,
}

impl<T: ?Sized> Clone for TraceSample<T> {
    fn clone(&self) -> Self {
        Self {
            time: self.time,
            snapshot: Arc::clone(&self.snapshot),
        }
    }
}

/// One experiment advanced synchronously by its caller.
pub struct Run<S, T: ?Sized = Snapshot> {
    diagram: CompiledDiagram,
    stepper: S,
    step_size: f64,
    mode: RunMode,
    time: f64,
    state: Vec<f64>,
    live: Arc<T>,
    generation: u64,
    trace: Vec<TraceSample<T>>,
    record: fn(&CompiledDiagram, NumericSnapshot) -> Arc<T>,
    read_signal: fn(&T, &QualifiedName, usize) -> f64,
    freeze: Option<Box<FreezeOverlay>>,
    adaptive: Option<Box<AdaptiveState>>,
    experiment: Option<Box<RuntimeExperiment>>,
}

/// A run that records only physical output slots, with shared names for observation.
pub type CompactRun<S> = Run<S, Vec<f64>>;

impl<S: Stepper> Run<S> {
    /// Start in running mode and accept the configured initial state at time zero.
    pub fn new(diagram: CompiledDiagram, stepper: S, step_size: f64) -> Result<Self, BlockError> {
        Self::initialize(
            diagram,
            stepper,
            step_size,
            None,
            None,
            |diagram, snapshot| Arc::new(diagram.named_snapshot(snapshot)),
            |snapshot, name, _| snapshot.signals[name],
        )
    }
}

impl<S: Stepper> CompactRun<S> {
    /// Start in running mode with time-zero outputs stored by numeric slot.
    pub fn new_compact(
        diagram: CompiledDiagram,
        stepper: S,
        step_size: f64,
    ) -> Result<Self, BlockError> {
        Self::initialize(
            diagram,
            stepper,
            step_size,
            None,
            None,
            |_, snapshot| Arc::new(snapshot.signals),
            |signals, _, slot| signals[slot],
        )
    }

    /// Start an adaptive Dormand–Prince run. The supplied stepper is retained for run metadata;
    /// the adaptive method owns proposal, error control, and acceptance.
    pub fn new_adaptive_compact(
        diagram: CompiledDiagram,
        stepper: S,
        initial_step: f64,
        options: AdaptiveOptions,
    ) -> Result<Self, BlockError> {
        let adaptive = Box::new(AdaptiveState::new(initial_step, options, &diagram)?);
        Self::initialize(
            diagram,
            stepper,
            initial_step,
            Some(adaptive),
            None,
            |_, snapshot| Arc::new(snapshot.signals),
            |signals, _, slot| signals[slot],
        )
    }

    /// Start a compact run that locates supported events between accepted steps.
    pub fn new_event_compact(
        mut diagram: CompiledDiagram,
        stepper: S,
        step_size: f64,
        adaptive: Option<AdaptiveOptions>,
    ) -> Result<Self, BlockError> {
        diagram.enable_events();
        if let Some(options) = adaptive {
            Self::new_adaptive_compact(diagram, stepper, step_size, options)
        } else {
            Self::new_compact(diagram, stepper, step_size)
        }
    }

    /// Start an event-aware run with a verified immutable schedule and optional adaptive integration.
    pub fn new_experiment_compact(
        mut diagram: CompiledDiagram,
        stepper: S,
        step_size: f64,
        options: Option<AdaptiveOptions>,
        plan: ExperimentPlan,
    ) -> Result<Self, BlockError> {
        diagram.enable_events();
        let adaptive = options
            .map(|options| AdaptiveState::new(step_size, options, &diagram).map(Box::new))
            .transpose()?;
        let experiment = Box::new(RuntimeExperiment::new(plan, &diagram)?);
        Self::initialize(
            diagram,
            stepper,
            step_size,
            adaptive,
            Some(experiment),
            |_, snapshot| Arc::new(snapshot.signals),
            |signals, _, slot| signals[slot],
        )
    }

    /// Read the immutable alarm declarations attached to this run.
    pub fn experiment_alarms(&self) -> &[ExperimentAlarm] {
        self.experiment
            .as_deref()
            .map_or(&[], RuntimeExperiment::alarms)
    }

    /// Read the most recently committed group without cloning its setting records.
    pub fn experiment_stamp(&self) -> Option<&ExperimentStamp> {
        self.experiment
            .as_deref()
            .and_then(RuntimeExperiment::latest)
    }

    /// Read active discrete placements with operation, configured initial mode and committed mode.
    pub fn committed_controls(
        &self,
    ) -> impl Iterator<Item = (&QualifiedName, &'static str, ControlMode, ControlMode)> {
        self.diagram.committed_controls()
    }

    /// Resolve an exact scalar output slot, including aliases and individual lanes.
    pub fn condition_slot(&self, signal: &QualifiedName) -> Result<usize, BlockError> {
        self.diagram.condition_slot(signal)
    }

    /// Prepare a localized scalar condition for this event-aware run.
    pub fn signal_guard(
        &self,
        signal: &QualifiedName,
        relation: SignalRelation,
        threshold: f64,
    ) -> Result<SignalGuard, BlockError> {
        self.diagram.signal_guard(signal, relation, threshold)
    }

    /// Advance one step without passing the given absolute model time.
    pub fn step_to_time(&mut self, time: f64) -> Result<&TraceSample<Vec<f64>>, BlockError> {
        if !time.is_finite() || time <= self.time {
            return Err(BlockError::new(
                "step time limit must be finite and later than the current time",
            ));
        }
        self.step_with_limit(StepLimit::Time(time))
    }

    /// Advance one step, locating an eligible crossing of this prepared scalar condition.
    pub fn step_until_signal(
        &mut self,
        guard: &SignalGuard,
    ) -> Result<&TraceSample<Vec<f64>>, BlockError> {
        if !guard.belongs_to(self.names()) {
            return Err(BlockError::new("signal condition belongs to another run"));
        }
        self.step_with_limit(StepLimit::Signal(guard))
    }

    /// Shared names for the numeric state and output slots of this run.
    pub fn names(&self) -> &Arc<SlotNames> {
        self.diagram.names()
    }

    /// Read one direct leaf or subsystem setting with its current write blocker.
    pub fn parameter_setting(
        &self,
        parameter: &QualifiedName,
    ) -> Option<crate::diagram::ParameterSetting> {
        self.diagram
            .parameter_setting(parameter, self.frozen_paths())
    }

    /// Read a direct leaf setting, excluding exposed and forwarded parameters.
    pub fn direct_parameter_value(&self, parameter: &QualifiedName) -> Option<f64> {
        self.diagram.direct_parameter_value(parameter)
    }

    /// Read one project variable and its current write blocker.
    pub fn project_variable_setting(&self, name: &str) -> Option<crate::diagram::ParameterSetting> {
        self.diagram
            .project_variable_setting(name, self.frozen_paths())
    }

    /// Refresh a setting at the current accepted boundary without changing the run mode.
    pub fn edit_parameter_at_boundary(
        &mut self,
        parameter: &QualifiedName,
        value: f64,
    ) -> Result<(), BlockError> {
        self.apply_parameter(parameter, value)
    }

    /// Refresh a shared variable at the current accepted boundary without changing the run mode.
    pub fn edit_project_variable_at_boundary(
        &mut self,
        name: &str,
        value: f64,
    ) -> Result<(), BlockError> {
        self.apply_project_variable(name, value)
    }
}

impl<S: Stepper, T: ?Sized> Run<S, T> {
    fn initialize(
        mut diagram: CompiledDiagram,
        stepper: S,
        step_size: f64,
        adaptive: Option<Box<AdaptiveState>>,
        mut experiment: Option<Box<RuntimeExperiment>>,
        record: fn(&CompiledDiagram, NumericSnapshot) -> Arc<T>,
        read_signal: fn(&T, &QualifiedName, usize) -> f64,
    ) -> Result<Self, BlockError> {
        step_endpoint(0.0, step_size)?;
        if adaptive.is_none() {
            diagram.check_delay_step(step_size)?;
        }
        let state = diagram.initial_state().to_vec();
        let initial = if let Some(experiment) = experiment.as_deref_mut() {
            let (snapshot, _) = diagram.commit_experiment(
                &experiment.initial_settings(),
                0.0,
                &state,
                true,
                AllActive,
                &[],
            )?;
            experiment.restarted(0);
            snapshot
        } else {
            diagram.commit(0.0, &state, true)?
        };
        let live = record(&diagram, initial);
        let trace = vec![TraceSample {
            time: 0.0,
            snapshot: Arc::clone(&live),
        }];
        Ok(Self {
            diagram,
            stepper,
            step_size,
            mode: RunMode::Running,
            time: 0.0,
            state,
            live,
            generation: 0,
            trace,
            record,
            read_signal,
            freeze: None,
            adaptive,
            experiment,
        })
    }

    pub fn mode(&self) -> RunMode {
        self.mode
    }

    pub fn time(&self) -> f64 {
        self.time
    }

    pub fn state(&self) -> &[f64] {
        &self.state
    }

    /// The stored stepper. It drives fixed steps or serves as metadata in an adaptive run.
    /// See [Self::adaptive_status] to identify adaptive integration.
    pub fn stepper(&self) -> &S {
        &self.stepper
    }

    /// Adaptive settings and counters, when this run uses error-controlled steps.
    pub fn adaptive_status(&self) -> Option<AdaptiveStatus> {
        self.adaptive.as_deref().map(AdaptiveState::status)
    }

    /// Whether this run locates supported events between accepted steps.
    pub fn events(&self) -> bool {
        self.diagram.event_mode()
    }

    /// Confirmed progress and newest applied group for this experiment run.
    pub fn experiment_progress(&self) -> Option<ExperimentProgress> {
        self.experiment.as_deref().map(RuntimeExperiment::progress)
    }

    /// Number of writes applied in this generation, without copying experiment observations.
    pub fn experiment_applied(&self) -> usize {
        self.experiment
            .as_deref()
            .map_or(0, RuntimeExperiment::applied)
    }

    pub fn state_slot(&self, name: &QualifiedName) -> Option<usize> {
        self.diagram.state_slot(name)
    }

    /// The current continuous states paired with their qualified names.
    pub fn named_state(&self) -> impl Iterator<Item = (&QualifiedName, f64)> {
        self.diagram
            .names()
            .states
            .iter()
            .map(|(name, &slot)| (name.as_ref(), self.state[slot]))
    }

    pub fn observation(&self) -> &T {
        &self.live
    }

    pub fn trace_generation(&self) -> u64 {
        self.generation
    }

    pub fn trace(&self) -> &[TraceSample<T>] {
        &self.trace
    }

    /// Pause at the current accepted boundary and acknowledge its time.
    pub fn pause(&mut self) -> f64 {
        self.mode = RunMode::Paused;
        self.time
    }

    /// Allow subsequent calls to advance the run.
    pub fn resume(&mut self) {
        self.mode = RunMode::Running;
    }

    /// Exact paths with their own freeze, excluding inherited holds.
    pub fn frozen_paths(&self) -> &[Vec<String>] {
        self.freeze.as_ref().map_or(&[], |overlay| overlay.paths())
    }

    /// Explicitly disabled placements in this run's saved configuration.
    pub fn disabled_paths(&self) -> &[crate::diagram::DisabledPlacement] {
        self.diagram.disabled_paths()
    }

    /// The committed values for this run, including variables without recipients.
    pub fn project_variables(&self) -> &crate::blocks::Values {
        self.diagram.project_variables()
    }

    /// A qualified held or compile-fixed recipient for each blocked variable.
    pub fn project_variable_blockers(
        &self,
    ) -> std::collections::BTreeMap<String, crate::diagram::ProjectVariableBlocker> {
        self.diagram.project_variable_blockers(self.frozen_paths())
    }

    /// Confirmed exposed and bound parameter values and their ultimate owners.
    pub fn parameter_readings(&self) -> Vec<crate::diagram::ParameterReading> {
        self.diagram.parameter_readings(self.frozen_paths())
    }

    /// Whether the named parameter is declared by a placed subsystem.
    pub fn is_exposed_parameter(&self, target: &QualifiedName) -> bool {
        self.diagram.is_exposed_parameter(target)
    }

    /// Hold or release one executable subtree at the current accepted boundary.
    /// This updates the live observation without recording a sample.
    pub fn set_frozen(&mut self, path: &[String], frozen: bool) -> Result<(), BlockError> {
        let leaves = self.diagram.freeze_target(path)?;
        let mut directly_frozen = false;
        for target in self.frozen_paths() {
            if target == path {
                directly_frozen = true;
            } else if target.starts_with(path) || path.starts_with(target) {
                return Err(BlockError::new(format!(
                    "block {path:?} overlaps frozen instance {target:?}. Unfreeze that instance first"
                )));
            }
        }
        if directly_frozen == frozen {
            return Ok(());
        }
        if self.adaptive.is_none() && !self.stepper.supports_block_clocks() {
            return Err(BlockError::new(
                "this stepper does not support frozen blocks",
            ));
        }
        let mut candidate = self
            .freeze
            .as_deref()
            .cloned()
            .unwrap_or_else(|| self.diagram.new_freeze_overlay());
        candidate.set(path, &leaves, frozen, self.time);
        if frozen {
            self.diagram
                .capture_held_outputs(&mut candidate, |name, slot| {
                    (self.read_signal)(&self.live, name, slot)
                });
        }
        let snapshot = self
            .diagram
            .refresh_freeze(self.time, &self.state, &candidate)?;
        self.live = (self.record)(&self.diagram, snapshot);
        self.freeze = candidate.has_effect().then(|| Box::new(candidate));
        Ok(())
    }

    /// Advance one accepted step and append its snapshot to the trace.
    pub fn step(&mut self) -> Result<&TraceSample<T>, BlockError> {
        self.step_with_limit(StepLimit::None)
    }

    fn step_with_limit(&mut self, limit: StepLimit<'_>) -> Result<&TraceSample<T>, BlockError> {
        if self.mode == RunMode::Paused {
            return Err(BlockError::new("cannot advance a paused run"));
        }
        let (time, state, snapshot) = if self.events() || !matches!(limit, StepLimit::None) {
            self.trace.try_reserve(1).map_err(|error| {
                BlockError::new(format!("could not reserve an accepted trace row: {error}"))
            })?;
            let accepted = advance_events(
                &mut self.diagram,
                &self.stepper,
                self.time,
                &self.state,
                self.freeze.as_deref_mut(),
                self.adaptive.as_deref_mut(),
                StepRequest {
                    nominal: self.step_size,
                    limit,
                    writes: self
                        .experiment
                        .as_deref()
                        .map_or(&[], RuntimeExperiment::next),
                },
            )?;
            if let Some(previous) = accepted.experiment_previous {
                self.experiment
                    .as_deref_mut()
                    .expect("accepted experiment")
                    .accept(self.generation, self.trace.len(), accepted.time, previous);
            }
            (accepted.time, accepted.state, accepted.snapshot)
        } else if let Some(adaptive) = self.adaptive.as_deref_mut() {
            self.trace.try_reserve(1).map_err(|error| {
                BlockError::new(format!("could not reserve an accepted trace row: {error}"))
            })?;
            adaptive.advance(
                &mut self.diagram,
                self.time,
                &self.state,
                self.freeze.as_deref_mut(),
            )?
        } else if let Some(overlay) = self.freeze.as_deref_mut() {
            advance_clocked(
                &mut self.diagram,
                &self.stepper,
                self.time,
                &self.state,
                self.step_size,
                overlay,
            )?
        } else {
            advance_numeric(
                &mut self.diagram,
                &self.stepper,
                self.time,
                &self.state,
                self.step_size,
            )?
        };
        self.time = time;
        self.state = state;
        self.live = (self.record)(&self.diagram, snapshot);
        self.trace.push(TraceSample {
            time: self.time,
            snapshot: Arc::clone(&self.live),
        });
        Ok(self.trace.last().expect("accepted step appended a sample"))
    }

    /// Edit one leaf or exposed parameter at the paused boundary and refresh the live observation.
    pub fn edit_parameter(
        &mut self,
        parameter: &QualifiedName,
        value: f64,
    ) -> Result<(), BlockError> {
        if self.mode != RunMode::Paused {
            return Err(BlockError::new("parameter edits require a paused run"));
        }
        self.apply_parameter(parameter, value)
    }

    fn apply_parameter(&mut self, parameter: &QualifiedName, value: f64) -> Result<(), BlockError> {
        let snapshot = if let Some(overlay) = self.freeze.as_deref() {
            self.diagram.edit_parameter(
                parameter,
                value,
                self.time,
                &self.state,
                overlay.paths(),
                overlay,
            )?
        } else {
            self.diagram
                .edit_parameter(parameter, value, self.time, &self.state, &[], AllActive)?
        };
        self.live = (self.record)(&self.diagram, snapshot);
        Ok(())
    }

    /// Apply an atomic project variable edit at the paused accepted boundary.
    pub fn edit_project_variable(&mut self, name: &str, value: f64) -> Result<(), BlockError> {
        if self.mode != RunMode::Paused {
            return Err(BlockError::new(
                "project variable edits require a paused run",
            ));
        }
        self.apply_project_variable(name, value)
    }

    fn apply_project_variable(&mut self, name: &str, value: f64) -> Result<(), BlockError> {
        let snapshot = if let Some(overlay) = self.freeze.as_deref() {
            self.diagram.edit_project_variable(
                name,
                value,
                self.time,
                &self.state,
                overlay.paths(),
                overlay,
            )?
        } else {
            self.diagram.edit_project_variable(
                name,
                value,
                self.time,
                &self.state,
                &[],
                AllActive,
            )?
        };
        self.live = (self.record)(&self.diagram, snapshot);
        Ok(())
    }

    /// Start a new trace at time zero and preserve the current running or paused mode.
    pub fn restart(&mut self) -> Result<(), BlockError> {
        let generation = self
            .generation
            .checked_add(1)
            .ok_or_else(|| BlockError::new("trace generation overflow"))?;
        let state = self.diagram.initial_state().to_vec();
        let snapshot = if let Some(experiment) = self.experiment.as_deref_mut() {
            let (snapshot, _) = self.diagram.commit_experiment(
                &experiment.initial_settings(),
                0.0,
                &state,
                true,
                AllActive,
                &[],
            )?;
            experiment.restarted(generation);
            snapshot
        } else {
            self.diagram.commit(0.0, &state, true)?
        };
        self.time = 0.0;
        self.state = state;
        self.live = (self.record)(&self.diagram, snapshot);
        self.generation = generation;
        self.freeze = None;
        if let Some(adaptive) = self.adaptive.as_deref_mut() {
            adaptive.restart();
        }
        self.trace.clear();
        self.trace.push(TraceSample {
            time: 0.0,
            snapshot: Arc::clone(&self.live),
        });
        Ok(())
    }
}
