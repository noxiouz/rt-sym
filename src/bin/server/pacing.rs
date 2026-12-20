use super::{ApiError, JsonObject, Role, Server};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::Json;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(untagged)]
pub(super) enum Speed {
    #[default]
    Max,
    Rate(f64),
    StepInterval {
        step_interval_ms: u16,
    },
}

impl Speed {
    pub(super) fn is_max(&self) -> bool {
        matches!(self, Self::Max)
    }

    // Rates keep their charge in model seconds. Intervals use wall seconds.
    fn charge(self, width: f64) -> f64 {
        match self {
            Self::Max => 0.0,
            Self::Rate(_) => width,
            Self::StepInterval { step_interval_ms } => f64::from(step_interval_ms) / 1000.0,
        }
    }
}

impl<'de> Deserialize<'de> for Speed {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Interval {
            step_interval_ms: u16,
        }
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Setting {
            Rate(f64),
            Name(String),
            Interval(JsonObject<Interval>),
        }
        // Parse the field separately to report a valid JSON number beyond
        // binary64 range as an invalid setting (422).
        let raw = <&RawValue>::deserialize(deserializer)?;
        match serde_json::from_str(raw.get()) {
            Ok(Setting::Rate(rate)) if (0.01..=10.0).contains(&rate) => Ok(Self::Rate(rate)),
            Ok(Setting::Name(name)) if name == "max" => Ok(Self::Max),
            Ok(Setting::Interval(JsonObject(Interval { step_interval_ms })))
                if (1..=60_000).contains(&step_interval_ms) =>
            {
                Ok(Self::StepInterval { step_interval_ms })
            }
            _ => Err(serde::de::Error::custom(
                "speed must be max, a rate from 0.01 to 10 or a step_interval_ms from 1 to 60000",
            )),
        }
    }
}

/// A monotonic clock for the current batch. Keep any residual separate from
/// the absolute model time so retiming works even at large timestamps.
pub(super) struct Pacer {
    wall: Instant,
    boundary: f64,
    owed: f64,
    step_start: f64,
}

impl Pacer {
    pub(super) fn new(wall: Instant, boundary: f64) -> Self {
        Self {
            wall,
            boundary,
            owed: 0.0,
            step_start: boundary,
        }
    }

    pub(super) fn retime(&mut self, now: Instant, boundary: f64, previous: Speed, speed: Speed) {
        let elapsed = now.duration_since(self.wall).as_secs_f64();
        let unpaid = match previous {
            Speed::Rate(rate) => (-elapsed).mul_add(rate, (boundary - self.boundary) + self.owed),
            Speed::StepInterval { .. } => self.owed - elapsed,
            Speed::Max => 0.0,
        };
        let width = boundary - self.step_start;
        self.owed = match (previous, speed) {
            (Speed::Rate(_), Speed::Rate(_)) => unpaid.max(0.0),
            _ if width > 0.0 => {
                let fraction = (unpaid / previous.charge(width)).clamp(0.0, 1.0);
                fraction * speed.charge(width)
            }
            _ => 0.0,
        };
        self.wall = now;
        self.boundary = boundary;
    }

