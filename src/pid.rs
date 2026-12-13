//! Filtered PID arithmetic shared by named, compiled and native evaluation.

pub(crate) struct Gains {
    pub(crate) kp: f64,
    pub(crate) ki: f64,
    pub(crate) kd: f64,
    pub(crate) tau: f64,
}

impl Gains {
    pub(crate) fn output<E>(
        self,
        input: f64,
        integral: impl FnOnce() -> Result<f64, E>,
        filter: impl FnOnce() -> Result<f64, E>,
    ) -> Result<f64, E> {
        let proportional = self.kp * input;
        let pi = if self.ki == 0.0 {
            proportional
        } else {
            proportional + self.ki * integral()?
        };
        if self.kd == 0.0 {
            Ok(pi)
        } else {
            Ok(pi + self.kd * filtered_error(input, filter()?, self.tau))
        }
    }
}

pub(crate) fn integral_rate(input: f64, ki: f64) -> f64 {
    if ki == 0.0 {
        0.0
    } else {
        input
    }
}

pub(crate) fn filter_rate<E>(
    input: f64,
    kd: f64,
    tau: f64,
    filter: impl FnOnce() -> Result<f64, E>,
) -> Result<f64, E> {
    if kd == 0.0 {
        Ok(0.0)
    } else {
        Ok(filtered_error(input, filter()?, tau))
    }
}

fn filtered_error(input: f64, filter: f64, tau: f64) -> f64 {
    (input - filter) / tau
}
