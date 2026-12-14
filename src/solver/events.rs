use super::adaptive::{candidate, growth, Rejection, MAX_ATTEMPTS};
use super::{
    clock_floor, fraction_time, step_endpoint, validate_state, AdaptiveOptions, AdaptiveState,
    ClockStage, Stepper,
};
use crate::blocks::BlockError;
use crate::diagram::events::{Closing, KnownEvent, Schedule, SignalGuard};
use crate::diagram::freeze::{Activity, AllActive, ClockStep, FreezeOverlay};
use crate::diagram::{CompiledDiagram, NumericSnapshot, PreparedEndpoint};
use crate::experiment::ExperimentWrite;

const MAX_SOLVES: usize = 64;
const LOCALIZATION_TOLERANCE: f64 = 1e-9;

#[derive(Clone, Copy, Default)]
pub(crate) enum StepLimit<'a> {
    #[default]
    None,
    Time(f64),
    Signal(&'a SignalGuard),
}

pub(crate) struct StepRequest<'a> {
    pub nominal: f64,
    pub limit: StepLimit<'a>,
    pub writes: &'a [ExperimentWrite],
}

pub(crate) struct EventStep {
    pub time: f64,
    pub state: Vec<f64>,
    pub snapshot: NumericSnapshot,
    pub experiment_previous: Option<Vec<f64>>,
}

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
    limit: StepLimit<'a>,
    time_cap: Option<f64>,
    solves: &'a mut usize,
}

impl<'a> Search<'a> {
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
            .transpose()
            .map_err(|error| error.with_attempted_time(end))?;
        Ok(Endpoint {
            time: end,
            clocks,
            forced,
            event,
        })
    }

    fn propose(&self, requested: f64) -> Result<Endpoint, BlockError> {
        let known = self.schedule.next(requested);
        if let Some(time) = self.time_cap {
            if let Some(width) = self.schedule.time_limit(time, requested) {
                if known.as_ref().is_none_or(|event| time < event.end) {
                    let event = self.schedule.at_endpoint(time, width, requested);
                    return self.endpoint(time, width, true, event);
                }
            }
        }
        if let Some(known) = known {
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
        .map_err(|error| error.with_attempted_time(end))
    }

    fn relay_bracket(&self, nominal: &Trial) -> Result<Vec<usize>, BlockError> {
        let relays = self.diagram.relay_indices();
        if relays.is_empty() {
            return Ok(Vec::new());
        }
        let started = if let Some(overlay) = self.overlay {
            self.diagram
                .relay_guards(self.start, self.state, relays, overlay)?
        } else {
            self.diagram
                .relay_guards(self.start, self.state, relays, AllActive)?
        };
        Ok(relays
            .iter()
            .copied()
            .zip(started)
            .zip(self.crossed(nominal, relays)?)
            .filter_map(|((index, start), end)| (!start && end).then_some(index))
            .collect())
    }

    fn signal_crossed(&self, trial: &Trial, guard: &SignalGuard) -> Result<bool, BlockError> {
        let end = trial.endpoint.time;
        let event = trial.endpoint.event.as_ref();
        if let Some((overlay, clocks)) = self.overlay.zip(trial.endpoint.clocks.as_ref()) {
            self.diagram.trial_guard(
                end,
                &trial.state,
                guard,
                Closing {
                    activity: clocks.activity(overlay, ClockStage::Endpoint),
                    event,
                },
            )
        } else {
            self.diagram.trial_guard(
                end,
                &trial.state,
                guard,
                Closing {
                    activity: AllActive,
                    event,
                },
            )
        }
        .map_err(|error| error.with_attempted_time(end))
    }

    fn eligible_condition(&self) -> Result<Option<&'a SignalGuard>, BlockError> {
        let StepLimit::Signal(guard) = self.limit else {
            return Ok(None);
        };
        let started = if let Some(overlay) = self.overlay {
            self.diagram
                .trial_guard(self.start, self.state, guard, overlay)?
        } else {
            self.diagram
                .trial_guard(self.start, self.state, guard, AllActive)?
        };
        Ok((!started).then_some(guard))
    }

    fn midpoint(&mut self, low: f64, high: f64) -> Result<Option<Trial>, BlockError> {
        if high - low <= LOCALIZATION_TOLERANCE {
            return Ok(None);
        }
        let mid = fraction_time(low, high, 0.5);
        if mid == low || mid == high {
            return Ok(None);
        }
        let width = mid - self.start;
        let event = self.schedule.at_endpoint(mid, width, width);
        let endpoint = self.endpoint(mid, width, true, event)?;
        self.solve(endpoint)
            .map_err(|error| error.with_attempted_time(mid))
            .map(Some)
    }

    fn relay_hit(&self, trial: &Trial, relays: &[usize]) -> Result<bool, BlockError> {
        Ok(!relays.is_empty() && self.crossed(trial, relays)?.into_iter().any(|hit| hit))
    }

    fn localize(
        &mut self,
        mut nominal: Trial,
    ) -> Result<(Trial, Option<PreparedEndpoint>), BlockError> {
        let relays = self.relay_bracket(&nominal)?;
        let condition = self.eligible_condition()?;
        if relays.is_empty()
            && !condition
                .map(|guard| self.signal_crossed(&nominal, guard))
                .transpose()?
                .unwrap_or(false)
        {
            return Ok((nominal, None));
        }

        let mut low = self.start;
        let mut high = nominal.endpoint.time;
        let mut high_relay = !relays.is_empty();
        nominal.endpoint.forced |= high_relay;
        let mut earliest = None;
        let mut relay_low = low;
        let mut relay_high = None;
        // Integrate each midpoint once for both predicates. Save the relay bracket
        // separately in case the condition alone cannot survive endpoint settlement.
        while let Some(trial) = self.midpoint(low, high)? {
            let relay = self.relay_hit(&trial, &relays)?;
            let condition = condition
                .map(|guard| self.signal_crossed(&trial, guard))
                .transpose()?
                .unwrap_or(false);
            if relay {
                // An earlier positive probe can supersede a later false one on
                // a nonmonotone trajectory. The joint lower bound is still false.
                relay_low = low;
            } else {
                relay_low = relay_low.max(trial.endpoint.time);
            }
            if relay || condition {
                if high_relay && !relay {
                    relay_high = earliest.take();
                }
                high = trial.endpoint.time;
                high_relay = relay;
                earliest = Some(trial);
            } else {
                low = trial.endpoint.time;
            }
        }
        let Some(candidate) = earliest else {
            return Ok((nominal, None));
        };
        if high_relay || candidate.endpoint.event.is_some() || candidate.error > 1.0 {
            return Ok((candidate, None));
        }

        let guard = condition.expect("a condition-only candidate has a bracket");
        let end = candidate.endpoint.time;
        let prepared =
            if let Some((overlay, clocks)) = self.overlay.zip(candidate.endpoint.clocks.as_ref()) {
                self.diagram.prepare_endpoint(
                    end,
                    &candidate.state,
                    false,
                    clocks.activity(overlay, ClockStage::Endpoint),
                )
            } else {
                self.diagram
                    .prepare_endpoint(end, &candidate.state, false, AllActive)
            }
            .map_err(|error| error.with_attempted_time(end))?;
        if guard.satisfied(&prepared.snapshot.signals) {
            return Ok((candidate, Some(prepared)));
        }

        if relays.is_empty() {
            return Ok((nominal, None));
        }
        let mut fallback = relay_high.unwrap_or(nominal);
        while let Some(trial) = self.midpoint(relay_low, fallback.endpoint.time)? {
            if self.relay_hit(&trial, &relays)? {
                fallback = trial;
            } else {
                relay_low = trial.endpoint.time;
            }
        }
        Ok((fallback, None))
    }
}