    pub(super) fn wait(&mut self, now: Instant, boundary: f64, speed: Speed) -> Option<Duration> {
        let due = match speed {
            Speed::Rate(rate) => ((boundary - self.boundary) + self.owed) / rate,
            Speed::StepInterval { .. } => self.owed,
            Speed::Max => return None,
        };
        let seconds = due - now.duration_since(self.wall).as_secs_f64();
        if seconds > 0.0 {
            // Recheck even if charging the interval would exceed the timer range.
            let delay = Duration::from_secs_f64(seconds.min(60.0));
            if !delay.is_zero() {
                return Some(delay);
            }
        }
        let width = boundary - self.step_start;
        self.step_start = boundary;
        match speed {
            Speed::Rate(rate) if -seconds > (width / rate).max(0.050) => {
                *self = Self::new(now, boundary);
            }
            Speed::StepInterval { .. } => {
                // Count computation toward the interval. Late steps get a fresh anchor.
                self.wall = now;
                self.owed = speed.charge(width);
            }
            _ => {}
        }
        None
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ChangeSpeed {
    generation: u64,
    speed: Speed,
}

pub(super) async fn set_speed(
    State(server): State<Server>,
    Path(id): Path<String>,
    headers: HeaderMap,
    request: Result<Json<JsonObject<ChangeSpeed>>, JsonRejection>,
) -> Result<Response, ApiError> {
    let hosted = server.authorized_run(&id, &headers, Role::Controller)?;
    let Json(JsonObject(request)) = request.map_err(ApiError::json)?;
    let mut execution = hosted.execution.lock().unwrap();
    if request.generation != execution.run.trace_generation() {
        return Err(ApiError::conflict(
            "trace generation changed. Read the current snapshot before changing speed",
        ));
    }
    if execution.set_speed(request.speed, Instant::now()) {
        hosted.drive_changed.notify_waiters();
    }
    Ok(execution.response(StatusCode::OK))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{create, Batch, BatchStatus, CreateRequest, DriveStep, Execution, HostedRun};
    use serde_json::{json, Value};
    use std::sync::Arc;

    fn delay(seconds: f64) -> Duration {
        Duration::from_secs_f64(seconds)
    }

    const HALF_SECOND: Speed = Speed::StepInterval {
        step_interval_ms: 500,
    };

    #[test]
    fn overflow_and_duplicate_speed_fields_are_data_errors() {
        for body in [
            r#"{"generation":0,"speed":1e999}"#,
            r#"{"generation":0,"speed":1,"speed":2}"#,
            r#"{"generation":0,"speed":{"step_interval_ms":1,"step_interval_ms":2}}"#,
        ] {
            let error = serde_json::from_str::<JsonObject<ChangeSpeed>>(body)
                .err()
                .unwrap();
            assert!(error.is_data(), "{body}: {error}");
        }
    }

    #[test]
    fn derives_wall_waits_from_unequal_accepted_intervals() {
        let start = Instant::now();
        for (speed, second, finish) in [
            (Speed::Rate(0.1), 1.25, 5.0),
            (Speed::Rate(1.0), 0.125, 0.5),
            (Speed::Rate(2.5), 0.05, 0.2),
            (Speed::Rate(10.0), 0.0125, 0.05),
            (HALF_SECOND, 0.5, 1.0),
        ] {
            let mut pace = Pacer::new(start, 0.0);
            assert_eq!(pace.wait(start, 0.0, speed), None);
            for (accepted, deadline) in [(0.125, second), (0.5, finish)] {
                let at = start + delay(deadline);
                assert_eq!(
                    pace.wait(at - Duration::from_millis(1), accepted, speed),
                    Some(Duration::from_millis(1))
                );
                assert_eq!(pace.wait(at, accepted, speed), None);
            }
        }
    }

    #[test]
    fn interval_counts_computation_from_actual_admission_and_discards_overruns() {
        let queued = Instant::now();
        let start = queued + delay(0.1);
        let mut pace = Pacer::new(queued, 0.0);
        assert_eq!(pace.wait(start, 0.0, HALF_SECOND), None);
        assert_eq!(pace.wait(start + delay(0.7), 0.125, HALF_SECOND), None);
        assert_eq!(
            pace.wait(start + delay(0.9), 0.5, HALF_SECOND),
            Some(delay(0.3))
        );
        assert_eq!(pace.wait(start + delay(1.2), 0.5, HALF_SECOND), None);
    }

    #[test]
    fn rebases_only_excess_lateness_and_bounds_large_waits() {
        let start = Instant::now();
        let mut pace = Pacer::new(start, 0.0);
        let rate = Speed::Rate(1.0);
        let mildly_late = start + delay(0.025);
        assert_eq!(pace.wait(mildly_late, 0.0, rate), None);
        assert_eq!(pace.wait(mildly_late, 0.125, rate), Some(delay(0.1)));
        let late = start + delay(0.3);
        assert_eq!(pace.wait(late, 0.125, rate), None);
        assert_eq!(pace.wait(late, 0.25, rate), Some(delay(0.125)));
        assert_eq!(
            pace.wait(late, f64::MAX, Speed::Rate(0.01)),
            Some(delay(60.0))
        );
    }

    #[test]
    fn speed_changes_carry_elapsed_credit_without_absolute_time_rounding() {
        let start = Instant::now();
        let base: f64 = 100_000_000_000_000_000.0;
        let mut pace = Pacer::new(start, base);
        let switched = start + delay(3.0);
        pace.retime(switched, base + 16.0, Speed::Rate(1.0), Speed::Rate(10.0));
        assert_eq!(
            pace.wait(switched, base + 16.0, Speed::Rate(10.0)),
            Some(delay(1.3))
        );
        pace.retime(switched, base + 16.0, Speed::Rate(10.0), HALF_SECOND);
        assert_eq!(
            pace.wait(switched, base + 16.0, HALF_SECOND),
            Some(delay(0.40625))
        );
        let second = Speed::StepInterval {
            step_interval_ms: 1000,
        };
        pace.retime(switched + delay(0.125), base + 16.0, HALF_SECOND, second);
        assert_eq!(
            pace.wait(switched + delay(0.125), base + 16.0, second),
            Some(delay(0.5625))
        );
        // Once the accepted boundary is covered, changing speed discards excess credit.
        let switched_again = switched + delay(2.0);
        pace.retime(switched_again, base + 16.0, second, Speed::Rate(1.0));
        assert_eq!(
            pace.wait(switched_again, base + 32.0, Speed::Rate(1.0)),
            Some(delay(16.0))
        );
    }

    async fn test_run(step_size: f64) -> Arc<HostedRun> {
        let server = Server::default();
        let model: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/unit_delay_feedback.json"
        ))
        .unwrap();
        let request: CreateRequest =
            serde_json::from_str(&json!({"model": model, "step_size": step_size}).to_string())
                .unwrap();
        create(State(server.clone()), Ok(Json(request)))
            .await
            .unwrap_or_else(|error| panic!("{}", error.error));
        let runs = server.runs.lock().unwrap();
        Arc::clone(&runs[&1])
    }

