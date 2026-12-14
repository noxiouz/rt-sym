use super::freeze::{Activity, ClockStep, FreezeOverlay};
use super::plan::{Input, NumericOp, Plan, PreviewAssignment};
use super::{CompiledDiagram, QualifiedName, SlotNames};
use crate::blocks::BlockError;
use crate::delay::SamplePhase;
use crate::discrete::Rule;
use crate::sampled_signal::Interpolation;

#[derive(Debug)]
enum Jump {
    Step {
        time: usize,
        before: usize,
        after: usize,
    },
    Hold(Vec<f64>),
}

#[derive(Debug)]
pub(super) struct EventPlan {
    jumps: Vec<(usize, Jump)>,
    relays: Vec<usize>,
    timers: Vec<usize>,
}

/// Inclusive direction for a scalar run stop condition.
#[derive(Clone, Copy)]
pub enum SignalRelation {
    GreaterOrEqual,
    LessOrEqual,
}

impl SignalRelation {
    /// Test one confirmed scalar value against the configured threshold.
    pub fn matches(self, value: f64, threshold: f64) -> bool {
        match self {
            Self::GreaterOrEqual => value >= threshold,
            Self::LessOrEqual => value <= threshold,
        }
    }
}

/// A resolved scalar condition for trial-phase localization in one run.
pub struct SignalGuard {
    names: std::sync::Arc<SlotNames>,
    slot: usize,
    relation: SignalRelation,
    threshold: f64,
    schedule: Vec<PreviewAssignment>,
}

impl SignalGuard {
    pub(crate) fn belongs_to(&self, names: &std::sync::Arc<SlotNames>) -> bool {
        std::sync::Arc::ptr_eq(&self.names, names)
    }

    pub(crate) fn satisfied(&self, signals: &[f64]) -> bool {
        self.relation.matches(signals[self.slot], self.threshold)
    }
}

pub(crate) struct KnownEvent {
    pub end: f64,
    pub width: f64,
    boundaries: Vec<Boundary>,
}

#[derive(Clone, Copy)]
struct Boundary {
    leaf: usize,
    local: f64,
    shifted: Option<f64>,
    jump: bool,
}

pub(crate) struct Schedule {
    start: f64,
    causal_end: f64,
    boundaries: Vec<Boundary>,
}

impl Boundary {
    fn proposal(self, start: f64, requested: f64) -> Option<(f64, f64)> {
        let (end, width) = if let Some(local_start) = self.shifted {
            let width = self.local - local_start;
            if width > requested && local_start + requested < self.local {
                return None;
            }
            let width = width.min(requested).max(crate::solver::clock_floor(start));
            (start + width, width)
        } else if self.local - start <= requested || self.local <= start + requested {
            (self.local, (self.local - start).min(requested))
        } else {
            return None;
        };
        (end.is_finite() && end > start && width <= requested).then_some((end, width))
    }
}

impl Schedule {
    pub(crate) fn time_limit(&self, time: f64, requested: f64) -> Option<f64> {
        let width = time - self.start;
        (time <= self.causal_end && (width <= requested || time <= self.start + requested))
            .then_some(width.min(requested))
    }

    pub(crate) fn next(&self, requested: f64) -> Option<KnownEvent> {
        let (end, width) = self
            .boundaries
            .iter()
            .filter_map(|boundary| boundary.proposal(self.start, requested))
            .filter(|(end, _)| *end <= self.causal_end)
            .min_by(|(end, width), (other_end, other_width)| {
                end.total_cmp(other_end)
                    .then_with(|| width.total_cmp(other_width))
            })?;
        self.at_endpoint(end, width, requested)
    }