fn accept_boundary(
    diagram: &mut CompiledDiagram,
    end: f64,
    state: &[f64],
    activity: impl Activity,
    frozen: &[Vec<String>],
    prepared: Option<PreparedEndpoint>,
    scheduled: &[ExperimentWrite],
) -> Result<(NumericSnapshot, Option<Vec<f64>>), BlockError> {
    if scheduled.first().is_some_and(|write| write.time == end) {
        let settings: Vec<_> = scheduled
            .iter()
            .map(|write| (&write.target, write.value))
            .collect();
        diagram
            .commit_experiment(&settings, end, state, false, activity, frozen)
            .map(|(snapshot, previous)| (snapshot, Some(previous)))
    } else {
        let snapshot = if let Some(prepared) = prepared {
            diagram.accept_endpoint(end, false, activity, prepared)
        } else {
            diagram.commit_with_activity(end, state, false, activity)
        }?;
        Ok((snapshot, None))
    }
}

pub(crate) fn advance_events(
    diagram: &mut CompiledDiagram,
    stepper: &dyn Stepper,
    start: f64,
    state: &[f64],
    overlay: Option<&mut FreezeOverlay>,
    mut adaptive: Option<&mut AdaptiveState>,
    request: StepRequest<'_>,
) -> Result<EventStep, BlockError> {
    let StepRequest {
        nominal,
        limit,
        writes,
    } = request;
    let experiment_time = writes.first().map(|write| write.time);
    let time_cap = match limit {
        StepLimit::Time(time) => {
            Some(experiment_time.map_or(time, |scheduled| time.min(scheduled)))
        }
        _ => experiment_time,
    };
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
            limit,
            time_cap,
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
            .and_then(|trial| search.localize(trial))
            .map_err(|error| error.with_attempted_time(previous_proposal.time));
        let (failure, factor, forced_width) = match trial {
            Ok((trial, _)) if trial.error > 1.0 => (
                Rejection::Tolerance {
                    ratio: trial.error,
                    end: trial.endpoint.time,
                },
                growth(trial.error),
                trial.endpoint.forced.then_some(trial.endpoint.time - start),
            ),
            Ok((
                Trial {
                    endpoint,
                    state,
                    error,
                },
                prepared,
            )) => {
                let end = endpoint.time;
                let accepted = if let Some((overlay, clocks)) =
                    overlay.as_deref().zip(endpoint.clocks.as_ref())
                {
                    accept_boundary(
                        diagram,
                        end,
                        &state,
                        clocks.activity(overlay, ClockStage::Endpoint),
                        overlay.paths(),
                        prepared,
                        writes,
                    )
                } else {
                    accept_boundary(diagram, end, &state, AllActive, &[], prepared, writes)
                };
                match accepted.map_err(|error| error.with_attempted_time(end)) {
                    Ok((snapshot, experiment_previous)) => {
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
                        return Ok(EventStep {
                            time: end,
                            state,
                            snapshot,
                            experiment_previous,
                        });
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
