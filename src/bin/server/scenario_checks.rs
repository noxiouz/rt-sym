//! Read-only checks of a scenario's accepted output rows.

use crate::{ApiError, JsonObject, SignalSelector, Solver};
use rt_sym::diagram::QualifiedName;
use rt_sym::run::{CompactRun, TraceSample};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use std::collections::VecDeque;
use std::fmt::Write as _;

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Check {
    Range {
        name: String,
        #[serde(deserialize_with = "selector")]
        signal: QualifiedName,
        #[serde(
            default,
            deserialize_with = "bound",
            skip_serializing_if = "Option::is_none"
        )]
        min: Option<f64>,
        #[serde(
            default,
            deserialize_with = "bound",
            skip_serializing_if = "Option::is_none"
        )]
        max: Option<f64>,
    },
    MinHigh {
        name: String,
        #[serde(deserialize_with = "selector")]
        signal: QualifiedName,
        seconds: f64,
    },
    Response {
        name: String,
        #[serde(deserialize_with = "selector")]
        trigger: QualifiedName,
        #[serde(deserialize_with = "selector")]
        signal: QualifiedName,
        seconds: f64,
    },
}

fn selector<'de, D: Deserializer<'de>>(de: D) -> Result<QualifiedName, D::Error> {
    let JsonObject(SignalSelector { instance, member }) = JsonObject::deserialize(de)?;
    if instance.is_empty() {
        return Err(serde::de::Error::custom(
            "a check needs a nonempty instance path",
        ));
    }
    Ok(QualifiedName { instance, member })
}

fn bound<'de, D: Deserializer<'de>>(de: D) -> Result<Option<f64>, D::Error> {
    f64::deserialize(de).map(Some)
}

impl Check {
    fn name(&self) -> &str {
        match self {
            Self::Range { name, .. } | Self::MinHigh { name, .. } | Self::Response { name, .. } => {
                name
            }
        }
    }
}

const CHECK_BYTES: usize = 64 * 1024;

// RawValue already has valid JSON syntax. Ignore only inter-token whitespace.
// Re-encoding can change the length of numbers and string escapes.
fn encoded_bytes(raw: &RawValue) -> usize {
    let mut quoted = false;
    let mut escaped = false;
    let mut count = 0;
    for byte in raw.get().bytes() {
        match byte {
            _ if escaped => escaped = false,
            b'\\' if quoted => escaped = true,
            b'"' => quoted = !quoted,
            b' ' | b'\n' | b'\r' | b'\t' if !quoted => continue,
            _ => {}
        }
        count += 1;
    }
    count
}

pub(super) fn parse(raw: &RawValue) -> Result<Vec<Check>, ApiError> {
    if raw.get().len() > CHECK_BYTES && encoded_bytes(raw) > CHECK_BYTES {
        return Err(ApiError::invalid("scenario checks exceed 64 KiB"));
    }
    let checks: Vec<JsonObject<Check>> =
        serde_json::from_str(raw.get()).map_err(ApiError::invalid)?;
    if !(1..=32).contains(&checks.len()) {
        return Err(ApiError::invalid("a scenario needs 1 to 32 checks"));
    }
    let checks: Vec<_> = checks.into_iter().map(|JsonObject(check)| check).collect();
    super::validate_names(checks.iter().map(Check::name), "check")?;
    for check in &checks {
        match check {
            Check::Range { min, max, .. } => {
                if min.is_none() && max.is_none()
                    || min.is_some_and(|v| !v.is_finite())
                    || max.is_some_and(|v| !v.is_finite())
                    || min.zip(*max).is_some_and(|(lo, hi)| lo > hi)
                {
                    return Err(ApiError::invalid("range requires finite, ordered bounds"));
                }
            }
            Check::MinHigh { seconds, .. } if !seconds.is_finite() || *seconds <= 0.0 => {
                return Err(ApiError::invalid(
                    "min_high seconds must be finite and positive",
                ));
            }
            Check::Response { seconds, .. } if !seconds.is_finite() || *seconds < 0.0 => {
                return Err(ApiError::invalid(
                    "response seconds must be finite and nonnegative",
                ));
            }
            _ => {}
        }
    }
    Ok(checks)
}

