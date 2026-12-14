#[derive(Debug, Clone, Copy)]
pub(crate) enum Function {
    Sin,
    Sqrt,
    Abs,
    Min,
    Max,
    Exp,
    Pow,
}

impl Function {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Sin => "sin",
            Self::Sqrt => "sqrt",
            Self::Abs => "abs",
            Self::Min => "min",
            Self::Max => "max",
            Self::Exp => "exp",
            Self::Pow => "pow",
        }
    }

    pub(crate) fn from_name(name: &str) -> Option<Self> {
        [
            Self::Sin,
            Self::Sqrt,
            Self::Abs,
            Self::Min,
            Self::Max,
            Self::Exp,
            Self::Pow,
        ]
        .into_iter()
        .find(|function| function.name() == name)
    }

    pub(crate) fn arity(self) -> usize {
        match self {
            Self::Min | Self::Max | Self::Pow => 2,
            _ => 1,
        }
    }

    // A unary call uses only its first operand. All operands have already
    // passed the equation evaluator's finite-value checks.
    pub(crate) fn apply(self, left: f64, right: f64) -> Result<f64, &'static str> {
        let result = match self {
            Self::Sin | Self::Sqrt if left == 0.0 => left,
            Self::Sin => left.sin(),
            Self::Sqrt if left < 0.0 => return Err("expected a nonnegative argument"),
            Self::Sqrt => left.sqrt(),
            Self::Abs => left.abs(),
            // Select the sign explicitly when the ordinary comparison is equal.
            Self::Min if left == 0.0 && right == 0.0 => {
                f64::from_bits(left.to_bits() | right.to_bits())
            }
            Self::Max if left == 0.0 && right == 0.0 => {
                f64::from_bits(left.to_bits() & right.to_bits())
            }
            Self::Min => left.min(right),
            Self::Max => left.max(right),
            Self::Exp => left.exp(),
            Self::Pow if right == 0.0 => 1.0,
            Self::Pow if left == 0.0 && right < 0.0 => {
                return Err("a zero base requires a nonnegative exponent");
            }
            Self::Pow if left < 0.0 && right.fract() != 0.0 => {
                return Err("a negative base requires an integer exponent");
            }
            Self::Pow => left.powf(right),
        };
        if result.is_finite() {
            Ok(result)
        } else {
            Err("non-finite result")
        }
    }
}
