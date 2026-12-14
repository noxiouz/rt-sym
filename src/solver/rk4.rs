//! Classical RK4 arithmetic shared with generated native models.

use std::fmt;

pub(super) enum Invalid {
    RateCount {
        stage: u8,
        expected: usize,
        actual: usize,
    },
    Rate {
        stage: u8,
        slot: usize,
    },
    TrialState {
        stage: u8,
        slot: usize,
    },
    Candidate {
        slot: usize,
    },
}

impl fmt::Display for Invalid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::RateCount {
                stage,
                expected,
                actual,
            } => {
                write!(
                    f,
                    "RK4 stage {stage}: expected {expected} derivatives, received {actual}"
                )
            }
            Self::Rate { stage, slot } => {
                write!(f, "RK4 stage {stage}: non-finite derivative at slot {slot}")
            }
            Self::TrialState { stage, slot } => write!(
                f,
                "RK4 stage {stage}: non-finite trial state at slot {slot}"
            ),
            Self::Candidate { slot } => {
                write!(f, "non-finite candidate state value at slot {slot}")
            }
        }
    }
}

pub(super) fn candidate<E>(
    time: f64,
    endpoint: f64,
    elapsed: f64,
    state: &[f64],
    mut evaluate: impl FnMut(f64, &[f64]) -> Result<Vec<f64>, E>,
    invalid: impl Fn(Invalid) -> E,
) -> Result<Vec<f64>, E> {
    let midpoint = time + elapsed / 2.0;
    let times = [time, midpoint, midpoint, endpoint];
    candidate_with_widths(
        state,
        |stage, trial| evaluate(times[usize::from(stage) - 1], trial),
        |_| elapsed,
        invalid,
    )
}

pub(super) fn candidate_with_widths<E>(
    state: &[f64],
    mut evaluate: impl FnMut(u8, &[f64]) -> Result<Vec<f64>, E>,
    width: impl Fn(usize) -> f64,
    invalid: impl Fn(Invalid) -> E,
) -> Result<Vec<f64>, E> {
    let mut rates = |stage, trial: &[f64]| {
        let result = evaluate(stage, trial)?;
        if result.len() != state.len() {
            return Err(invalid(Invalid::RateCount {
                stage,
                expected: state.len(),
                actual: result.len(),
            }));
        }
        if let Some(slot) = result.iter().position(|rate| !rate.is_finite()) {
            return Err(invalid(Invalid::Rate { stage, slot }));
        }
        Ok(result)
    };
    let prepare = |stage, fraction: f64, rates: &[f64], trial: &mut [f64]| {
        for (slot, ((value, rate), target)) in state.iter().zip(rates).zip(trial).enumerate() {
            let elapsed = width(slot) * fraction;
            let proposed = value + elapsed * rate;
            if !proposed.is_finite() {
                return Err(invalid(Invalid::TrialState { stage, slot }));
            }
            *target = proposed;
        }
        Ok(())
    };
    let k1 = rates(1, state)?;
    let mut trial = vec![0.0; state.len()];
    prepare(2, 0.5, &k1, &mut trial)?;
    let k2 = rates(2, &trial)?;
    prepare(3, 0.5, &k2, &mut trial)?;
    let k3 = rates(3, &trial)?;
    prepare(4, 1.0, &k3, &mut trial)?;
    let k4 = rates(4, &trial)?;
    for slot in 0..state.len() {
        let weighted = k1[slot] + 2.0 * k2[slot] + 2.0 * k3[slot] + k4[slot];
        trial[slot] = state[slot] + width(slot) * weighted / 6.0;
        if !trial[slot].is_finite() {
            return Err(invalid(Invalid::Candidate { slot }));
        }
    }
    Ok(trial)
}
