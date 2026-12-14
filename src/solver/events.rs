use super::adaptive::{candidate, growth, Rejection, MAX_ATTEMPTS};
use super::{
    clock_floor, fraction_time, step_endpoint, validate_state, AdaptiveOptions, AdaptiveState,
    ClockStage, Stepper,
};
use crate::blocks::BlockError;
use crate::diagram::events::{Closing, KnownEvent, Schedule};
use crate::diagram::freeze::{AllActive, ClockStep, FreezeOverlay};
use crate::diagram::{CompiledDiagram, NumericSnapshot};

const MAX_SOLVES: usize = 64;
const LOCALIZATION_TOLERANCE: f64 = 1e-9;

struct Endpoint {
    time: f64,
    clocks: Option<ClockStep>,
    forced: bool,
    event: Option<KnownEvent>,
}

impl Endpoint {
    fn earlier_than(&self, previous: &Self) -> bool {
        self.time < previous.time
            || self
                .clocks
                .as_ref()
                .zip(previous.clocks.as_ref())
                .is_some_and(|(current, previous)| current.earlier_than(previous))
    }
}

struct Trial {
    endpoint: Endpoint,
    state: Vec<f64>,
    error: f64,
}

struct Search<'a> {
    diagram: &'a CompiledDiagram,
    stepper: &'a dyn Stepper,
    start: f64,
    state: &'a [f64],
    overlay: Option<&'a FreezeOverlay>,
    options: Option<AdaptiveOptions>,
    schedule: &'a Schedule,
    solves: &'a mut usize,
}