#[derive(Serialize)]
pub(super) struct CheckResult<'a> {
    check: &'a Check,
    status: &'static str,
    activations: usize,
    violations: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_violation: Option<Violation<'a>>,
}

#[derive(Serialize)]
struct Violation<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<Row<'a>>,
    failure: Row<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deadline: Option<f64>,
}

#[derive(Clone, Copy, Serialize)]
struct Row<'a> {
    case: &'a str,
    check: &'a str,
    signal: &'a QualifiedName,
    index: usize,
    time: f64,
    value: f64,
}

impl Row<'_> {
    fn threshold(self, seconds: f64) -> Result<f64, String> {
        let time = self.time + seconds;
        if !time.is_finite() || (seconds > 0.0 && time == self.time) {
            return Err(format!(
                "unrepresentable time threshold at row {}",
                self.index
            ));
        }
        Ok(time)
    }
}

pub(super) fn evaluate<'a>(
    checks: &'a [Check],
    case: &'a str,
    run: &CompactRun<Solver>,
    incomplete: Option<&str>,
) -> Vec<CheckResult<'a>> {
    checks
        .iter()
        .map(|check| {
            check.evaluate(case, run.trace(), incomplete, |signal| {
                run.condition_slot(signal).map_err(|_| {
                    if run.names().signals.contains_key(signal) {
                        "is inside a disabled placement"
                    } else {
                        "is missing"
                    }
                })
            })
        })
        .collect()
}

impl Check {
    fn evaluate<'a>(
        &'a self,
        case: &'a str,
        trace: &[TraceSample<Vec<f64>>],
        incomplete: Option<&str>,
        resolve: impl Fn(&QualifiedName) -> Result<usize, &'static str>,
    ) -> CheckResult<'a> {
        let mut result = CheckResult {
            check: self,
            status: "pass",
            activations: 0,
            violations: 0,
            reason: None,
            first_violation: None,
        };
        result.reason = result.scan(case, trace, resolve).err();
        if let Some(reason) = incomplete {
            result.reason = Some(match result.reason {
                Some(detail) => format!("{reason}, {detail}"),
                None => reason.to_owned(),
            });
        }
        result.status = if result.violations != 0 {
            "fail"
        } else if result.reason.is_some() {
            "inconclusive"
        } else if result.activations == 0 {
            "not_exercised"
        } else {
            "pass"
        };
        result
    }
}

impl<'a> CheckResult<'a> {
    fn violation(&mut self, origin: Option<Row<'a>>, failure: Row<'a>, deadline: Option<f64>) {
        self.violations += 1;
        if self.first_violation.is_none() {
            let duration = match self.check {
                Check::MinHigh { .. } => origin.map(|rise| failure.time - rise.time),
                _ => None,
            };
            self.first_violation = Some(Violation {
                origin,
                failure,
                duration,
                deadline,
            });
        }
    }

