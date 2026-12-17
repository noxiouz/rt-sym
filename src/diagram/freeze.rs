//! The activity and clock of each executable leaf in one run.

use crate::blocks::BlockError;
use crate::checkpoint::{collect, copy, string, Size};
use crate::solver::{clock_floor, fraction_time, step_endpoint, ClockStage};

pub(crate) trait Activity: Copy {
    const RETAIN_HELD_HISTORY: bool = false;

    #[inline]
    fn time(&self, _leaf: usize, global: f64) -> f64 {
        global
    }

    #[inline]
    fn held(&self, _leaf: usize) -> bool {
        false
    }

    #[inline]
    fn output(&self, _slot: usize) -> f64 {
        unreachable!("an active leaf has no held output")
    }

    #[inline]
    fn left_limit(&self, _leaf: usize, _local_time: f64) -> bool {
        false
    }
}

#[derive(Clone, Copy)]
pub(crate) struct AllActive;

impl Activity for AllActive {}

#[derive(Clone, Copy, PartialEq)]
enum Clock {
    Global,
    Shifted(f64),
    Held(f64),
}

impl Clock {
    fn time(self, global: f64) -> f64 {
        match self {
            Self::Global => global,
            Self::Shifted(time) | Self::Held(time) => time,
        }
    }
}

#[derive(Clone)]
pub(crate) struct FreezeOverlay {
    clocks: Vec<Clock>,
    outputs: Vec<f64>,
    targets: Vec<Vec<String>>,
}

impl FreezeOverlay {
    pub(crate) fn checkpoint_size(&self, size: &mut Size) -> Result<(), BlockError> {
        size.array::<Self>(1)?;
        size.array::<Clock>(self.clocks.len())?;
        size.array::<f64>(self.outputs.len())?;
        size.array::<Vec<String>>(self.targets.len())?;
        for target in &self.targets {
            size.array::<String>(target.len())?;
            for name in target {
                size.add(name.len())?;
            }
        }
        Ok(())
    }

    pub(crate) fn copy_for_checkpoint(&self) -> Result<Self, BlockError> {
        Ok(Self {
            clocks: copy(&self.clocks)?,
            outputs: copy(&self.outputs)?,
            targets: collect(
                self.targets
                    .iter()
                    .map(|target| collect(target.iter().map(|name| string(name)))),
            )?,
        })
    }

    pub fn new(leaves: usize, outputs: usize) -> Self {
        Self {
            clocks: vec![Clock::Global; leaves],
            outputs: vec![0.0; outputs],
            targets: Vec::new(),
        }
    }

    pub fn paths(&self) -> &[Vec<String>] {
        &self.targets
    }

    pub fn has_effect(&self) -> bool {
        !self.targets.is_empty() || self.clocks.iter().any(|clock| *clock != Clock::Global)
    }

    pub fn set(&mut self, path: &[String], leaves: &[usize], frozen: bool, global: f64) {
        if frozen {
            self.targets.insert(
                self.targets.partition_point(|p| p.as_slice() < path),
                path.to_vec(),
            );
        } else {
            self.targets.retain(|target| target != path);
        }
        for &leaf in leaves {
            let local = self.clocks[leaf].time(global);
            self.clocks[leaf] = if frozen {
                Clock::Held(local)
            } else if local == global {
                Clock::Global
            } else {
                Clock::Shifted(local)
            };
        }
    }

    pub fn hold_output(&mut self, slot: usize, value: f64) {
        self.outputs[slot] = value;
    }

    pub fn step(
        &self,
        start: f64,
        end: f64,
        requested: f64,
    ) -> Result<ClockStep, (usize, BlockError)> {
        let mut endpoints = vec![None; self.clocks.len()];
        for (leaf, (endpoint, clock)) in endpoints.iter_mut().zip(&self.clocks).enumerate() {
            if let Clock::Shifted(time) = clock {
                *endpoint = Some(
                    step_endpoint(*time, requested)
                        .map_err(|error| (leaf, error))?
                        .0,
                );
            }
        }
        Ok(ClockStep {
            endpoints,
            start,
            end,
        })
    }

    pub fn accept(&mut self, step: ClockStep) {
        for (clock, endpoint) in self.clocks.iter_mut().zip(step.endpoints) {
            if let Some(endpoint) = endpoint {
                *clock = Clock::Shifted(endpoint);
            }
        }
    }

