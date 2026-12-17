// The interpreter and generated native runtime use the same accepted-input history.

use std::collections::{TryReserveError, VecDeque};
use std::fmt;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum SamplePhase {
    Trial,
    Endpoint,
    Refresh,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct Sample {
    pub(crate) time: f64,
    pub(crate) input: f64,
    pub(crate) output: f64,
}

impl Sample {
    pub(crate) fn unit_delay_output(
        previous: Option<Self>,
        time: f64,
        initial: f64,
        phase: SamplePhase,
    ) -> Result<f64, DelayError> {
        match previous {
            None => Ok(initial),
            Some(sample) if time < sample.time => Err(DelayError::EarlierTime {
                time,
                accepted: sample.time,
            }),
            // k4 and the final endpoint can have the same time. Only the
            // endpoint sees the previous input become the new held output.
            Some(sample) if time == sample.time || phase == SamplePhase::Trial => Ok(sample.output),
            Some(sample) => Ok(sample.input),
        }
    }

    pub(crate) fn capture(previous: Option<Self>, time: f64, input: f64, output: f64) -> Self {
        match previous {
            Some(sample) if time == sample.time => sample,
            _ => Self {
                time,
                input,
                output,
            },
        }
    }
}

#[derive(Debug)]
pub(crate) enum DelayError {
    EarlierTime { time: f64, accepted: f64 },
    FutureInput { time: f64, boundary: f64 },
    MissingBracket { time: f64 },
    NonFiniteInput,
    Reservation(TryReserveError),
}

impl fmt::Display for DelayError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EarlierTime { time, accepted } => {
                write!(
                    f,
                    "delay query time {time} precedes the accepted time {accepted}"
                )
            }
            Self::FutureInput { time, boundary } => {
                write!(
                    f,
                    "delay query time {time} exceeds the causal boundary {boundary}"
                )
            }
            Self::MissingBracket { time } => {
                write!(f, "no accepted delay input brackets time {time}")
            }
            Self::NonFiniteInput => f.write_str("non-finite input \"u\" for transport delay"),
            Self::Reservation(error) => {
                write!(f, "could not reserve transport delay history: {error}")
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct Input {
    time: f64,
    value: f64,
}

#[derive(Debug, Default)]
pub(crate) struct DelayHistory {
    samples: VecDeque<Input>,
    first: Option<Input>,
    accepted_output: f64,
}

pub(crate) fn histories(count: usize) -> Result<Vec<DelayHistory>, DelayError> {
    let mut result = Vec::new();
    result
        .try_reserve_exact(count)
        .map_err(DelayError::Reservation)?;
    result.resize_with(count, DelayHistory::default);
    Ok(result)
}

impl DelayHistory {
    pub(crate) fn checkpoint_bytes(&self) -> Option<usize> {
        self.samples.len().checked_mul(std::mem::size_of::<Input>())
    }

    pub(crate) fn copy_for_checkpoint(&self) -> Result<Self, DelayError> {
        let mut samples = VecDeque::new();
        samples
            .try_reserve_exact(self.samples.len())
            .map_err(DelayError::Reservation)?;
        samples.extend(self.samples.iter().copied());
        Ok(Self {
            samples,
            first: self.first,
            accepted_output: self.accepted_output,
        })
    }

    pub(crate) fn latest_time(&self) -> Option<f64> {
        self.samples.back().map(|sample| sample.time)
    }

    pub(crate) fn output(&self, time: f64, delay: f64, initial: f64) -> Result<f64, DelayError> {
        let Some(last) = self.samples.back() else {
            return Ok(initial);
        };
        if time < last.time {
            return Err(DelayError::EarlierTime {
                time,
                accepted: last.time,
            });
        }
        if time == last.time {
            return Ok(self.accepted_output);
        }
        // Addition defines both boundaries. Subtracting a decimal delay at
        // equality can put the query on either side of the accepted sample.
        let boundary = last.time + delay;
        if time > boundary {
            return Err(DelayError::FutureInput { time, boundary });
        }
        let first = self.first.expect("a seeded history has a first input");
        let delayed_start = first.time + delay;
        if time < delayed_start {
            return Ok(initial);
        }
        if time == delayed_start {
            return Ok(first.value);
        }
        if time == boundary {
            return Ok(last.value);
        }
        let target = time - delay;
        if target == f64::NEG_INFINITY {
            return Ok(initial);
        }
        let target = target.clamp(first.time, last.time);
        let next = self.samples.partition_point(|sample| sample.time < target);
        let right = self
            .samples
            .get(next)
            .ok_or(DelayError::MissingBracket { time: target })?;
        if right.time == target {
            return Ok(right.value);
        }
        let left = next
            .checked_sub(1)
            .and_then(|index| self.samples.get(index))
            .ok_or(DelayError::MissingBracket { time: target })?;
        let span = right.time - left.time;
        let weight = if span.is_finite() {
            (target - left.time) / span
        } else {
            (target * 0.5 - left.time * 0.5) / (right.time * 0.5 - left.time * 0.5)
        };
        let value = if left.value.is_sign_positive() == right.value.is_sign_positive() {
            left.value + (right.value - left.value) * weight
        } else {
            left.value * (1.0 - weight) + right.value * weight
        };
        Ok(value.clamp(left.value.min(right.value), left.value.max(right.value)))
    }

    pub(crate) fn reserve(&mut self, time: f64, input: f64) -> Result<(), DelayError> {
        if let Some(accepted) = self.latest_time() {
            if time < accepted {
                return Err(DelayError::EarlierTime { time, accepted });
            }
            if time == accepted {
                return Ok(());
            }
        }
        if !input.is_finite() {
            return Err(DelayError::NonFiniteInput);
        }
        self.samples.try_reserve(1).map_err(DelayError::Reservation)
    }

    /// Append only after all histories have reserved their candidate capacity.
    pub(crate) fn accept(&mut self, time: f64, input: f64, output: f64, delay: f64) {
        if self.latest_time() == Some(time) {
            return;
        }
        let sample = Input { time, value: input };
        self.first.get_or_insert(sample);
        self.samples.push_back(sample);
        self.accepted_output = output;

        let earliest = time - delay;
        while self
            .samples
            .get(1)
            .is_some_and(|sample| sample.time <= earliest)
        {
            self.samples.pop_front();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn accept(history: &mut DelayHistory, time: f64, input: f64, delay: f64) {
        let output = history.output(time, delay, -1.0).unwrap();
        history.reserve(time, input).unwrap();
        history.accept(time, input, output, delay);
    }

    #[test]
    fn first_delayed_boundary_wins_when_large_delay_rounds_both_boundaries_together() {
        let delay = 2.0_f64.powi(53);
        assert_eq!(1.0 + delay, delay);
        let mut history = DelayHistory::default();
        accept(&mut history, 0.0, 2.0, delay);
        accept(&mut history, 1.0, 3.0, delay);
        assert_eq!(history.output(delay, delay, -1.0).unwrap(), 2.0);
        assert!(history.output(delay + 2.0, delay, -1.0).is_err());
        assert!(history.samples.capacity() < 16);
    }

    #[test]
    fn interpolates_a_finite_midpoint_between_opposite_extremes() {
        let mut history = DelayHistory::default();
        accept(&mut history, 0.0, -f64::MAX, 1.0);
        accept(&mut history, 1.0, f64::MAX, 1.0);
        assert_eq!(history.output(1.5, 1.0, -1.0).unwrap(), 0.0);
    }

    #[test]
    fn prunes_old_history_and_retains_the_immediately_earlier_bracket() {
        for variable_step in [false, true] {
            // Off-grid cutoff requires both the most recent earlier point
            // and its successor at each accepted boundary.
            let delay = 1.0625;
            let mut history = DelayHistory::default();
            let mut time = -5.0;
            accept(&mut history, time, time, delay);
            for index in 0..20_000 {
                let step = if variable_step && index % 3 == 0 {
                    0.25
                } else {
                    0.125
                };
                time += step;
                accept(&mut history, time, time, delay);
                assert!(history.samples.len() <= 10);
                assert!(history.samples.capacity() <= 16);
                if time >= 0.0 {
                    assert!(history.samples[0].time < time - delay);
                    assert!(history.samples[1].time > time - delay);
                    assert!((history.accepted_output - (time - delay)).abs() < 1e-12);
                }
            }
        }
        assert_eq!(histories(0).unwrap().capacity(), 0);
    }
}
