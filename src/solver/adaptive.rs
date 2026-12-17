//! Dormand–Prince trials over one accepted state and history.

use super::{step_endpoint, validate_state};
use crate::blocks::BlockError;
use crate::diagram::freeze::{ClockStep, FreezeOverlay};
use crate::diagram::{CompiledDiagram, NumericSnapshot};
use serde::{Deserialize, Serialize};

pub(super) const MAX_ATTEMPTS: usize = 16;

pub(super) enum Rejection {
    Tolerance { ratio: f64, end: f64 },
    Numerical(BlockError),
}

impl Rejection {
    pub(super) fn cause(self) -> BlockError {
        match self {
            Self::Tolerance { ratio, end } => BlockError::new(format!(
                "embedded error ratio {ratio:.5e} is above the tolerance limit"
            ))
            .with_attempted_time(end),
            Self::Numerical(error) => error,
        }
    }

    pub(super) fn at_floor(self, time: f64, floor: f64, minimum: f64) -> BlockError {
        if floor > minimum {
            return self.cause().in_context(format_args!(
                "adaptive clocks cannot take a smaller representable step at time {time}"
            ));
        }
        if let Self::Tolerance { ratio, end } = self {
            return BlockError::new(format!("Adaptive minimum step {minimum} s reached with embedded error ratio {ratio:.5e}. Lower the minimum step or review the tolerances.")).with_attempted_time(end);
        }
        self.cause()
            .in_context(format_args!("adaptive minimum step {minimum} s reached"))
    }
}

/// Bounds on requested widths and an absolute/relative local error scale.
#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct AdaptiveOptions {
    pub min_step: f64,
    pub max_step: f64,
    pub abs_tol: f64,
    pub rel_tol: f64,
}

impl Default for AdaptiveOptions {
    fn default() -> Self {
        Self {
            min_step: 1e-6,
            max_step: 0.1,
            abs_tol: 1e-6,
            rel_tol: 1e-3,
        }
    }
}

/// Confirmed adaptive integration settings and progress in the current trace.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct AdaptiveStatus {
    pub initial_step: f64,
    #[serde(flatten)]
    pub options: AdaptiveOptions,
    pub last_step: Option<f64>,
    pub rejected_steps: u64,
}

#[derive(Clone, Copy)]
pub(crate) struct AdaptiveState {
    status: AdaptiveStatus,
    proposal: f64,
}

impl AdaptiveState {
    pub fn new(
        initial_step: f64,
        options: AdaptiveOptions,
        diagram: &CompiledDiagram,
    ) -> Result<Self, BlockError> {
        let AdaptiveOptions {
            min_step,
            max_step,
            abs_tol,
            rel_tol,
        } = options;
        if !min_step.is_finite()
            || !max_step.is_finite()
            || !initial_step.is_finite()
            || min_step <= 0.0
            || !(min_step..=max_step).contains(&initial_step)
        {
            return Err(BlockError::new("adaptive integration requires finite widths with 0 < min_step ≤ step_size ≤ max_step"));
        }
        if !abs_tol.is_finite() || !rel_tol.is_finite() || abs_tol <= 0.0 || rel_tol < 0.0 {
            return Err(BlockError::new("adaptive integration requires a finite positive abs_tol and finite nonnegative rel_tol"));
        }
        diagram
            .check_delay_step(min_step)
            .map_err(|error| error.in_context("adaptive minimum step"))?;
        Ok(Self {
            status: AdaptiveStatus {
                initial_step,
                options,
                last_step: None,
                rejected_steps: 0,
            },
            proposal: initial_step,
        })
    }

    pub fn status(&self) -> AdaptiveStatus {
        self.status
    }

    pub fn restart(&mut self) {
        self.status.last_step = None;
        self.status.rejected_steps = 0;
        self.proposal = self.status.initial_step;
    }

    pub(super) fn proposal(&self) -> f64 {
        self.proposal
    }

    pub(super) fn reject(&mut self) {
        self.status.rejected_steps += 1;
    }

    pub(super) fn record_event_step(
        &mut self,
        requested: f64,
        elapsed: f64,
        error: f64,
        retried: bool,
    ) {
        let factor = if retried {
            growth(error).min(1.0)
        } else {
            growth(error)
        };
        let options = self.status.options;
        self.proposal = (requested * factor).clamp(options.min_step, options.max_step);
        self.status.last_step = Some(elapsed);
    }

