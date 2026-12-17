use super::{ApiError, JsonObject, Role, Server};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::Json;
use serde::{Deserialize, Deserializer};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Speed {
    #[default]
    Max,
    Tenth,
    RealTime,
    Tenfold,
}

impl Speed {
    pub(super) fn rate(self) -> Option<f64> {
        match self {
            Self::Max => None,
            Self::Tenth => Some(0.1),
            Self::RealTime => Some(1.0),
            Self::Tenfold => Some(10.0),
        }
    }
}

impl<'de> Deserialize<'de> for Speed {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Setting {
            Rate(f64),
            Name(String),
        }
        match Setting::deserialize(deserializer)? {
            Setting::Rate(0.1) => Ok(Self::Tenth),
            Setting::Rate(1.0) => Ok(Self::RealTime),
            Setting::Rate(10.0) => Ok(Self::Tenfold),
            Setting::Name(name) if name == "max" => Ok(Self::Max),
            _ => Err(serde::de::Error::custom("speed must be 0.1, 1, 10 or max")),
        }
    }
}

/// The outstanding model time at a monotonic wall-clock anchor.
pub(super) struct Pacer {
    wall: Instant,
    boundary: f64,
    owed: f64,
}

impl Pacer {
    pub(super) fn new(wall: Instant, boundary: f64) -> Self {
        Self {
            wall,
            boundary,
            owed: 0.0,
        }
    }

    pub(super) fn retime(&mut self, now: Instant, boundary: f64, previous_rate: f64) {
        let elapsed = now.duration_since(self.wall).as_secs_f64();
        // Keep the residual separate from the absolute timestamp so retiming
        // preserves elapsed credit even at large model times.
        let owed = (-elapsed)
            .mul_add(previous_rate, (boundary - self.boundary) + self.owed)
            .max(0.0);
        *self = Self {
            wall: now,
            boundary,
            owed,
        };
    }

    pub(super) fn wait(
        &mut self,
        now: Instant,
        boundary: f64,
        rate: f64,
        previous_interval: Option<f64>,
    ) -> Option<Duration> {
        let seconds = ((boundary - self.boundary) + self.owed) / rate
            - now.duration_since(self.wall).as_secs_f64();
        if seconds > 0.0 {
            // Recheck even if charging the interval would exceed the timer range.
            return Some(Duration::from_secs_f64(seconds.min(60.0)));
        }
        if previous_interval.is_some_and(|interval| -seconds > (interval / rate).max(0.050)) {
            *self = Self::new(now, boundary);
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
    use crate::{create, Batch, BatchStatus, CreateRequest, DriveStep};
    use serde_json::{json, Value};
    use std::sync::Arc;

    fn delay(seconds: f64) -> Duration {
        Duration::from_secs_f64(seconds)
    }

    #[test]
    fn derives_wall_waits_from_unequal_accepted_intervals() {
        let start = Instant::now();
        for rate in [0.1, 1.0, 10.0] {
            let mut pace = Pacer::new(start, 0.0);
            assert_eq!(pace.wait(start, 0.0, rate, Some(0.0)), None);
            for (accepted, interval) in [(0.125, 0.125), (0.5, 0.375), (0.625, 0.125)] {
                let at = delay(accepted / rate);
                let before = at - Duration::from_millis(1);
                assert_eq!(
                    pace.wait(start + before, accepted, rate, Some(interval)),
                    Some(Duration::from_millis(1))
                );
                // Timer quantization can leave a subnanosecond residual.
                assert_eq!(
                    pace.wait(start + at + Duration::from_nanos(1), accepted, rate, None),
                    None
                );
            }
        }
    }

    #[test]
    fn rebases_only_excess_lateness_and_bounds_large_waits() {
        let start = Instant::now();
        let mut pace = Pacer::new(start, 0.0);
        let mildly_late = start + delay(0.025);
        assert_eq!(pace.wait(mildly_late, 0.0, 1.0, Some(0.01)), None);
        assert_eq!(
            pace.wait(mildly_late, 0.125, 1.0, Some(0.125)),
            Some(delay(0.1))
        );
        let late = start + delay(0.25);
        assert_eq!(pace.wait(late, 0.125, 1.0, Some(0.0625)), None);
        assert_eq!(pace.wait(late, 0.25, 1.0, None), Some(delay(0.125)));
        assert_eq!(pace.wait(late, f64::MAX, 0.1, None), Some(delay(60.0)));
    }

    #[test]
    fn speed_changes_carry_elapsed_credit_without_absolute_time_rounding() {
        let start = Instant::now();
        let base: f64 = 100_000_000_000_000_000.0;
        let mut pace = Pacer::new(start, base);
        let switched = start + delay(3.0);
        pace.retime(switched, base + 16.0, 1.0);
        assert_eq!(
            pace.wait(switched, base + 16.0, 10.0, None),
            Some(delay(1.3))
        );
        // Once the accepted boundary is covered, changing rate discards excess credit.
        let switched_again = switched + delay(2.0);
        pace.retime(switched_again, base + 16.0, 10.0);
        assert_eq!(
            pace.wait(switched_again, base + 32.0, 0.1, None),
            Some(delay(60.0))
        );
    }

    #[tokio::test]
    async fn synthetic_driver_charges_each_final_row_and_keeps_acceptance_metadata() {
        let server = Server::default();
        let model: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/unit_delay_feedback.json"
        ))
        .unwrap();
        let request: CreateRequest =
            serde_json::from_str(&json!({"model": model, "step_size": 0.125}).to_string()).unwrap();
        create(State(server.clone()), Ok(Json(request)))
            .await
            .unwrap_or_else(|error| panic!("{}", error.error));
        let hosted = Arc::clone(&server.runs.lock().unwrap()[&1]);
        let mut execution = hosted.execution.lock().unwrap();
        let start = Instant::now();
        for (index, speed) in [Speed::Tenth, Speed::RealTime, Speed::Tenfold]
            .into_iter()
            .enumerate()
        {
            let batch = index as u64 + 1;
            let began = start + delay(index as f64 * 2.0);
            assert!(execution.set_speed(speed, began));
            execution.run.resume();
            execution.batch = Some(Batch {
                id: batch,
                until: None,
                status: BatchStatus::Active { remaining: 1 },
                pacing: Some(Pacer::new(began, execution.run.time())),
            });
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
            let charge = delay(0.125 / speed.rate().unwrap());
            let mid = began + charge / 2;
            assert!(!execution.set_speed(speed, mid));
            assert!(matches!(execution.drive_step(batch, 0, || mid),
                DriveStep::Wait(remaining) if remaining == charge / 2));
            if speed == Speed::Tenfold {
                assert!(execution.set_speed(Speed::Max, mid));
            } else {
                assert!(
                    matches!(execution.drive_step(batch, 0, || began + charge - Duration::from_millis(1)),
                    DriveStep::Wait(remaining) if remaining == Duration::from_millis(1))
                );
            }
            assert!(matches!(
                execution.drive_step(batch, 0, || began + charge + Duration::from_nanos(1)),
                DriveStep::Done
            ));
            let BatchStatus::Completed(endpoint) = &execution.batch.as_ref().unwrap().status else {
                panic!("expected completed receipt");
            };
            assert!(endpoint.speed == speed);
            assert_eq!(endpoint.sample_count, index + 2);
            assert_eq!(execution.run.time(), 0.125 * (index + 1) as f64);
            assert!(!execution.observation().pace_pending);
        }
    }
}