    fn begin(execution: &mut Execution, id: u64, remaining: usize, now: Instant) {
        execution.run.resume();
        execution.batch = Some(Batch {
            id,
            until: None,
            status: BatchStatus::Active { remaining },
            pacing: Some(Pacer::new(now, execution.run.time())),
        });
    }

    #[tokio::test]
    async fn synthetic_driver_charges_each_final_row_and_keeps_acceptance_metadata() {
        let hosted = test_run(0.125).await;
        let mut execution = hosted.execution.lock().unwrap();
        let start = Instant::now();
        for (index, (speed, seconds)) in [
            (Speed::Rate(0.1), 1.25),
            (Speed::Rate(1.0), 0.125),
            (Speed::Rate(10.0), 0.0125),
            (HALF_SECOND, 0.5),
            (HALF_SECOND, 0.5),
        ]
        .into_iter()
        .enumerate()
        {
            let batch = index as u64 + 1;
            let began = start + delay(index as f64 * 2.0);
            execution.set_speed(speed, began);
            begin(&mut execution, batch, 1, began);
            assert!(matches!(
                execution.drive_step(batch, 0, || began),
                DriveStep::Continue
            ));
            assert!(execution.observation().pace_pending);
            assert_eq!(execution.run.trace().len(), index + 2);
            assert!(matches!(
                execution.drive_step(batch - 1, 0, || began),
                DriveStep::Done
            ));
            assert!(matches!(
                execution.drive_step(batch, 1, || began),
                DriveStep::Done
            ));
            let charge = delay(seconds);
            let mid = began + charge / 2;
            assert!(!execution.set_speed(speed, mid));
            assert!(matches!(execution.drive_step(batch, 0, || mid),
                DriveStep::Wait(remaining) if remaining == charge / 2));
            let finish = if speed == Speed::Rate(10.0) {
                assert!(execution.set_speed(Speed::Max, mid));
                mid
            } else {
                assert!(
                    matches!(execution.drive_step(batch, 0, || began + charge - Duration::from_millis(1)),
                    DriveStep::Wait(remaining) if remaining == Duration::from_millis(1))
                );
                began + charge
            };
            assert!(matches!(
                execution.drive_step(batch, 0, || finish),
                DriveStep::Done
            ));
            let BatchStatus::Completed(endpoint) = &execution.batch.as_ref().unwrap().status else {
                panic!("expected completed receipt");
            };
            assert_eq!(endpoint.speed, speed);
            assert_eq!(endpoint.sample_count, index + 2);
            assert_eq!(execution.run.time(), 0.125 * (index + 1) as f64);
            assert!(!execution.observation().pace_pending);
        }
    }