    pub fn advance(
        &mut self,
        diagram: &mut CompiledDiagram,
        time: f64,
        state: &[f64],
        overlay: Option<&mut FreezeOverlay>,
    ) -> Result<(f64, Vec<f64>, NumericSnapshot), BlockError> {
        validate_state("current", state, diagram.initial_state().len())?;
        if let Some(clocks) = overlay.as_deref() {
            diagram.check_local_sample_starts(time, clocks)?;
        } else {
            diagram.check_sample_start(time)?;
        }

        let options = self.status.options;
        let cap = options
            .max_step
            .min(diagram.adaptive_delay_cap(overlay.as_deref()));
        let floor = options.min_step.max(overlay.as_deref().map_or_else(
            || clock_floor(time),
            |clocks| clocks.adaptive_clock_floor(time),
        ));
        if floor > cap {
            return Err(BlockError::new(format!(
                "adaptive step cannot advance all active clocks at time {time} within cap {cap}"
            )));
        }
        let mut proposed = self.proposal;
        let mut previous: Option<(f64, Option<ClockStep>)> = None;
        let mut last_failure = None;
        for attempt in 0..MAX_ATTEMPTS {
            let mut requested = proposed.clamp(floor, cap);
            let plan = |requested| {
                let (end, elapsed) = step_endpoint(time, requested)?;
                let clocks = overlay
                    .as_deref()
                    .map(|clocks| diagram.frozen_step(clocks, time, end, requested))
                    .transpose()
                    .map_err(|error| error.with_attempted_time(end))?;
                Ok::<_, BlockError>((end, elapsed, clocks))
            };
            let (mut end, mut elapsed, mut clocks) = match plan(requested) {
                Ok(trial) => trial,
                Err(error) => {
                    self.status.rejected_steps += 1;
                    if requested == floor {
                        return Err(error.in_context(
                            "adaptive step cannot advance all active clocks within its bounds",
                        ));
                    }
                    last_failure = Some(Rejection::Numerical(error));
                    proposed = requested * 0.5;
                    continue;
                }
            };
            if let Some((previous_end, previous_clocks)) = &previous {
                // Requests only decrease across retries. Rounding is monotone, so a
                // smaller endpoint on any advancing clock means a distinct trial.
                let smaller = |end, clocks: Option<&ClockStep>| {
                    end < *previous_end
                        || clocks
                            .zip(previous_clocks.as_ref())
                            .is_some_and(|(trial, old)| trial.earlier_than(old))
                };
                if !smaller(end, clocks.as_ref()) && requested > floor {
                    requested = floor;
                    (end, elapsed, clocks) = plan(requested)?;
                }
                if !smaller(end, clocks.as_ref()) {
                    return Err(last_failure.expect("previous trial was rejected").at_floor(
                        time,
                        floor,
                        options.min_step,
                    ));
                }
            }

            let local = overlay.as_deref().zip(clocks.as_ref());
            let widths = local.map_or_else(
                || diagram.global_state_widths(elapsed),
                |(overlay, clocks)| diagram.state_widths(overlay, clocks),
            );
            let proposal = candidate(state, &widths, options, |fraction, trial| {
                let trial_time = fraction_time(time, end, fraction);
                if let Some((overlay, clocks)) = local {
                    diagram.clocked_derivatives(
                        trial_time,
                        trial,
                        clocks.fraction(overlay, fraction),
                    )
                } else {
                    diagram.derivatives(trial_time, trial)
                }
            });
            let attempted = |error: BlockError| error.with_attempted_time(end);
            let (factor, failure) = match proposal.map_err(attempted) {
                Ok((_, error)) if error > 1.0 => {
                    (growth(error), Rejection::Tolerance { ratio: error, end })
                }
                Ok((candidate, error)) => {
                    // The last DOPRI stage is a trial at the endpoint. Evaluate it
                    // afresh in Endpoint phase before any sampled history advances.
                    let accepted = if let Some((overlay, clocks)) = local {
                        diagram.commit_with_activity(
                            end,
                            &candidate,
                            false,
                            clocks.fraction(overlay, 1.0),
                        )
                    } else {
                        diagram.commit(end, &candidate, false)
                    };
                    match accepted.map_err(attempted) {
                        Ok(snapshot) => {
                            if let (Some(overlay), Some(clocks)) = (overlay, clocks) {
                                overlay.accept(clocks);
                            }
                            let factor = if attempt > 0 {
                                growth(error).min(1.0)
                            } else {
                                growth(error)
                            };
                            self.proposal =
                                (requested * factor).clamp(options.min_step, options.max_step);
                            self.status.last_step = Some(elapsed);
                            return Ok((end, candidate, snapshot));
                        }
                        Err(error) if error.may_retry_trial() => (0.5, Rejection::Numerical(error)),
                        Err(error) => return Err(error),
                    }
                }
                Err(error) if error.may_retry_trial() => (0.5, Rejection::Numerical(error)),
                Err(error) => return Err(error),
            };
            self.status.rejected_steps += 1;
            proposed = requested * factor;
            previous = Some((end, clocks));
            last_failure = Some(failure);
        }
        Err(last_failure
            .expect("the last attempt was rejected")
            .cause()
            .in_context("adaptive retry limit reached after 16 attempts"))
    }
}

// With round-to-nearest, half the gap advances exactly when the tie rounds up.
pub(crate) fn clock_floor(time: f64) -> f64 {
    let half = (time.next_up() - time) * 0.5;
    if time + half > time {
        half
    } else {
        half.next_up()
    }
}

pub(crate) fn fraction_time(start: f64, end: f64, fraction: f64) -> f64 {
    match fraction {
        0.0 => start,
        1.0 => end,
        _ => (start + (end - start) * fraction).clamp(start, end),
    }
}