impl Search<'_> {
    fn endpoint(
        &self,
        end: f64,
        requested: f64,
        forced: bool,
        event: Option<KnownEvent>,
    ) -> Result<Endpoint, BlockError> {
        let elapsed = end - self.start;
        if !elapsed.is_finite() || elapsed <= 0.0 {
            return Err(BlockError::new(
                "event trial needs a finite advancing endpoint",
            ));
        }
        let clocks = self
            .overlay
            .map(|overlay| {
                let mut step = self
                    .diagram
                    .frozen_step(overlay, self.start, end, requested)?;
                if let Some(known) = &event {
                    known.align_clocks(&mut step);
                }
                Ok::<_, BlockError>(step)
            })
            .transpose()?;
        Ok(Endpoint {
            time: end,
            clocks,
            forced,
            event,
        })
    }

    fn propose(&self, requested: f64) -> Result<Endpoint, BlockError> {
        if let Some(known) = self.schedule.next(requested) {
            return self.endpoint(known.end, known.width, true, Some(known));
        }
        let (end, _) = step_endpoint(self.start, requested)?;
        self.endpoint(end, requested, false, None)
    }

    fn solve(&mut self, endpoint: Endpoint) -> Result<Trial, BlockError> {
        if *self.solves >= MAX_SOLVES {
            return Err(
                BlockError::new("event localization exhausted its 64 trial solves")
                    .terminal_trial(),
            );
        }
        *self.solves += 1;
        let end = endpoint.time;
        let elapsed = end - self.start;
        let event = endpoint.event.as_ref();
        let diagram = self.diagram;
        let local = self.overlay.zip(endpoint.clocks.as_ref());
        let (mut state, error) = if let Some(options) = self.options {
            let widths = local.map_or_else(
                || diagram.global_state_widths(elapsed),
                |(overlay, clocks)| diagram.state_widths(overlay, clocks),
            );
            candidate(self.state, &widths, options, |fraction, trial| {
                let time = fraction_time(self.start, end, fraction);
                if let Some((overlay, clocks)) = local {
                    diagram.clocked_derivatives(
                        time,
                        trial,
                        Closing {
                            activity: clocks.fraction(overlay, fraction),
                            event,
                        },
                    )
                } else {
                    diagram.clocked_derivatives(
                        time,
                        trial,
                        Closing {
                            activity: AllActive,
                            event,
                        },
                    )
                }
            })?
        } else {
            let state = if let Some((overlay, clocks)) = local {
                self.stepper.step_with_clocks(
                    &|stage, trial| {
                        diagram.clocked_derivatives(
                            clocks.time(stage),
                            trial,
                            Closing {
                                activity: clocks.activity(overlay, stage),
                                event,
                            },
                        )
                    },
                    self.state,
                    &diagram.state_widths(overlay, clocks),
                )?
            } else {
                self.stepper.step_to(
                    &|time, trial| {
                        diagram.clocked_derivatives(
                            time,
                            trial,
                            Closing {
                                activity: AllActive,
                                event,
                            },
                        )
                    },
                    self.start,
                    self.state,
                    elapsed,
                    end,
                )?
            };
            (state, 0.0)
        };
        if state.len() == self.state.len() {
            if let Some(overlay) = self.overlay {
                diagram.restore_held_states(overlay, self.state, &mut state);
            }
            diagram.restore_dormant_states(self.state, &mut state);
        }
        validate_state("candidate", &state, self.state.len())?;
        Ok(Trial {
            endpoint,
            state,
            error,
        })
    }

    fn crossed(&self, trial: &Trial, relays: &[usize]) -> Result<Vec<bool>, BlockError> {
        let end = trial.endpoint.time;
        let event = trial.endpoint.event.as_ref();
        if let Some((overlay, clocks)) = self.overlay.zip(trial.endpoint.clocks.as_ref()) {
            self.diagram.relay_guards(
                end,
                &trial.state,
                relays,
                Closing {
                    activity: clocks.activity(overlay, ClockStage::Endpoint),
                    event,
                },
            )
        } else {
            self.diagram.relay_guards(
                end,
                &trial.state,
                relays,
                Closing {
                    activity: AllActive,
                    event,
                },
            )
        }
    }

    fn localize(&mut self, mut upper: Trial) -> Result<Trial, BlockError> {
        let relays = self.diagram.relay_indices();
        if relays.is_empty() {
            return Ok(upper);
        }
        let started = if let Some(overlay) = self.overlay {
            self.diagram
                .relay_guards(self.start, self.state, relays, overlay)?
        } else {
            self.diagram
                .relay_guards(self.start, self.state, relays, AllActive)?
        };
        let bracketed: Vec<_> = relays
            .iter()
            .copied()
            .zip(started)
            .zip(self.crossed(&upper, relays)?)
            .filter_map(|((index, start), end)| (!start && end).then_some(index))
            .collect();
        if bracketed.is_empty() {
            return Ok(upper);
        }

        let mut lower = self.start;
        while upper.endpoint.time - lower > LOCALIZATION_TOLERANCE {
            let mid = fraction_time(lower, upper.endpoint.time, 0.5);
            if mid == lower || mid == upper.endpoint.time {
                break;
            }
            let width = mid - self.start;
            let event = self.schedule.at_endpoint(mid, width, width);
            let endpoint = self.endpoint(mid, width, true, event)?;
            let trial = self.solve(endpoint)?;
            if self
                .crossed(&trial, &bracketed)?
                .into_iter()
                .any(|crossed| crossed)
            {
                upper = trial;
            } else {
                lower = mid;
            }
        }
        upper.endpoint.forced = true;
        Ok(upper)
    }
}

