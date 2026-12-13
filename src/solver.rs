//! Replaceable numerical steps over a compiled diagram.

use crate::blocks::BlockError;
use crate::diagram::{CompiledDiagram, NumericSnapshot, Snapshot};

mod rk4;

/// A read-only evaluator for derivatives at a trial time and continuous state.
pub type DerivativeEvaluator<'a> = dyn Fn(f64, &[f64]) -> Result<Vec<f64>, BlockError> + 'a;

/// A stepping algorithm that proposes the continuous state after the realized elapsed time.
pub trait Stepper {
    fn step(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
    ) -> Result<Vec<f64>, BlockError>;

    /// Propose a step with the exact endpoint selected by the caller.
    fn step_to(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
        _endpoint: f64,
    ) -> Result<Vec<f64>, BlockError> {
        self.step(derivatives, time, state, elapsed)
    }
}

/// Fixed-step forward Euler.
#[derive(Debug, Clone, Copy, Default)]
pub struct ForwardEuler;

impl Stepper for ForwardEuler {
    fn step(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
    ) -> Result<Vec<f64>, BlockError> {
        let rates = derivatives(time, state)?;
        if rates.len() != state.len() {
            return Err(BlockError::new(format!(
                "expected {} derivatives, received {}",
                state.len(),
                rates.len()
            )));
        }
        Ok(state
            .iter()
            .zip(rates)
            .map(|(&value, rate)| value + elapsed * rate)
            .collect())
    }
}

/// Classical fixed-step Runge–Kutta with four rate evaluations.
#[derive(Debug, Clone, Copy, Default)]
pub struct RungeKutta4;

impl Stepper for RungeKutta4 {
    fn step(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
    ) -> Result<Vec<f64>, BlockError> {
        let (endpoint, elapsed) = step_endpoint(time, elapsed)?;
        self.step_to(derivatives, time, state, elapsed, endpoint)
    }

    fn step_to(
        &self,
        derivatives: &DerivativeEvaluator<'_>,
        time: f64,
        state: &[f64],
        elapsed: f64,
        endpoint: f64,
    ) -> Result<Vec<f64>, BlockError> {
        if !time.is_finite()
            || !endpoint.is_finite()
            || !elapsed.is_finite()
            || elapsed <= 0.0
            || endpoint - time != elapsed
        {
            return Err(BlockError::new(
                "RK4 requires finite endpoints and their positive elapsed interval",
            ));
        }
        validate_state("current", state, state.len())?;
        rk4::candidate(time, endpoint, elapsed, state, derivatives, |error| {
            BlockError::new(error.to_string())
        })
    }
}

/// An accepted endpoint and the diagram snapshot at that point.
#[derive(Debug)]
pub struct AcceptedStep {
    pub time: f64,
    pub state: Vec<f64>,
    pub snapshot: Snapshot,
}

/// Propose and accept one step, retaining the prior sampled history on failure.
///
/// Initialize the diagram with [CompiledDiagram::restart] at the starting
/// time and state before advancing. Adopt the returned time and state on success.
/// The requested step size selects the floating-point endpoint. The stepper
/// receives the representable elapsed time between the start and that endpoint.
/// With either delay block, the starting time must match the last accepted
/// boundary. The requested step must fit every effective transport delay.
pub fn advance(
    diagram: &mut CompiledDiagram,
    stepper: &dyn Stepper,
    time: f64,
    state: &[f64],
    step_size: f64,
) -> Result<AcceptedStep, BlockError> {
    let (time, state, snapshot) = advance_numeric(diagram, stepper, time, state, step_size)?;
    Ok(AcceptedStep {
        time,
        state,
        snapshot: diagram.named_snapshot(snapshot),
    })
}

pub(crate) fn advance_numeric(
    diagram: &mut CompiledDiagram,
    stepper: &dyn Stepper,
    time: f64,
    state: &[f64],
    step_size: f64,
) -> Result<(f64, Vec<f64>, NumericSnapshot), BlockError> {
    let (end_time, elapsed) = step_endpoint(time, step_size)?;
    diagram.check_delay_step(step_size)?;
    diagram.check_sample_start(time)?;
    let state_len = diagram.initial_state().len();
    validate_state("current", state, state_len)?;
    let candidate = stepper.step_to(
        &|trial_time, trial_state| diagram.derivatives(trial_time, trial_state),
        time,
        state,
        elapsed,
        end_time,
    )?;
    validate_state("candidate", &candidate, state_len)?;
    let snapshot = diagram.commit(end_time, &candidate, false)?;
    Ok((end_time, candidate, snapshot))
}

pub(crate) fn step_endpoint(time: f64, step_size: f64) -> Result<(f64, f64), BlockError> {
    if !time.is_finite() {
        return Err(BlockError::new("step start time must be finite"));
    }
    if !step_size.is_finite() || step_size <= 0.0 {
        return Err(BlockError::new("step size must be finite and positive"));
    }
    let end_time = time + step_size;
    let elapsed = end_time - time;
    if !end_time.is_finite() || !elapsed.is_finite() || elapsed <= 0.0 {
        return Err(BlockError::new(format!(
            "step size {step_size} cannot advance time {time} to a finite later time"
        )));
    }
    Ok((end_time, elapsed))
}

fn validate_state(kind: &str, state: &[f64], expected: usize) -> Result<(), BlockError> {
    if state.len() != expected {
        return Err(BlockError::new(format!(
            "expected {expected} {kind} state values, received {}",
            state.len()
        )));
    }
    if let Some(slot) = state.iter().position(|value| !value.is_finite()) {
        return Err(BlockError::new(format!(
            "non-finite {kind} state value at slot {slot}"
        )));
    }
    Ok(())
}
