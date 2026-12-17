//! Mutable evaluator data indexed by a deterministic compiled layout.

use super::{CompiledDiagram, SlotNames};
use crate::blocks::BlockError;
use crate::checkpoint::{collect, copy, overflow, Size};
use crate::delay::{DelayHistory, Sample};
use crate::discrete::Memory;
use std::sync::Arc;

pub(crate) struct DiagramCheckpoint {
    names: Arc<SlotNames>,
    parameters: Vec<f64>,
    projects: Vec<f64>,
    subsystems: Vec<f64>,
    history: Vec<Option<Sample>>,
    control_history: Vec<Option<Memory>>,
    delay_history: Vec<DelayHistory>,
    events: bool,
}

fn copy_delays(histories: &[DelayHistory]) -> Result<Vec<DelayHistory>, BlockError> {
    collect(histories.iter().map(|history| {
        history
            .copy_for_checkpoint()
            .map_err(|error| BlockError::new(error.to_string()))
    }))
}

impl CompiledDiagram {
    pub(crate) fn checkpoint_size(&self, size: &mut Size) -> Result<(), BlockError> {
        let (projects, subsystems) = self.parameter_registry.checkpoint_values();
        size.array::<DiagramCheckpoint>(1)?;
        size.array::<f64>(self.parameters.len())?;
        size.array::<f64>(projects.len())?;
        size.array::<f64>(subsystems.len())?;
        size.array::<Option<Sample>>(self.history.len())?;
        size.array::<Option<Memory>>(self.control_history.len())?;
        size.array::<DelayHistory>(self.delay_history.len())?;
        for history in &self.delay_history {
            size.add(history.checkpoint_bytes().ok_or_else(overflow)?)?;
        }
        Ok(())
    }

    pub(crate) fn capture_checkpoint(&self) -> Result<DiagramCheckpoint, BlockError> {
        let (projects, subsystems) = self.parameter_registry.checkpoint_values();
        Ok(DiagramCheckpoint {
            names: Arc::clone(&self.names),
            parameters: copy(&self.parameters)?,
            projects: collect(projects.copied().map(Ok))?,
            subsystems: collect(subsystems.copied().map(Ok))?,
            history: copy(&self.history)?,
            control_history: copy(&self.control_history)?,
            delay_history: copy_delays(&self.delay_history)?,
            events: self.event_mode(),
        })
    }

    pub(crate) fn restore_checkpoint(
        &mut self,
        saved: &DiagramCheckpoint,
    ) -> Result<(), BlockError> {
        if self.names != saved.names
            || self.parameters.len() != saved.parameters.len()
            || self.history.len() != saved.history.len()
            || self.plan.controls.len() != saved.control_history.len()
            || self.plan.delays.len() != saved.delay_history.len()
        {
            return Err(BlockError::new(
                "checkpoint has a different compiled slot layout",
            ));
        }
        self.parameter_registry
            .restore_values(&saved.projects, &saved.subsystems)?;
        self.parameters.copy_from_slice(&saved.parameters);
        self.history.copy_from_slice(&saved.history);
        self.control_history = copy(&saved.control_history)?;
        self.delay_history = copy_delays(&saved.delay_history)?;
        if saved.events {
            self.enable_events();
        }
        Ok(())
    }
}