pub(crate) fn advance_events(
    diagram: &mut CompiledDiagram,
    stepper: &dyn Stepper,
    start: f64,
    state: &[f64],
    nominal: f64,
    overlay: Option<&mut FreezeOverlay>,
    mut adaptive: Option<&mut AdaptiveState>,
) -> Result<(f64, Vec<f64>, NumericSnapshot), BlockError> {
    validate_state("current", state, diagram.initial_state().len())?;
    if let Some(clocks) = overlay.as_deref() {
        diagram.check_local_sample_starts(start, clocks)?;
    } else {
        diagram.check_sample_start(start)?;
    }
    let schedule = diagram.event_schedule(start, overlay.as_deref());
    let options = adaptive
        .as_deref()
        .map(|adaptive| adaptive.status().options);
    let mut proposal = adaptive.as_deref().map_or(nominal, AdaptiveState::proposal);
    let (floor, cap) = if let Some(options) = options {
        let floor = options.min_step.max(overlay.as_deref().map_or_else(
            || clock_floor(start),
            |clocks| clocks.adaptive_clock_floor(start),
        ));
        let cap = options
            .max_step
            .min(diagram.adaptive_delay_cap(overlay.as_deref()));
        if floor > cap {
            return Err(BlockError::new(format!(
                "adaptive step cannot advance all active clocks at time {start} within cap {cap}"
            )));
        }
        (floor, cap)
    } else {
        diagram.check_delay_step(nominal)?;
        (nominal, nominal)
    };

    let mut previous: Option<Endpoint> = None;
    let mut last = None::<Rejection>;
    let mut solves = 0;
    for attempt in 0..MAX_ATTEMPTS {
        let mut requested = proposal.clamp(floor, cap);
        let mut search = Search {
            diagram,
            stepper,
            start,
            state,
            overlay: overlay.as_deref(),
            options,
            schedule: &schedule,
            solves: &mut solves,
        };
        let mut endpoint = match search.propose(requested) {
            Ok(endpoint) => endpoint,
            Err(error) if adaptive.is_some() && requested > floor => {
                adaptive.as_deref_mut().unwrap().reject();
                last = Some(Rejection::Numerical(error));
                proposal = requested * 0.5;
                continue;
            }
            Err(error) => return Err(error),
        };
        if let Some(previous) = &previous {
            if !endpoint.earlier_than(previous) && requested > floor {
                requested = floor;
                endpoint = search.propose(requested)?;
            }
            if !endpoint.earlier_than(previous) {
                return Err(last.expect("an earlier attempt was rejected").at_floor(
                    start,
                    floor,
                    options.unwrap().min_step,
                ));
            }
        }

        let previous_proposal = Endpoint {
            time: endpoint.time,
            clocks: endpoint.clocks.clone(),
            forced: endpoint.forced,
            event: None,
        };
        let trial = search
            .solve(endpoint)
            .and_then(|trial| search.localize(trial));
        let (failure, factor, forced_width) = match trial {
            Ok(trial) if trial.error > 1.0 => (
                Rejection::Tolerance(trial.error),
                growth(trial.error),
                trial.endpoint.forced.then_some(trial.endpoint.time - start),
            ),
            Ok(Trial {
                endpoint,
                state,
                error,
            }) => {
                let end = endpoint.time;
                let accepted = if let Some((overlay, clocks)) =
                    overlay.as_deref().zip(endpoint.clocks.as_ref())
                {
                    diagram.commit_with_activity(
                        end,
                        &state,
                        false,
                        clocks.activity(overlay, ClockStage::Endpoint),
                    )
                } else {
                    diagram.commit(end, &state, false)
                };
                match accepted {
                    Ok(snapshot) => {
                        if let Some((overlay, clocks)) = overlay.zip(endpoint.clocks) {
                            overlay.accept(clocks);
                        }
                        if let Some(adaptive) = adaptive {
                            adaptive.record_event_step(
                                if endpoint.forced {
                                    end - start
                                } else {
                                    requested
                                },
                                end - start,
                                error,
                                attempt > 0,
                            );
                        }
                        return Ok((end, state, snapshot));
                    }
                    Err(error) if adaptive.is_some() && error.may_retry_trial() => (
                        Rejection::Numerical(error),
                        0.5,
                        endpoint.forced.then_some(end - start),
                    ),
                    Err(error) => return Err(error),
                }
            }
            Err(error) if adaptive.is_some() && error.may_retry_trial() => {
                (Rejection::Numerical(error), 0.5, None)
            }
            Err(error) => return Err(error),
        };
        let adaptive = adaptive.as_deref_mut().expect("only adaptive trials retry");
        adaptive.reject();
        if let Some(width) = forced_width.filter(|width| *width <= floor) {
            return Err(failure.cause().in_context(format_args!(
                "event fragment {width} s failed adaptive integration"
            )));
        }
        if requested == floor {
            return Err(failure.at_floor(start, floor, options.unwrap().min_step));
        }
        previous = Some(previous_proposal);
        last = Some(failure);
        proposal = forced_width.unwrap_or(requested) * factor;
    }
    Err(last
        .expect("at least one rejection")
        .cause()
        .in_context("adaptive retry limit reached after 16 attempts"))
}
