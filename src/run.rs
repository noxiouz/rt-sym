//! Synchronous run controls and accepted signal traces.

use crate::blocks::BlockError;
use crate::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use crate::solver::{advance, step_endpoint, Stepper};
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunMode {
    Running,
    Paused,
}

/// One immutable snapshot recorded at an accepted time.
#[derive(Debug, Clone)]
pub struct TraceSample {
    pub time: f64,
    pub snapshot: Arc<Snapshot>,
}

/// One experiment advanced synchronously by its caller.
pub struct Run<S> {
    diagram: CompiledDiagram,
    stepper: S,
    step_size: f64,
    mode: RunMode,
    time: f64,
    state: Vec<f64>,
    live: Arc<Snapshot>,
    generation: u64,
    trace: Vec<TraceSample>,
}

impl<S: Stepper> Run<S> {
    /// Start in running mode and accept the configured initial state at time zero.
    pub fn new(
        mut diagram: CompiledDiagram,
        stepper: S,
        step_size: f64,
    ) -> Result<Self, BlockError> {
        step_endpoint(0.0, step_size)?;
        let state = diagram.initial_state().to_vec();
        let live = Arc::new(diagram.restart(0.0, &state)?);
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

    pub fn state_slot(&self, name: &QualifiedName) -> Option<usize> {
        self.diagram.state_slot(name)
    }

    /// The current continuous states paired with their qualified names.
    pub fn named_state(&self) -> impl Iterator<Item = (&QualifiedName, f64)> {
        self.diagram
            .state_slots()
            .map(|(name, slot)| (name, self.state[slot]))
    }

    pub fn observation(&self) -> &Snapshot {
        &self.live
    }

    pub fn trace_generation(&self) -> u64 {
        self.generation
    }

    pub fn trace(&self) -> &[TraceSample] {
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

    /// Advance one accepted step and append its snapshot to the trace.
    pub fn step(&mut self) -> Result<&TraceSample, BlockError> {
        if self.mode == RunMode::Paused {
            return Err(BlockError::new("cannot advance a paused run"));
        }
        let endpoint = advance(
            &mut self.diagram,
            &self.stepper,
            self.time,
            &self.state,
            self.step_size,
        )?;
        self.time = endpoint.time;
        self.state = endpoint.state;
        self.live = Arc::new(endpoint.snapshot);
        self.trace.push(TraceSample {
            time: self.time,
            snapshot: Arc::clone(&self.live),
        });
        Ok(self.trace.last().expect("accepted step appended a sample"))
    }

    /// Edit one leaf parameter at the paused boundary and refresh the live observation.
    pub fn edit_parameter(
        &mut self,
        parameter: &QualifiedName,
        value: f64,
    ) -> Result<(), BlockError> {
        if self.mode != RunMode::Paused {
            return Err(BlockError::new("parameter edits require a paused run"));
        }
        let snapshot = self
            .diagram
            .edit_parameter(parameter, value, self.time, &self.state)?;
        self.live = Arc::new(snapshot);
        Ok(())
    }

    /// Start a new trace at time zero and preserve the current running or paused mode.
    pub fn restart(&mut self) -> Result<(), BlockError> {
        let generation = self
            .generation
            .checked_add(1)
            .ok_or_else(|| BlockError::new("trace generation overflow"))?;
        let state = self.diagram.initial_state().to_vec();
        let snapshot = self.diagram.restart(0.0, &state)?;
        self.time = 0.0;
        self.state = state;
        self.live = Arc::new(snapshot);
        self.generation = generation;
        self.trace.clear();
        self.trace.push(TraceSample {
            time: 0.0,
            snapshot: Arc::clone(&self.live),
        });
        Ok(())
    }
}
