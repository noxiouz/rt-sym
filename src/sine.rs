//! Stateless Sine arithmetic shared by both Rust evaluators and native export.

use std::fmt;

#[derive(Debug)]
pub(crate) enum SineError {
    CycleProduct,
    Output,
}

impl fmt::Display for SineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::CycleProduct => "non-finite sine cycle product",
            Self::Output => "non-finite block output",
        })
    }
}

pub(crate) fn evaluate(
    time: f64,
    amplitude: f64,
    frequency: f64,
    phase: f64,
    offset: f64,
) -> Result<f64, SineError> {
    if amplitude == 0.0 {
        return Ok(offset);
    }
    let cycles = frequency * time;
    if !cycles.is_finite() {
        return Err(SineError::CycleProduct);
    }
    let fraction = cycles % 1.0;
    let wave = if fraction == 0.0 {
        phase.sin()
    } else {
        let (sine, cosine) = (std::f64::consts::TAU * fraction).sin_cos();
        let (phase_sine, phase_cosine) = phase.sin_cos();
        (phase_sine * cosine + phase_cosine * sine).clamp(-1.0, 1.0)
    };
    let output = offset + amplitude * wave;
    if output.is_finite() {
        Ok(output)
    } else {
        Err(SineError::Output)
    }
}