pub(super) fn growth(error: f64) -> f64 {
    if error == 0.0 {
        5.0
    } else {
        (0.9 * error.powf(-0.2)).clamp(0.2, 5.0)
    }
}

const FRACTIONS: [f64; 7] = [0.0, 1.0 / 5.0, 3.0 / 10.0, 4.0 / 5.0, 8.0 / 9.0, 1.0, 1.0];
const STAGES: [&[f64]; 7] = [
    &[],
    &[1.0 / 5.0],
    &[3.0 / 40.0, 9.0 / 40.0],
    &[44.0 / 45.0, -56.0 / 15.0, 32.0 / 9.0],
    &[
        19372.0 / 6561.0,
        -25360.0 / 2187.0,
        64448.0 / 6561.0,
        -212.0 / 729.0,
    ],
    &[
        9017.0 / 3168.0,
        -355.0 / 33.0,
        46732.0 / 5247.0,
        49.0 / 176.0,
        -5103.0 / 18656.0,
    ],
    &[
        35.0 / 384.0,
        0.0,
        500.0 / 1113.0,
        125.0 / 192.0,
        -2187.0 / 6784.0,
        11.0 / 84.0,
    ],
];
// Fifth-order weights minus the embedded fourth-order weights.
const ERROR: [f64; 7] = [
    71.0 / 57600.0,
    0.0,
    -71.0 / 16695.0,
    71.0 / 1920.0,
    -17253.0 / 339200.0,
    22.0 / 525.0,
    -1.0 / 40.0,
];

pub(super) fn candidate(
    state: &[f64],
    widths: &[f64],
    options: AdaptiveOptions,
    mut rates: impl FnMut(f64, &[f64]) -> Result<Vec<f64>, BlockError>,
) -> Result<(Vec<f64>, f64), BlockError> {
    let mut trial = state.to_vec();
    if !widths.iter().any(|width| *width > 0.0) {
        return Ok((trial, 0.0));
    }
    let mut derivatives: [Vec<f64>; 7] = std::array::from_fn(|_| Vec::new());
    for (stage, &fraction) in FRACTIONS.iter().enumerate() {
        if stage > 0 {
            for (slot, &width) in widths.iter().enumerate() {
                if width == 0.0 {
                    continue;
                }
                let increment = weighted(slot, width, STAGES[stage], &derivatives);
                trial[slot] = state[slot] + increment;
                if !trial[slot].is_finite() {
                    return Err(BlockError::new(format!(
                        "Dormand–Prince stage {}: non-finite trial state at slot {slot}",
                        stage + 1
                    )));
                }
            }
        }
        let values = rates(fraction, &trial)
            .map_err(|error| error.in_context(format_args!("Dormand–Prince stage {}", stage + 1)));
        derivatives[stage] = if stage == 0 {
            values.map_err(BlockError::terminal_trial)?
        } else {
            values?
        };
    }

    let mut maximum: f64 = 0.0;
    for (slot, &width) in widths.iter().enumerate() {
        if width == 0.0 {
            continue;
        }
        let error = weighted(slot, width, &ERROR, &derivatives).abs();
        if !error.is_finite() {
            return Err(BlockError::new(format!(
                "non-finite embedded error at state slot {slot}"
            )));
        }
        let magnitude = state[slot].abs().max(trial[slot].abs());
        maximum = maximum.max(error_ratio(error, magnitude, options));
    }
    Ok((trial, maximum))
}

fn weighted(slot: usize, width: f64, weights: &[f64], rates: &[Vec<f64>; 7]) -> f64 {
    let terms = || {
        weights
            .iter()
            .zip(rates)
            .filter(|(weight, _)| **weight != 0.0)
            .map(|(&weight, rate)| (weight, rate[slot]))
    };
    let sum: f64 = terms()
        .map(|(weight, rate)| scaled_product(width, rate, weight))
        .sum();
    if sum.is_finite() {
        return sum;
    }
    // Large opposing terms can overflow before cancellation even when the
    // combined increment is finite. Accumulate a bounded ratio in that case.
    let magnitude = terms().map(|(_, rate)| rate.abs()).fold(0.0_f64, f64::max);
    let normalized: f64 = terms()
        .map(|(weight, rate)| weight * (rate / magnitude))
        .sum();
    scaled_product(width, magnitude, normalized)
}

fn scaled_product(width: f64, rate: f64, weight: f64) -> f64 {
    let increment = width * rate;
    if increment.is_normal() {
        increment * weight
    } else {
        // A small width or coefficient can rescue the other product's
        // overflow or underflow. Keep the normal increment when possible.
        width * (weight * rate)
    }
}

fn error_ratio(error: f64, magnitude: f64, options: AdaptiveOptions) -> f64 {
    let scale = options.abs_tol + options.rel_tol * magnitude;
    if scale.is_finite() {
        error / scale
    } else {
        // Dividing through by max(1, magnitude) and 2 bounds both denominator terms.
        let divisor = magnitude.max(1.0);
        ((error / divisor) * 0.5)
            / ((options.abs_tol / divisor) * 0.5 + (options.rel_tol * 0.5) * (magnitude / divisor))
    }
}
