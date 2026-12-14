//! Stateless table evaluation shared by the Rust evaluators and native export.

use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy)]
pub(crate) enum Interpolation {
    Linear,
    Hold,
}

#[derive(Debug)]
pub(crate) struct Table {
    pub knots: Box<[(f64, f64)]>,
    pub interpolation: Interpolation,
}

impl Table {
    pub(crate) fn resolve(parameters: &BTreeMap<String, f64>) -> Result<Self, String> {
        let interpolation = match parameters.get("interpolation").copied() {
            Some(0.0) => Interpolation::Linear,
            Some(1.0) => Interpolation::Hold,
            _ => return Err("sampled_signal interpolation must be 0 (linear) or 1 (hold)".into()),
        };
        let rows = (parameters.len() - 1).div_ceil(2);
        if rows == 0 {
            return Err("sampled_signal requires at least one time/value pair".into());
        }
        for name in parameters
            .keys()
            .filter(|name| name.as_str() != "interpolation")
        {
            let index = name.strip_prefix(['t', 'v']).filter(|index| {
                (*index == "0" || !index.starts_with('0'))
                    && index.bytes().all(|byte| byte.is_ascii_digit())
            });
            if !index
                .and_then(|index| index.parse::<usize>().ok())
                .is_some_and(|index| index < rows)
            {
                return Err(format!(
                    "sampled_signal has unexpected table parameter {name:?}"
                ));
            }
        }
        let mut knots = Vec::<(f64, f64)>::with_capacity(rows);
        for index in 0..rows {
            let get = |prefix| {
                let name = format!("{prefix}{index}");
                parameters.get(&name).copied().ok_or_else(|| {
                    format!(
                        "sampled_signal row {} is missing parameter {name:?}",
                        index + 1
                    )
                })
            };
            let time = get('t')?;
            let value = get('v')?;
            if knots.last().is_some_and(|previous| time <= previous.0) {
                return Err(format!(
                    "sampled_signal row {} (t{index}) must have a strictly increasing time",
                    index + 1
                ));
            }
            knots.push((time, value));
        }
        Ok(Self {
            knots: knots.into_boxed_slice(),
            interpolation,
        })
    }
}

pub(crate) fn evaluate(time: f64, knots: &[(f64, f64)], interpolation: Interpolation) -> f64 {
    match knots.binary_search_by(|(knot, _)| knot.partial_cmp(&time).expect("finite model time")) {
        Ok(index) => knots[index].1,
        Err(0) => knots[0].1,
        Err(index) if index == knots.len() || matches!(interpolation, Interpolation::Hold) => {
            knots[index - 1].1
        }
        Err(index) => {
            let (left, a) = knots[index - 1];
            let (right, b) = knots[index];
            let (left, time, right) = if (right - left).is_finite() {
                (left, time, right)
            } else {
                (left * 0.5, time * 0.5, right * 0.5)
            };
            let since_left = time - left;
            let until_right = right - time;
            // Form the nearer distance directly to retain detail close to either knot.
            let (near, far, distance) = if since_left <= until_right {
                (a, b, since_left)
            } else {
                (b, a, until_right)
            };
            let fraction = distance / (right - left);
            let value = if near.is_sign_negative() == far.is_sign_negative() {
                near + (far - near) * fraction
            } else {
                near * (1.0 - fraction) + far * fraction
            };
            value.clamp(a.min(b), a.max(b))
        }
    }
}

pub(crate) fn evaluate_left(time: f64, knots: &[(f64, f64)], interpolation: Interpolation) -> f64 {
    if matches!(interpolation, Interpolation::Hold) {
        let index = knots.partition_point(|(knot, _)| *knot < time);
        knots[index.saturating_sub(1)].1
    } else {
        evaluate(time, knots, interpolation)
    }
}
