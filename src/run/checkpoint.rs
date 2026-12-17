//! A compact, typed snapshot of a paused accepted boundary.

use super::{CompactRun, RunMode, TraceSample};
use crate::blocks::BlockError;
use crate::checkpoint::{collect, copy, Size};
use crate::diagram::checkpoint::DiagramCheckpoint;
use crate::diagram::freeze::FreezeOverlay;
use crate::diagram::CompiledDiagram;
use crate::experiment::{ExperimentCheckpoint, ExperimentPosition, RuntimeExperiment};
use crate::solver::{AdaptiveState, Stepper};
use std::sync::Arc;

/// Trusted runtime data for restoring a separately compiled copy of the same model.
pub struct CompactCheckpoint<S> {
    diagram: DiagramCheckpoint,
    stepper: S,
    step_size: f64,
    state: Vec<f64>,
    accepted: TraceSample<Vec<f64>>,
    live: Arc<Vec<f64>>,
    freeze: Option<FreezeOverlay>,
    adaptive: Option<AdaptiveState>,
    experiment: Option<ExperimentCheckpoint>,
}

impl<S> CompactCheckpoint<S> {
    /// Last applied schedule position in the checkpoint's source lineage.
    pub fn source_schedule(&self) -> Option<ExperimentPosition> {
        self.experiment
            .as_ref()
            .and_then(|experiment| experiment.position)
    }
}

impl<S: Stepper + Copy> CompactRun<S> {
    /// Conservatively account for the runtime data retained by a checkpoint.
    pub fn checkpoint_bytes(&self) -> Result<usize, BlockError> {
        let mut size = Size::default();
        size.array::<CompactCheckpoint<S>>(1)?;
        self.diagram.checkpoint_size(&mut size)?;
        size.array::<f64>(self.state.len())?;
        size.array::<f64>(self.live.capacity())?;
        let accepted = &self.trace.last().expect("run has an accepted row").snapshot;
        if !Arc::ptr_eq(accepted, &self.live) {
            size.array::<f64>(accepted.capacity())?;
        }
        if let Some(freeze) = self.freeze.as_deref() {
            freeze.checkpoint_size(&mut size)?;
        }
        if let Some(experiment) = self.experiment.as_deref() {
            experiment.checkpoint_size(&mut size)?;
        }
        Ok(size.bytes())
    }

    /// Capture without refreshing outputs or changing accepted history.
    pub fn capture_checkpoint(&self) -> Result<CompactCheckpoint<S>, BlockError> {
        if self.mode != RunMode::Paused {
            return Err(BlockError::new("a checkpoint requires a paused run"));
        }
        Ok(CompactCheckpoint {
            diagram: self.diagram.capture_checkpoint()?,
            stepper: self.stepper,
            step_size: self.step_size,
            state: copy(&self.state)?,
            accepted: self.trace.last().expect("run has an accepted row").clone(),
            live: Arc::clone(&self.live),
            freeze: self
                .freeze
                .as_deref()
                .map(FreezeOverlay::copy_for_checkpoint)
                .transpose()?,
            adaptive: self.adaptive.as_deref().copied(),
            experiment: self
                .experiment
                .as_deref()
                .map(RuntimeExperiment::checkpoint),
        })
    }

    /// Continue in a paused generation zero on a fresh compile of the same model.
    /// The original model's initialized state is retained for an ordinary Restart.
    pub fn restore_checkpoint(
        mut diagram: CompiledDiagram,
        saved: &CompactCheckpoint<S>,
    ) -> Result<Self, BlockError> {
        if diagram.initial_state().len() != saved.state.len() {
            return Err(BlockError::new("checkpoint has a different state layout"));
        }
        diagram.restore_checkpoint(&saved.diagram)?;
        let trace = collect(std::iter::once(Ok(saved.accepted.clone())))?;
        Ok(Self {
            diagram,
            stepper: saved.stepper,
            step_size: saved.step_size,
            mode: RunMode::Paused,
            time: saved.accepted.time,
            state: copy(&saved.state)?,
            live: Arc::clone(&saved.live),
            generation: 0,
            trace,
            record: |_, snapshot| Arc::new(snapshot.signals),
            read_signal: |signals, _, slot| signals[slot],
            freeze: saved
                .freeze
                .as_ref()
                .map(FreezeOverlay::copy_for_checkpoint)
                .transpose()?
                .map(Box::new),
            adaptive: saved.adaptive.map(Box::new),
            experiment: saved
                .experiment
                .as_ref()
                .map(RuntimeExperiment::restore_checkpoint)
                .map(Box::new),
        })
    }
}