    pub(crate) fn at_endpoint(&self, end: f64, width: f64, requested: f64) -> Option<KnownEvent> {
        let boundaries: Vec<_> = self
            .boundaries
            .iter()
            .copied()
            .filter(|boundary| {
                // Clipping by a different clock can make the actual local addition
                // land on this boundary even if its nominal global stamp differs.
                let local = boundary.shifted.map_or(end, |start| start + width);
                local >= boundary.local
                    || boundary
                        .proposal(self.start, requested)
                        .is_some_and(|(time, _)| time == end)
            })
            .collect();
        (!boundaries.is_empty()).then_some(KnownEvent {
            end,
            width,
            boundaries,
        })
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Closing<'a, A> {
    pub activity: A,
    pub event: Option<&'a KnownEvent>,
}

impl<A: Activity> Activity for Closing<'_, A> {
    const RETAIN_HELD_HISTORY: bool = A::RETAIN_HELD_HISTORY;

    fn time(&self, leaf: usize, global: f64) -> f64 {
        self.activity.time(leaf, global)
    }

    fn held(&self, leaf: usize) -> bool {
        self.activity.held(leaf)
    }

    fn output(&self, slot: usize) -> f64 {
        self.activity.output(slot)
    }

    fn left_limit(&self, leaf: usize, local_time: f64) -> bool {
        self.event.is_some_and(|event| {
            event.boundaries.iter().any(|boundary| {
                boundary.jump && boundary.leaf == leaf && boundary.local == local_time
            })
        })
    }
}

impl KnownEvent {
    pub(crate) fn align_clocks(&self, clocks: &mut ClockStep) {
        for boundary in &self.boundaries {
            clocks.set_local_endpoint(boundary.leaf, boundary.local);
        }
    }
}

impl EventPlan {
    pub(super) fn build(plan: &Plan) -> Self {
        let jumps = plan
            .outputs
            .iter()
            .filter_map(|assignment| {
                let jump = match &assignment.operation {
                    NumericOp::Step {
                        time,
                        before,
                        after,
                    } => Jump::Step {
                        time: *time,
                        before: *before,
                        after: *after,
                    },
                    NumericOp::SampledSignal(table)
                        if matches!(table.interpolation, Interpolation::Hold) =>
                    {
                        let times: Vec<_> = table
                            .knots
                            .windows(2)
                            .filter(|entries| entries[0].1.to_bits() != entries[1].1.to_bits())
                            .map(|entries| entries[1].0)
                            .collect();
                        if times.is_empty() {
                            return None;
                        }
                        Jump::Hold(times)
                    }
                    _ => return None,
                };
                Some((assignment.leaf, jump))
            })
            .collect();
        let (mut relays, mut timers) = (Vec::new(), Vec::new());
        for (index, capture) in plan.controls.iter().enumerate() {
            match capture.rule {
                Rule::Relay { .. } => relays.push(index),
                Rule::Timer { .. } => timers.push(index),
                Rule::Latch { .. } => {}
            }
        }
        Self {
            jumps,
            relays,
            timers,
        }
    }
}

impl CompiledDiagram {
    pub(crate) fn enable_events(&mut self) {
        self.events = Some(Box::new(EventPlan::build(&self.plan)));
    }

    pub(crate) fn event_mode(&self) -> bool {
        self.events.is_some()
    }

    pub(crate) fn relay_indices(&self) -> &[usize] {
        self.events.as_ref().map_or(&[], |events| &events.relays)
    }

    pub(crate) fn signal_guard(
        &self,
        name: &QualifiedName,
        relation: SignalRelation,
        threshold: f64,
    ) -> Result<SignalGuard, BlockError> {
        if !self.event_mode() {
            return Err(BlockError::new(
                "localizing a signal requires an event-aware run",
            ));
        }
        if !threshold.is_finite() {
            return Err(BlockError::new("signal threshold must be finite"));
        }
        let slot = self.condition_slot(name)?;
        Ok(SignalGuard {
            names: std::sync::Arc::clone(&self.names),
            slot,
            relation,
            threshold,
            schedule: self.plan.signal_preview(slot),
        })
    }