    pub fn adaptive_clock_floor(&self, global: f64) -> f64 {
        self.clocks
            .iter()
            .filter_map(|clock| match clock {
                Clock::Shifted(time) => Some(clock_floor(*time)),
                _ => None,
            })
            .fold(clock_floor(global), f64::max)
    }

    pub(crate) fn shifted_time(&self, leaf: usize) -> Option<f64> {
        match self.clocks[leaf] {
            Clock::Shifted(time) => Some(time),
            Clock::Global | Clock::Held(_) => None,
        }
    }
}

/// Evaluate the current boundary, without advancing a clock.
impl Activity for &FreezeOverlay {
    const RETAIN_HELD_HISTORY: bool = true;

    fn time(&self, leaf: usize, global: f64) -> f64 {
        self.clocks[leaf].time(global)
    }

    fn held(&self, leaf: usize) -> bool {
        matches!(self.clocks[leaf], Clock::Held(_))
    }

    fn output(&self, slot: usize) -> f64 {
        self.outputs[slot]
    }
}

#[derive(Clone)]
pub(crate) struct ClockStep {
    endpoints: Vec<Option<f64>>,
    start: f64,
    end: f64,
}

impl ClockStep {
    pub(crate) fn set_local_endpoint(&mut self, leaf: usize, local: f64) {
        if let Some(endpoint) = &mut self.endpoints[leaf] {
            *endpoint = local;
        }
    }
    pub fn earlier_than(&self, previous: &Self) -> bool {
        self.endpoints
            .iter()
            .zip(&previous.endpoints)
            .any(|(trial, old)| trial < old)
    }

    pub fn fraction<'a>(
        &'a self,
        overlay: &'a FreezeOverlay,
        fraction: f64,
    ) -> FractionActivity<'a> {
        FractionActivity {
            step: self,
            overlay,
            fraction,
        }
    }

    pub fn activity<'a>(
        &'a self,
        overlay: &'a FreezeOverlay,
        stage: ClockStage,
    ) -> StepActivity<'a> {
        StepActivity {
            step: self,
            overlay,
            stage,
        }
    }

    pub fn time(&self, stage: ClockStage) -> f64 {
        match stage {
            ClockStage::Start => self.start,
            ClockStage::Midpoint => self.start + (self.end - self.start) / 2.0,
            ClockStage::Endpoint => self.end,
        }
    }

    pub fn width(&self, overlay: &FreezeOverlay, leaf: usize) -> f64 {
        match overlay.clocks[leaf] {
            Clock::Global => self.end - self.start,
            Clock::Shifted(start) => self.endpoints[leaf].expect("shifted clock advances") - start,
            Clock::Held(_) => 0.0,
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct FractionActivity<'a> {
    step: &'a ClockStep,
    overlay: &'a FreezeOverlay,
    fraction: f64,
}

impl Activity for FractionActivity<'_> {
    const RETAIN_HELD_HISTORY: bool = true;

    fn time(&self, leaf: usize, global: f64) -> f64 {
        self.step.endpoints[leaf].map_or_else(
            || self.overlay.time(leaf, global),
            |end| fraction_time(self.overlay.time(leaf, self.step.start), end, self.fraction),
        )
    }

    fn held(&self, leaf: usize) -> bool {
        self.overlay.held(leaf)
    }

    fn output(&self, slot: usize) -> f64 {
        self.overlay.output(slot)
    }
}

#[derive(Clone, Copy)]
pub(crate) struct StepActivity<'a> {
    step: &'a ClockStep,
    overlay: &'a FreezeOverlay,
    stage: ClockStage,
}

impl Activity for StepActivity<'_> {
    const RETAIN_HELD_HISTORY: bool = true;

    fn time(&self, leaf: usize, global: f64) -> f64 {
        let Some(end) = self.step.endpoints[leaf] else {
            return self.overlay.time(leaf, global);
        };
        let start = self.overlay.clocks[leaf].time(self.step.start);
        match self.stage {
            ClockStage::Start => start,
            ClockStage::Midpoint => (start + (end - start) / 2.0).clamp(start, end),
            ClockStage::Endpoint => end,
        }
    }

    fn held(&self, leaf: usize) -> bool {
        self.overlay.held(leaf)
    }

    fn output(&self, slot: usize) -> f64 {
        self.overlay.outputs[slot]
    }
}