    fn scan(
        &mut self,
        case: &'a str,
        trace: &[TraceSample<Vec<f64>>],
        resolve: impl Fn(&QualifiedName) -> Result<usize, &'static str>,
    ) -> Result<(), String> {
        if trace.is_empty() {
            return Err("no accepted rows".into());
        }
        let check = self.check.name();
        let rows =
            |signal: &'a QualifiedName, role: &'static str, boolean: bool| -> Result<_, String> {
                let slot = resolve(signal).map_err(|reason| format!("{role} {reason}"))?;
                Ok(trace.iter().enumerate().map(move |(index, sample)| {
                    let time = sample.time;
                    if !time.is_finite() || index > 0 && time <= trace[index - 1].time {
                        return Err(format!("invalid accepted time at row {index}"));
                    }
                    let value = sample
                        .snapshot
                        .get(slot)
                        .copied()
                        .filter(|v| v.is_finite())
                        .ok_or_else(|| format!("{role} unavailable at row {index}"))?;
                    if boolean && value != 0.0 && value != 1.0 {
                        return Err(format!(
                            "{role} is not Boolean at row {index} (value {value:?})"
                        ));
                    }
                    Ok(Row {
                        case,
                        check,
                        signal,
                        index,
                        time,
                        value,
                    })
                }))
            };
        match self.check {
            Check::Range {
                signal, min, max, ..
            } => {
                let mut previous = None;
                let mut outside = false;
                for row in rows(signal, "signal", false)? {
                    let row = row?;
                    self.activations += 1;
                    let beyond = min.is_some_and(|lo| row.value < lo)
                        || max.is_some_and(|hi| row.value > hi);
                    if beyond && !outside {
                        self.violation(previous, row, None);
                    }
                    outside = beyond;
                    previous = Some(row);
                }
            }
            Check::MinHigh {
                signal, seconds, ..
            } => {
                let mut high = None;
                for row in rows(signal, "signal", true)? {
                    let row = row?;
                    if row.value == 1.0 {
                        if high.is_none() {
                            self.activations += 1;
                            high = Some((row, row.threshold(*seconds)?));
                        }
                    } else if let Some((rise, minimum)) = high.take() {
                        if row.time < minimum {
                            self.violation(Some(rise), row, None);
                        }
                    }
                }
                if let Some((rise, minimum)) = high {
                    if trace.last().unwrap().time < minimum {
                        return Err(format!(
                            "high at row {} has not reached {minimum:?} s",
                            rise.index
                        ));
                    }
                }
            }
            Check::Response {
                trigger,
                signal,
                seconds,
                ..
            } => {
                let triggers = rows(trigger, "trigger", true)?;
                let responses = rows(signal, "signal", true)?;
                let mut was_high = false;
                let mut unrepresentable = None;
                // Equal offsets keep deadlines ordered. Each rise enters and leaves the queue once.
                let mut pending = VecDeque::new();
                for (trigger, response) in triggers.zip(responses) {
                    let (trigger, response) = (trigger?, response?);
                    let rising = !was_high && trigger.value == 1.0;
                    was_high = trigger.value == 1.0;
                    if rising {
                        self.activations += 1;
                        // Keep evaluating other waits even if this deadline cannot be represented.
                        match trigger.threshold(*seconds) {
                            Ok(deadline) => pending.push_back((trigger, deadline)),
                            Err(reason) => {
                                unrepresentable.get_or_insert(reason);
                            }
                        }
                    }
                    while let Some(&(origin, deadline)) = pending.front() {
                        if response.time < deadline
                            || response.time == deadline && response.value == 1.0
                        {
                            break;
                        }
                        self.violation(Some(origin), response, Some(deadline));
                        pending.pop_front();
                    }
                    if response.value == 1.0 {
                        pending.clear();
                    }
                }
                if let Some(reason) = unrepresentable {
                    return Err(reason);
                }
                if let Some((origin, deadline)) = pending.front() {
                    return Err(format!(
                        "trigger at row {} is waiting through {deadline:?} s",
                        origin.index
                    ));
                }
            }
        }
        Ok(())
    }
}

