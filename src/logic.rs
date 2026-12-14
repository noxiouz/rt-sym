use std::fmt;

#[derive(Debug, Clone, Copy)]
pub(crate) enum BinaryGate {
    And,
    Or,
}

#[derive(Debug)]
pub(crate) struct InvalidBoolean {
    port: &'static str,
    value: f64,
}

impl fmt::Display for InvalidBoolean {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "Boolean input {:?} requires 0 or 1, received {}",
            self.port, self.value
        )
    }
}

pub(crate) fn boolean(port: &'static str, value: f64) -> Result<bool, InvalidBoolean> {
    match value {
        0.0 => Ok(false),
        1.0 => Ok(true),
        _ => Err(InvalidBoolean { port, value }),
    }
}

fn scalar(value: bool) -> f64 {
    f64::from(u8::from(value))
}

impl BinaryGate {
    pub(crate) fn evaluate(self, a: f64, b: f64) -> Result<f64, InvalidBoolean> {
        let a = boolean("a", a)?;
        let b = boolean("b", b)?;
        Ok(scalar(match self {
            Self::And => a && b,
            Self::Or => a || b,
        }))
    }
}

pub(crate) fn not(input: f64) -> Result<f64, InvalidBoolean> {
    Ok(scalar(!boolean("u", input)?))
}

pub(crate) fn select(control: f64, off: f64, on: f64) -> Result<f64, InvalidBoolean> {
    Ok(if boolean("control", control)? {
        on
    } else {
        off
    })
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Relation {
    Less,
    LessEqual,
    Equal,
    NotEqual,
    GreaterEqual,
    Greater,
}

impl Relation {
    pub(crate) fn from_code(code: f64) -> Option<Self> {
        Some(match code {
            0.0 => Self::Less,
            1.0 => Self::LessEqual,
            2.0 => Self::Equal,
            3.0 => Self::NotEqual,
            4.0 => Self::GreaterEqual,
            5.0 => Self::Greater,
            _ => return None,
        })
    }

    pub(crate) fn evaluate(self, a: f64, b: f64) -> f64 {
        scalar(match self {
            Self::Less => a < b,
            Self::LessEqual => a <= b,
            Self::Equal => a == b,
            Self::NotEqual => a != b,
            Self::GreaterEqual => a >= b,
            Self::Greater => a > b,
        })
    }
}
