use crate::logic::{boolean, InvalidBoolean};
use std::fmt;

#[derive(Debug, Clone, Copy)]
pub(crate) enum Kind {
    Relay,
    Latch,
    Timer,
}

impl Kind {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Relay => "hysteresis_relay",
            Self::Latch => "sr_latch",
            Self::Timer => "on_delay_timer",
        }
    }

    pub(crate) fn inputs(self) -> &'static [&'static str] {
        match self {
            Self::Relay | Self::Timer => &["u"],
            Self::Latch => &["set", "reset"],
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Rule {
    Relay {
        lower: f64,
        upper: f64,
        initial: bool,
    },
    Latch {
        initial: bool,
    },
    Timer {
        duration: f64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mode {
    Off,
    On,
    Armed { deadline: f64 },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Memory {
    pub(crate) time: f64,
    mode: Mode,
}

#[derive(Debug)]
pub(crate) enum TransitionError {
    Boolean(InvalidBoolean),
    EarlierTime { time: f64, accepted: f64 },
    Deadline { time: f64, duration: f64 },
}

impl fmt::Display for TransitionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Boolean(error) => error.fmt(f),
            Self::EarlierTime { time, accepted } =>
                write!(f, "control time {time} precedes the last accepted time {accepted}. Restart to use an earlier time"),
            Self::Deadline { time, duration } =>
                write!(f, "cannot arm on-delay timer at {time} s for {duration} s: deadline must be finite and strictly later"),
        }
    }
}

impl From<InvalidBoolean> for TransitionError {
    fn from(error: InvalidBoolean) -> Self {
        Self::Boolean(error)
    }
}

impl Memory {
    pub(crate) fn mode(self) -> Mode {
        self.mode
    }

    pub(crate) fn needs_sample(previous: Option<Self>, time: f64) -> Result<bool, TransitionError> {
        match previous {
            Some(sample) if time < sample.time => Err(TransitionError::EarlierTime {
                time,
                accepted: sample.time,
            }),
            Some(sample) if time == sample.time => Ok(false),
            _ => Ok(true),
        }
    }

    pub(crate) fn output(self) -> f64 {
        f64::from(u8::from(matches!(self.mode, Mode::On)))
    }
}

impl Rule {
    pub(crate) fn kind(self) -> Kind {
        match self {
            Self::Relay { .. } => Kind::Relay,
            Self::Latch { .. } => Kind::Latch,
            Self::Timer { .. } => Kind::Timer,
        }
    }

    pub(crate) fn initial(self) -> Mode {
        match self {
            Self::Relay { initial: true, .. } | Self::Latch { initial: true } => Mode::On,
            _ => Mode::Off,
        }
    }

    pub(crate) fn initial_output(self) -> f64 {
        f64::from(u8::from(matches!(self.initial(), Mode::On)))
    }

    pub(crate) fn crossed(self, memory: Option<Memory>, input: f64) -> bool {
        let Self::Relay { lower, upper, .. } = self else {
            return false;
        };
        if memory.map_or_else(|| self.initial_output(), Memory::output) == 1.0 {
            input <= lower
        } else {
            input >= upper
        }
    }

    pub(crate) fn deadline(self, memory: Option<Memory>) -> Option<f64> {
        match (self, memory?.mode) {
            (Self::Timer { .. }, Mode::Armed { deadline }) => Some(deadline),
            _ => None,
        }
    }

    pub(crate) fn transition(
        self,
        previous: Option<Memory>,
        time: f64,
        [first, second]: [f64; 2],
    ) -> Result<Memory, TransitionError> {
        let prior = previous.map_or_else(|| self.initial(), |sample| sample.mode);
        let mode = match self {
            Self::Relay { upper, .. } if first >= upper => Mode::On,
            Self::Relay { lower, .. } if first <= lower => Mode::Off,
            Self::Relay { .. } => prior,
            Self::Latch { .. } => {
                let set = boolean("set", first)?;
                let reset = boolean("reset", second)?;
                if reset {
                    Mode::Off
                } else if set {
                    Mode::On
                } else {
                    prior
                }
            }
            Self::Timer { duration } => {
                if !boolean("u", first)? {
                    Mode::Off
                } else {
                    match prior {
                        Mode::Off => {
                            let deadline = time + duration;
                            if !deadline.is_finite() || deadline <= time {
                                return Err(TransitionError::Deadline { time, duration });
                            }
                            Mode::Armed { deadline }
                        }
                        Mode::Armed { deadline } if time >= deadline => Mode::On,
                        _ => prior,
                    }
                }
            }
        };
        Ok(Memory { time, mode })
    }
}