    pub(crate) fn condition_slot(&self, name: &QualifiedName) -> Result<usize, BlockError> {
        let slot = self
            .names
            .signals
            .get(name)
            .copied()
            .ok_or_else(|| BlockError::new(format!("unknown output {name}")))?;
        if self.disabled_paths.iter().any(|entry| {
            name.instance.len() > entry.path.len() && name.instance.starts_with(&entry.path)
        }) {
            return Err(BlockError::new(format!(
                "output {name} is inside a disabled placement"
            )));
        }
        Ok(slot)
    }

    pub(crate) fn trial_guard(
        &self,
        time: f64,
        state: &[f64],
        guard: &SignalGuard,
        activity: impl Activity,
    ) -> Result<bool, BlockError> {
        let value = self.plan.trial_signal(
            Input {
                time,
                state,
                parameters: &self.parameters,
                previous: Some(&self.history),
                controls: &self.control_history,
                delays: &self.delay_history,
                phase: SamplePhase::Trial,
            },
            guard.slot,
            &guard.schedule,
            activity,
        )?;
        Ok(guard.relation.matches(value, guard.threshold))
    }

    pub(crate) fn relay_guards(
        &self,
        time: f64,
        state: &[f64],
        relays: &[usize],
        activity: impl Activity,
    ) -> Result<Vec<bool>, BlockError> {
        self.plan.relay_guards(
            Input {
                time,
                state,
                parameters: &self.parameters,
                previous: Some(&self.history),
                controls: &self.control_history,
                delays: &self.delay_history,
                phase: SamplePhase::Trial,
            },
            relays,
            activity,
        )
    }

    pub(crate) fn event_schedule(&self, time: f64, overlay: Option<&FreezeOverlay>) -> Schedule {
        let local_time = |leaf| overlay.map_or(time, |clocks| clocks.time(leaf, time));
        let held = |leaf| overlay.is_some_and(|clocks| clocks.held(leaf));
        let global_delay = if let Some(clocks) = overlay {
            self.plan
                .delays
                .iter()
                .filter(|capture| {
                    !clocks.held(capture.leaf) && clocks.shifted_time(capture.leaf).is_none()
                })
                .map(|capture| self.parameters[capture.delay])
                .fold(f64::INFINITY, f64::min)
        } else {
            self.adaptive_delay_cap(None)
        };
        let mut schedule = Schedule {
            start: time,
            // An exact event may lie an ULP past start + requested even
            // when subtraction rounded its width down to the delay.
            causal_end: time + global_delay,
            boundaries: Vec::new(),
        };
        let Some(events) = &self.events else {
            return schedule;
        };
        let mut consider = |leaf, local, jump| {
            let shifted = overlay.and_then(|clocks| clocks.shifted_time(leaf));
            schedule.boundaries.push(Boundary {
                leaf,
                local,
                shifted,
                jump,
            });
        };
        for &(leaf, ref jump) in &events.jumps {
            if held(leaf) {
                continue;
            }
            let start = local_time(leaf);
            let local = match jump {
                Jump::Step {
                    time,
                    before,
                    after,
                } => {
                    let boundary = self.parameters[*time];
                    (boundary > start
                        && self.parameters[*before].to_bits() != self.parameters[*after].to_bits())
                    .then_some(boundary)
                }
                Jump::Hold(times) => times
                    .get(times.partition_point(|stamp| *stamp <= start))
                    .copied(),
            };
            if let Some(local) = local {
                consider(leaf, local, true);
            }
        }
        for &index in &events.timers {
            let capture = &self.plan.controls[index];
            if held(capture.leaf) {
                continue;
            }
            if let Some(deadline) = capture
                .rule
                .deadline(self.control_history.get(index).copied().flatten())
            {
                if deadline > local_time(capture.leaf) {
                    consider(capture.leaf, deadline, false);
                }
            }
        }
        schedule
    }
}