    #[tokio::test]
    async fn switching_out_of_max_charges_only_future_steps() {
        let hosted = test_run(0.125).await;
        let mut execution = hosted.execution.lock().unwrap();
        let start = Instant::now();
        execution.set_speed(HALF_SECOND, start);
        begin(&mut execution, 1, 2, start);
        assert!(matches!(
            execution.drive_step(1, 0, || start),
            DriveStep::Continue
        ));
        // All three commands arrive before the sleeping driver runs again.
        let now = start + delay(0.1);
        execution.set_speed(Speed::Max, now);
        execution.set_speed(Speed::Rate(1.0), now);
        execution.set_speed(HALF_SECOND, now);
        assert!(matches!(
            execution.drive_step(1, 0, || now),
            DriveStep::Continue
        ));
        assert!(execution.observation().pace_pending);
        assert!(matches!(execution.drive_step(1, 0, || now),
            DriveStep::Wait(remaining) if remaining == delay(0.5)));
    }

    #[tokio::test]
    async fn retimes_both_intermediate_and_final_waits_from_the_unpaid_fraction() {
        let hosted = test_run(0.25).await;
        let mut execution = hosted.execution.lock().unwrap();
        let start = Instant::now();
        execution.set_speed(Speed::Rate(1.0), start);
        begin(&mut execution, 1, 2, start);
        for (index, admission) in [start, start + delay(0.25)].into_iter().enumerate() {
            assert!(matches!(
                execution.drive_step(1, 0, || admission),
                DriveStep::Continue
            ));
            assert_eq!(execution.run.trace().len(), index + 2);
            assert_eq!(execution.observation().pace_pending, index == 1);
            let first = admission + delay(0.1);
            assert!(execution.set_speed(HALF_SECOND, first));
            assert!(matches!(execution.drive_step(1, 0, || first),
                DriveStep::Wait(remaining) if remaining == delay(0.3)));
            assert!(!execution.set_speed(HALF_SECOND, first + delay(0.05)));
            let second = admission + delay(0.2);
            assert!(execution.set_speed(Speed::Rate(2.0), second));
            assert!(matches!(execution.drive_step(1, 0, || second),
                DriveStep::Wait(remaining) if remaining == delay(0.05)));
            if index == 0 {
                execution.set_speed(Speed::Rate(1.0), admission + delay(0.25));
            }
        }
        assert!(matches!(
            execution.drive_step(1, 0, || start + delay(0.5)),
            DriveStep::Done
        ));
        let BatchStatus::Completed(endpoint) = &execution.batch.as_ref().unwrap().status else {
            panic!("expected completed receipt");
        };
        assert_eq!(endpoint.speed, Speed::Rate(1.0));
        assert_eq!(endpoint.time, 0.5);
    }
}
