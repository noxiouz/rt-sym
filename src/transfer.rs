//! Controllable companion realization of the effective scalar coefficients.

use crate::blocks::{finite_result, value, BlockError, Evaluation, Values};

#[derive(Debug)]
pub(crate) struct TransferFunction {
    pub(crate) states: Vec<String>,
    pub(crate) direct: f64,
    output: Vec<f64>,
    feedback: Vec<f64>,
}

#[derive(Clone, Copy)]
pub(crate) enum LinearOperand<'a> {
    Input,
    State(&'a str),
}

pub(crate) type Term<'a> = (f64, LinearOperand<'a>);

impl TransferFunction {
    pub(crate) fn realize(parameters: &Values) -> Result<Self, BlockError> {
        let (denominator, numerator) = coefficients(parameters)?;
        let order = denominator.len() - 1;
        let leading = denominator[order];
        if leading == 0.0 {
            return Err(BlockError::new(format!(
                "leading denominator coefficient a{order} must be nonzero"
            )));
        }
        if let Some((index, _)) = numerator
            .iter()
            .enumerate()
            .rev()
            .find(|&(index, value)| index > order && *value != 0.0)
        {
            return Err(BlockError::new(format!(
                "numerator degree {index} exceeds denominator degree {order} (b{index})"
            )));
        }

        let normalize = |prefix: char, index, coefficient| {
            let normalized: f64 = coefficient / leading;
            if !normalized.is_finite() || (coefficient != 0.0 && normalized == 0.0) {
                return Err(BlockError::new(format!(
                    "normalized coefficient {prefix}{index} ({prefix}{index} / a{order}) is out of range"
                )));
            }
            Ok(normalized)
        };
        let direct = normalize('b', order, numerator.get(order).copied().unwrap_or(0.0))?;
        let mut output = Vec::with_capacity(order);
        let mut feedback = Vec::with_capacity(order);
        for (index, &coefficient) in denominator[..order].iter().enumerate() {
            let alpha = normalize('a', index, coefficient)?;
            let beta = normalize('b', index, numerator.get(index).copied().unwrap_or(0.0))?;
            let residual = (-direct).mul_add(alpha, beta);
            if !residual.is_finite() {
                return Err(BlockError::new(format!(
                    "output coefficient for x{index} (normalized b{index} minus D times normalized a{index}) is out of range"
                )));
            }
            if residual == 0.0 && residual_underflows(direct, alpha, beta) {
                return Err(BlockError::new(format!(
                    "output coefficient for x{index} (normalized b{index} minus D times normalized a{index}) underflows to zero"
                )));
            }
            output.push(residual);
            feedback.push(-alpha);
        }
        Ok(Self {
            states: (0..order).map(|index| format!("x{index}")).collect(),
            direct,
            output,
            feedback,
        })
    }

    pub(crate) fn check_states(&self, defaults: &Values) -> Result<(), BlockError> {
        if defaults.len() != self.states.len()
            || self.states.iter().any(|name| !defaults.contains_key(name))
        {
            let expected = self.states.last().map_or_else(
                || "no continuous states".into(),
                |last| format!("continuous states x0 through {last}"),
            );
            return Err(BlockError::new(format!(
                "transfer_function requires {expected}"
            )));
        }
        Ok(())
    }

    fn state_terms<'a>(&'a self, coefficients: &'a [f64]) -> impl Iterator<Item = Term<'a>> {
        coefficients
            .iter()
            .zip(&self.states)
            .map(|(&coefficient, state)| (coefficient, LinearOperand::State(state.as_str())))
            .filter(|(coefficient, _)| *coefficient != 0.0)
    }

    pub(crate) fn output_terms(&self) -> impl Iterator<Item = Term<'_>> {
        (self.direct != 0.0)
            .then_some((self.direct, LinearOperand::Input))
            .into_iter()
            .chain(self.state_terms(&self.output))
    }

    pub(crate) fn derivative_terms(
        &self,
        state: &str,
    ) -> Result<impl Iterator<Item = Term<'_>>, BlockError> {
        let next = exponent(state, 'x')
            .filter(|&index| index < self.states.len())
            .ok_or_else(|| BlockError::new(format!("unknown continuous state {state:?}")))?
            + 1;
        let (first, feedback) = match self.states.get(next) {
            Some(next) => (LinearOperand::State(next.as_str()), &[][..]),
            None => (LinearOperand::Input, self.feedback.as_slice()),
        };
        Ok(std::iter::once((1.0, first)).chain(self.state_terms(feedback)))
    }
}

fn residual_underflows(direct: f64, alpha: f64, beta: f64) -> bool {
    if direct == 0.0 || alpha == 0.0 {
        return false;
    }
    if beta == 0.0 {
        return true;
    }
    // A product near a beta of magnitude at least 1 has at most 106 bits
    // of precision, too coarse for a nonzero residual to round to zero.
    if beta.abs() >= 1.0 {
        return false;
    }
    // A product that rounds to beta has magnitude at least 2^-1075.
    // Its smallest bit is at least 2^-1180, and beta lies on the 2^-1074
    // grid. Scaling by 2^128 keeps any nonzero difference from rounding to zero.
    // Both beta and the smaller factor have magnitude below 1, so the
    // scaling is exact and stays finite.
    const SCALE: f64 = f64::from_bits((1023 + 128) << 52);
    if direct.abs() < alpha.abs() {
        (-(direct * SCALE)).mul_add(alpha, beta * SCALE) != 0.0
    } else {
        (-direct).mul_add(alpha * SCALE, beta * SCALE) != 0.0
    }
}

pub(crate) fn evaluate_terms<'a>(
    terms: impl Iterator<Item = Term<'a>>,
    values: &Evaluation<'_>,
) -> Result<f64, BlockError> {
    let mut sum = 0.0;
    for (coefficient, operand) in terms {
        let number = match operand {
            LinearOperand::Input => value(values.inputs, "input", "u")?,
            LinearOperand::State(name) => value(values.state, "state", name)?,
        };
        sum += coefficient * number;
    }
    finite_result(sum)
}

fn exponent(name: &str, prefix: char) -> Option<usize> {
    let suffix = name.strip_prefix(prefix)?;
    if suffix.is_empty()
        || (suffix.len() > 1 && suffix.starts_with('0'))
        || !suffix.bytes().all(|digit| digit.is_ascii_digit())
    {
        return None;
    }
    suffix.parse().ok()
}

fn coefficients(parameters: &Values) -> Result<(Vec<f64>, Vec<f64>), BlockError> {
    let a_count = parameters
        .keys()
        .filter(|name| name.starts_with('a'))
        .count();
    let b_count = parameters
        .keys()
        .filter(|name| name.starts_with('b'))
        .count();
    let mut a = vec![0.0; a_count];
    let mut b = vec![0.0; b_count];
    for (name, &value) in parameters {
        let slot = exponent(name, 'a')
            .and_then(|index| a.get_mut(index))
            .or_else(|| exponent(name, 'b').and_then(|index| b.get_mut(index)))
            .ok_or_else(|| {
                BlockError::new(format!(
                    "invalid coefficient {name:?}; contiguous a0, a1, … and b0, b1, … are required"
                ))
            })?;
        *slot = value;
    }
    if a.is_empty() || b.is_empty() {
        return Err(BlockError::new(
            "numerator and denominator must both contain coefficients",
        ));
    }
    Ok((a, b))
}