pub(super) fn render(results: &[CheckResult<'_>], text: &mut String) {
    for result in results {
        writeln!(
            text,
            "Check {:?}  {}  activations={}  violations={}",
            result.check.name(),
            result.status,
            result.activations,
            result.violations
        )
        .unwrap();
        match result.check {
            Check::Range {
                signal, min, max, ..
            } => {
                write!(text, "  range  signal={signal}").unwrap();
                if let Some(min) = min {
                    write!(text, "  min={min:?}").unwrap();
                }
                if let Some(max) = max {
                    write!(text, "  max={max:?}").unwrap();
                }
                text.push('\n');
            }
            Check::MinHigh {
                signal, seconds, ..
            } => {
                writeln!(text, "  min_high  signal={signal}  seconds={seconds:?}").unwrap();
            }
            Check::Response {
                trigger,
                signal,
                seconds,
                ..
            } => {
                writeln!(
                    text,
                    "  response  trigger={trigger}  signal={signal}  seconds={seconds:?}"
                )
                .unwrap();
            }
        }
        if let Some(reason) = &result.reason {
            writeln!(text, "  Incomplete coverage  {reason}").unwrap();
        }
        if let Some(violation) = &result.first_violation {
            if let Some(origin) = violation.origin {
                let role = if violation.deadline.is_some() {
                    "trigger"
                } else {
                    "signal"
                };
                write_row(text, "origin", role, origin);
            }
            write_row(text, "failure", "signal", violation.failure);
            if let Some(seconds) = violation.duration {
                writeln!(text, "  duration={seconds:?} s").unwrap();
            }
            if let Some(time) = violation.deadline {
                writeln!(text, "  deadline={time:?} s").unwrap();
            }
            if result.violations > 1 {
                text.push_str(
                    "  Only the first violation is shown. Later violations are counted.\n",
                );
            }
        }
    }
}

fn write_row(text: &mut String, label: &str, role: &str, row: Row<'_>) {
    writeln!(
        text,
        "  {label}  {role}  index={}  time={:?} s  value={:?}",
        row.index, row.time, row.value
    )
    .unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use rt_sym::{diagram::CompiledDiagram, Document};
    use serde_json::{json, value::to_raw_value, Value};

    fn parse_value(value: Value) -> Result<Vec<Check>, ApiError> {
        parse(&to_raw_value(&value).unwrap())
    }

    fn parse_checks(value: Value) -> Vec<Check> {
        parse_value(value).unwrap_or_else(|error| panic!("{}", error.error))
    }

    fn output(member: &str) -> QualifiedName {
        QualifiedName {
            instance: vec!["loop".into()],
            member: member.into(),
        }
    }

    fn pulse(seconds: f64) -> Check {
        Check::MinHigh {
            name: "pulse".into(),
            signal: output("run"),
            seconds,
        }
    }

    fn response(seconds: f64) -> Check {
        Check::Response {
            name: "handover".into(),
            trigger: output("fault"),
            signal: output("run"),
            seconds,
        }
    }

    fn sample(time: f64, outputs: &[f64]) -> TraceSample<Vec<f64>> {
        TraceSample {
            time,
            snapshot: outputs.to_vec().into(),
        }
    }

    // Columns are accepted time, signal and trigger.
    fn on<'a>(check: &'a Check, rows: &[(f64, f64, f64)]) -> CheckResult<'a> {
        let trace: Vec<_> = rows.iter().map(|&(t, s, u)| sample(t, &[s, u])).collect();
        check.evaluate("baseline", &trace, None, |s| {
            Ok(usize::from(s.member == "fault"))
        })
    }

    #[test]
    fn checks_require_named_objects_and_valid_numeric_fields() {
        let signal = json!(output("run"));
        let valid = json!({"kind":"range","name":"level","signal":signal,"min":0.0});
        let parsed = parse_checks(json!([valid]));
        assert_eq!(serde_json::to_value(parsed).unwrap(), json!([valid]));
        for invalid in [
            json!({"kind":0,"name":"n","signal":signal,"min":0}),
            json!({"kind":"unknown","name":"n","signal":signal,"min":0}),
            json!({"kind":"range","name":"n","signal":signal}),
            json!({"kind":"range","name":"n","signal":signal,"min":null,"max":1}),
            json!({"kind":"range","name":"n","signal":signal,"min":1,"max":null}),
            json!({"kind":"range","name":"n","signal":signal,"min":1,"max":0}),
            json!({"kind":"range","name":"n","signal":signal,"min":0,"seconds":1}),
            json!({"kind":"min_high","name":"n","signal":signal,"seconds":0}),
            json!({"kind":"min_high","name":"n","signal":signal,"seconds":true}),
            json!({"kind":"response","name":"n","trigger":signal,"signal":signal,"seconds":-1}),
            json!({"kind":"response","name":"n","signal":signal,"seconds":1}),
            json!(["range", "n", signal, 1, 2]),
        ] {
            assert!(parse_value(json!([invalid])).is_err(), "{invalid}");
        }
        for selector in [
            json!([["a"], "y"]),
            json!({"instance":[],"member":"y"}),
            json!({"instance":["a"],"member":"y","lane":1}),
        ] {
            assert!(
                parse_value(json!([{"kind":"range","name":"n","signal":selector,"max":1}]))
                    .is_err()
            );
        }
        assert!(parse_value(json!([])).is_err());
        assert!(parse_value(json!([valid, valid])).is_err());
        for name in [" \t\n".into(), "é".repeat(81)] {
            let mut invalid = valid.clone();
            invalid["name"] = json!(name);
            assert!(parse_value(json!([invalid])).is_err());
        }
    }

    #[test]
    fn check_limits_use_count_and_encoded_utf8_bytes() {
        let mut checks: Vec<_> = (0..33)
            .map(|n| {
                json!({
                    "kind":"range", "name":n.to_string(), "signal":output("y"), "max":1.0
                })
            })
            .collect();
        assert!(parse_value(json!(checks)).is_err());
        checks.pop();
        checks[0]["name"] = json!("é".repeat(80));
        let extra = 64 * 1024 - serde_json::to_vec(&checks).unwrap().len();
        checks[0]["signal"]["member"] = json!("a".repeat(extra + 1));
        assert_eq!(parse_checks(json!(checks)).len(), 32);
        checks[0]["signal"]["member"] = json!("a".repeat(extra + 2));
        assert!(parse_value(json!(checks)).is_err());
    }

    #[test]
    fn check_bytes_keep_number_spellings_escapes_and_spaces_inside_strings() {
        let prefix =
            r#"[{"kind":"min_high","name":"µ \" pump \\","signal":{"instance":["x"],"member":""#;
        let suffix = r#""},"seconds":1e-05}]"#;
        let padding = "y".repeat(65_536 - prefix.len() - suffix.len());
        let compact = format!("{prefix}{padding}{suffix}");
        assert_eq!(compact.len(), 65_536);
        for json in [compact.clone(), compact.replace(':', " \n :\t\r")] {
            let checks = RawValue::from_string(json).unwrap();
            assert_eq!(encoded_bytes(&checks), 65_536);
            assert!(parse(&checks).is_ok());
        }
        let extra = RawValue::from_string(format!("{prefix}{padding}y{suffix}")).unwrap();
        assert_eq!(encoded_bytes(&extra), 65_537);
        assert!(parse(&extra).is_err());
        let escaped = RawValue::from_string(compact.replace('µ', r"\u00b5")).unwrap();
        assert_eq!(encoded_bytes(&escaped), 65_540);
        assert!(parse(&escaped).is_err());
    }

    #[test]
    fn range_includes_bounds_counts_contiguous_excursions_and_keeps_exact_names() {
        let check = Check::Range {
            name: "a\nb".into(),
            signal: output("y\r[2]"),
            min: Some(0.0),
            max: Some(1.0),
        };
        let trace: Vec<_> = [0.0, 1.0, 1.0f64.next_up(), -1.0, 0.0, -1.0]
            .iter()
            .enumerate()
            .map(|(i, &value)| sample(i as f64, &[value]))
            .collect();
        let result = check.evaluate("baseline", &trace, None, |_| Ok(0));
        assert_eq!(
            (result.status, result.activations, result.violations),
            ("fail", 6, 2)
        );
        let first = result.first_violation.as_ref().unwrap();
        assert_eq!(first.origin.unwrap().index, 1);
        assert_eq!(first.failure.index, 2);
        let mut text = String::new();
        render(&[result], &mut text);
        for expected in [
            r#""a\nb""#,
            r#""y\r[2]""#,
            "min=0.0",
            "max=1.0",
            "violations=2",
            "value=1.0000000000000002",
            "Later violations are counted",
        ] {
            assert!(text.contains(expected), "{text}");
        }
        let initial = on(&check, &[(0.0, -1.0, 0.0)]);
        let evidence = &json!(initial)["first_violation"];
        assert!(evidence.get("origin").is_none());
        assert_eq!(evidence["failure"]["index"], 0);
    }

    #[test]
    fn use_the_represented_sum_even_when_subtraction_rounds_down() {
        let end = 1.0f64 + 0.2;
        assert!(end - 1.0 < 0.2);
        for (time, pulse_status, response_status) in [
            (end.next_down(), "fail", "pass"),
            (end, "pass", "pass"),
            (end.next_up(), "pass", "fail"),
        ] {
            assert_eq!(
                on(&pulse(0.2), &[(0., 0., 0.), (1., 1., 0.), (time, 0., 0.)]).status,
                pulse_status
            );
            assert_eq!(
                on(
                    &response(0.2),
                    &[(0., 0., 0.), (1., 0., 1.), (time, 1., 0.)]
                )
                .status,
                response_status
            );
        }
        assert_eq!(on(&pulse(1.), &[(0., 1., 0.), (1., 1., 0.)]).status, "pass");
        assert_eq!(on(&pulse(1.), &[(0., 1., 0.)]).status, "inconclusive");
        assert_eq!(on(&pulse(1.), &[(0., 0., 0.)]).status, "not_exercised");
    }

    #[test]
    fn short_pulses_survive_an_unfinished_final_high() {
        let check = pulse(1.0);
        let result = on(
            &check,
            &[
                (0., 1., 0.),
                (0.5, 0., 0.),
                (1., 1., 0.),
                (1.5, 0., 0.),
                (2., 1., 0.),
            ],
        );
        assert_eq!(
            (result.status, result.activations, result.violations),
            ("fail", 3, 2)
        );
        assert!(result.reason.unwrap().contains("row 4"));
        let first = result.first_violation.unwrap();
        assert_eq!(first.origin.unwrap().index, 0);
        assert_eq!(first.failure.index, 1);
        assert_eq!(first.duration, Some(0.5));
    }

    #[test]
    fn response_deadlines_are_independent_inclusive_and_allow_same_row() {
        assert_eq!(on(&response(0.), &[(0., 1., 1.)]).status, "pass");
        assert_eq!(on(&response(0.), &[(0., 0., 1.)]).status, "fail");
        assert_eq!(on(&response(1.), &[(0., 0., 1.)]).status, "inconclusive");
        assert_eq!(on(&response(1.), &[(0., 1., 0.)]).status, "not_exercised");
        let check = response(1.);
        let mut rows = [(0., 0., 1.), (0.25, 0., 0.), (0.5, 0., 1.), (1., 1., 1.)];
        let pass = on(&check, &rows);
        assert_eq!((pass.status, pass.activations), ("pass", 2));
        rows[3] = (1.25, 1., 1.);
        let late = on(&check, &rows);
        assert_eq!(
            (late.status, late.violations, late.reason),
            ("fail", 1, None)
        );
        assert_eq!(
            json!(late.first_violation),
            json!({
                "origin":{"case":"baseline","check":"handover","index":0,"time":0.0,"signal":output("fault"),"value":1.0},
                "failure":{"case":"baseline","check":"handover","index":3,"time":1.25,"signal":output("run"),"value":1.0},
                "deadline":1.0
            })
        );
        rows[3] = (1., 0., 1.);
        let waiting = on(&check, &rows);
        assert_eq!((waiting.status, waiting.violations), ("fail", 1));
        assert!(waiting.reason.unwrap().contains("row 2"));
    }

    #[test]
    fn a_late_sample_can_close_thousands_of_distinct_waits() {
        let mut rows: Vec<_> = (0..10_000)
            .map(|i| (i as f64, 0., (i % 2) as f64))
            .collect();
        rows.push((20_000., 1., 0.));
        let check = response(10_000.);
        let result = on(&check, &rows);
        assert_eq!((result.activations, result.violations), (5000, 5000));
        assert_eq!(result.first_violation.unwrap().failure.index, 10_000);
    }

    #[test]
    fn invalid_boolean_missing_slot_and_step_limit_end_coverage() {
        let check = response(1.);
        for bad in [
            sample(1., &[0., 1.0f64.next_up()]),
            sample(1., &[0., 0.5]),
            sample(1., &[0.]),
            sample(1., &[2., 0.]),
        ] {
            let result = check.evaluate(
                "c",
                &[sample(0., &[0., 1.]), bad, sample(2., &[0., 1.])],
                None,
                |s| Ok(usize::from(s.member == "fault")),
            );
            assert_eq!((result.status, result.violations), ("inconclusive", 0));
            assert!(result.reason.unwrap().contains("row 1"));
        }
        let short = pulse(1.);
        let trace = [
            sample(0., &[1.]),
            sample(0.5, &[0.]),
            sample(1., &[]),
            sample(1.5, &[1.]),
        ];
        let result = short.evaluate("c", &trace, Some("failed"), |_| Ok(0));
        assert_eq!(
            (result.status, result.activations, result.violations),
            ("fail", 1, 1)
        );
        let reason = result.reason.unwrap();
        assert!(reason.contains("failed") && reason.contains("row 2"));
        for value in [0., 1.] {
            let result = short.evaluate(
                "c",
                &[sample(0., &[value]), sample(2., &[value])],
                Some("step_limit"),
                |_| Ok(0),
            );
            assert_eq!(result.status, "inconclusive");
        }
    }

    #[test]
    fn unrepresentable_thresholds_do_not_pass() {
        for (time, seconds) in [(1., f64::EPSILON / 4.), (f64::MAX, f64::MAX)] {
            for check in [pulse(seconds), response(seconds)] {
                let result = on(&check, &[(0., 0., 0.), (time, 1., 1.)]);
                assert_eq!(result.status, "inconclusive");
                assert!(result.reason.unwrap().contains("unrepresentable"));
            }
        }
        // A later unrepresentable deadline cannot suppress an earlier, measurable miss.
        let check = response(f64::MAX);
        for rise in [f64::MAX / 2.0, f64::MAX] {
            let mut rows = vec![(0., 0., 1.), (1., 0., 0.), (rise, 0., 1.)];
            if rise < f64::MAX {
                rows.push((f64::MAX, 0., 1.));
            }
            let result = on(&check, &rows);
            assert_eq!((result.status, result.violations), ("fail", 1));
            assert!(result.reason.unwrap().contains("unrepresentable"));
        }
    }

    #[test]
    fn exact_aliases_vector_lanes_and_disabled_boundaries_use_recorded_slots() {
        fn fixture(source: &str) -> CompactRun<Solver> {
            let diagram = CompiledDiagram::compile(&Document::from_json(source).unwrap()).unwrap();
            CompactRun::new_compact(diagram, Solver::Euler, 0.25).unwrap()
        }
        let vectors = fixture(include_str!("../../../tests/fixtures/vector_feedback.json"));
        let lanes = parse_checks(json!([
            {"kind":"range","name":"first","signal":{"instance":["link"],"member":"bus[1]"},"min":3,"max":3},
            {"kind":"range","name":"second","signal":{"instance":["link","pack"],"member":"bus[2]"},"min":0},
            {"kind":"range","name":"missing","signal":{"instance":["link"],"member":"bus"},"min":0}
        ]));
        let results = evaluate(&lanes, "v", &vectors, None);
        assert_eq!(results[0].status, "pass");
        let row = results[1].first_violation.as_ref().unwrap().failure;
        assert_eq!(row.value, -2.);
        assert_eq!(row.signal.instance, ["link", "pack"]);
        assert_eq!(row.signal.member, "bus[2]");
        assert_eq!(results[2].status, "inconclusive");

        let mut disabled = fixture(include_str!("../../../tests/fixtures/disabled_branch.json"));
        disabled.pause();
        disabled
            .edit_parameter(
                &QualifiedName {
                    instance: vec!["Source".into()],
                    member: "value".into(),
                },
                5.,
            )
            .unwrap();
        let checks = parse_checks(json!([
            {"kind":"range","name":"alias","signal":{"instance":["Shell"],"member":"effective"},"max":3},
            {"kind":"range","name":"boundary","signal":{"instance":["Shell","Bypass"],"member":"out"},"min":3,"max":3},
            {"kind":"range","name":"inactive","signal":{"instance":["Shell","Bypass","Integral"],"member":"y"},"min":0}
        ]));
        let results = evaluate(&checks, "b", &disabled, None);
        assert_eq!(results[0].status, "pass");
        assert_eq!(results[1].status, "pass");
        assert_eq!(results[2].status, "inconclusive");
        assert!(results[2].reason.as_ref().unwrap().contains("disabled"));
    }
}
