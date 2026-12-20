use serde_json::json;
use std::fs;
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

const SWITCH: &str = include_str!("fixtures/logic_switch.json");
const DORMANT: &str = include_str!("fixtures/subsystem_parameter_dormant.json");
const EULER: &[&str] = &["--solver", "euler", "--step", "1", "--steps", "2"];

fn preview(model: &str, plan: Option<&str>, args: &[&str]) -> Output {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let root = std::env::temp_dir().join(format!(
        "rt-sym-preview-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    fs::write(root.join("model.json"), model).unwrap();
    // Even a neighboring plan is ignored without --experiment.
    fs::write(
        root.join("model_experiment.json"),
        plan.unwrap_or("invalid"),
    )
    .unwrap();
    let compiler = root.join("unexpected-rustc");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::write(&compiler, "#!/bin/sh\n: > compiler-called\nexit 1\n").unwrap();
        fs::set_permissions(&compiler, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let before = fs::read_dir(&root).unwrap().count();
    let mut command = Command::new(env!("CARGO_BIN_EXE_rt-sym-export"));
    command
        .current_dir(&root)
        .env("RUSTC", compiler)
        .arg("--preview")
        .args(args);
    if plan.is_some() {
        command.args(["--experiment", "model_experiment.json"]);
    }
    let result = command.arg("model.json").output().unwrap();
    assert_eq!(fs::read_dir(&root).unwrap().count(), before, "{result:?}");
    fs::remove_dir_all(&root).unwrap();
    result
}

fn report(output: Output) -> String {
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout).unwrap()
}

fn rejected(output: Output, expected: &str) {
    assert!(!output.status.success(), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stderr).contains(expected),
        "{output:?}"
    );
}

#[test]
fn station_isolates_event_location_and_omitted_writes() {
    let text = report(preview(
        include_str!("../examples/three_reservoir_station.json"),
        Some(include_str!(
            "../examples/three_reservoir_station_experiment.json"
        )),
        &[
            "--target", "wasm", "--solver", "rk4", "--step", "0.015625", "--steps", "256",
        ],
    ));
    assert!(text.contains("wasm | rk4, 256 host steps of 0.015625 s"));
    assert!(
        text.contains(r#"0.5 s | parameter ["Station control"]."primary_available" = 0 | saved 1"#)
    );
    assert!(
        text.contains(r#"2.5 s | parameter ["Station control"]."primary_available" = 1 | saved 1"#)
    );
    assert!(text.contains("host complete | last accepted index 256 at 4 s"));
    assert!(text.contains("events complete | last accepted index 257 at 4 s"));
    assert!(text.contains("planned complete | last accepted index 257 at 4 s"));
    let trips: Vec<_> = text
        .lines()
        .filter(|line| line.contains("receiver_high"))
        .collect();
    assert_eq!(trips.len(), 3);
    for (line, (index, expected)) in
        trips
            .iter()
            .zip([(170, 2.65625), (170, 2.6513015), (225, 3.5001005)])
    {
        let (_, time) = line
            .split_once(&format!("first 0->1 at index {index}, "))
            .unwrap();
        let time: f64 = time.strip_suffix(" s").unwrap().parse().unwrap();
        assert!((time - expected).abs() < 2e-7, "{line}");
    }
    let standby: Vec<_> = text
        .lines()
        .filter(|line| line.contains("Standby pump running"))
        .collect();
    assert_eq!(standby.len(), 3);
    assert!(standby[..2].iter().all(|line| {
        !line.contains("initial high") && line.ends_with("no rise in accepted rows")
    }));
    assert!(standby[2].ends_with("first 0->1 at index 64, 1 s"));
    assert!(text.contains("First extra boundary in events at index 170"));
    assert!(text.contains("First output difference at 4 s"));
    assert!(text.contains("First output difference at 0.5 s"));
}

#[test]
fn no_plan_compares_only_shared_times_and_uses_the_actual_host_endpoint() {
    let text = report(preview(SWITCH, None, EULER));
    assert!(text.contains("native | euler"));
    assert!(text.contains("No experiment supplied"));
    assert!(!text.contains("planned"));
    assert!(text.contains("First extra boundary in events at index 1, 0.5 s"));
    assert!(text.contains("No output difference at shared times"));

    let decimal = report(preview(
        SWITCH,
        None,
        &["--solver", "rk4", "--step", "0.1", "--steps", "10"],
    ));
    assert_eq!(
        decimal.matches("index 10 at 0.9999999999999999 s").count(),
        2
    );
}

#[test]
fn neighboring_binary64_times_are_separate_boundaries() {
    let plan = json!({
        "kind":"rt-sym-experiment","version":1,
        "writes":[{"time":0.9999999999999999,"value":2,
            "target":{"kind":"parameter","path":["Threshold"],"member":"value"}}]
    });
    let text = report(preview(
        SWITCH,
        Some(&plan.to_string()),
        &["--solver", "euler", "--step", "0.5", "--steps", "2"],
    ));
    assert!(
        text.contains("First extra boundary in planned at index 2, 0.9999999999999999 s"),
        "{text}"
    );
    assert!(text.contains("First output difference at 1 s"));
    assert!(text.contains(r#"["Choose"]."y" | events[2] = 7, planned[3] = -3"#));
}

#[test]
fn time_zero_changes_only_the_plan_and_a_later_rise_is_distinct_from_initial_high() {
    let write = |time, value| {
        json!({
            "target": {"kind":"parameter","path":["a"],"member":"value"}, "time":time,"value":value
        })
    };
    let plan = json!({
        "kind":"rt-sym-experiment","version":1,
        "writes":[write(1,0),write(0,1),write(2,1),write(3,0)],
        "alarms":[{"name":"source","signal":{"instance":["a"],"member":"y"}}]
    });
    let text = report(preview(DORMANT, Some(&plan.to_string()), EULER));
    assert!(text.contains(r#"0 s | parameter ["a"]."value" = 1 | saved 3"#));
    assert!(text.contains(r#"3 s | parameter ["a"]."value" = 0 | saved 3 | beyond preview"#));
    assert_eq!(
        text.matches("missing evidence (non-Boolean 3 at index 0")
            .count(),
        2
    );
    assert!(text.contains("initial high at index 0, 0 s | first 0->1 at index 2, 2 s"));
    assert!(text
        .contains(r#"First output difference at 0 s | ["a"]."y" | events[0] = 3, planned[0] = 1"#));
}

#[test]
fn direct_disabled_outputs_remain_readable_while_missing_and_dormant_probes_do_not() {
    let plan = json!({
        "kind":"rt-sym-experiment","version":1,"writes":[],
        "alarms":[
            {"name":"unknown","signal":{"instance":["missing"],"member":"y"}},
            {"name":"disabled","signal":{"instance":["arm","disabled / branch","axis / A","scale / β[1]"],"member":"y"}},
            {"name":"zero","signal":{"instance":["arm","disabled / branch","idle fixed"],"member":"y"}},
            {"name":"analog","signal":{"instance":["b"],"member":"y"}}
        ]
    });
    let text = report(preview(DORMANT, Some(&plan.to_string()), EULER));
    for evidence in [
        "unknown output",
        "inside a disabled placement",
        "non-Boolean -2",
    ] {
        assert_eq!(text.matches(evidence).count(), 3, "{text}");
    }
    assert_eq!(text.matches("missing evidence").count(), 9);
    assert_eq!(text.matches("no rise").count(), 3);
    assert!(text
        .lines()
        .filter(|line| line.contains("no rise"))
        .all(|line| line.contains("idle fixed")));
    assert!(!text.contains("0->1"));
}

#[test]
fn failed_event_startup_preserves_the_host_and_allows_a_time_zero_repair() {
    let model = json!({
        "version":1,
        "definitions":{
            "constant":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],
                        "parameters":{"value":1},"initial_state":{}},
            "sr":{"kind":"built_in","operation":"sr_latch","inputs":["set","reset"],"outputs":["y"],
                  "parameters":{"initial":0},"initial_state":{}}
        },
        "root":{
            "instances":{
                "One":{"definition":"constant","parameters":{},"initial_state":{}},
                "Latch":{"definition":"sr","parameters":{},"initial_state":{}}
            },
            "connections":[
                {"source":{"instance":"One","port":"y"},"destination":{"instance":"Latch","port":"set"}},
                {"source":{"instance":"Latch","port":"y"},"destination":{"instance":"Latch","port":"reset"}}
            ]
        }
    });
    let plan = json!({
        "kind":"rt-sym-experiment","version":1,
        "writes":[{"time":0,"value":0,"target":{"kind":"parameter","path":["One"],"member":"value"}}],
        "alarms":[{"name":"input","signal":{"instance":["One"],"member":"y"}}]
    });
    let output = preview(&model.to_string(), Some(&plan.to_string()), EULER);
    let text = String::from_utf8_lossy(&output.stdout);
    for expected in [
        r#"0 s | parameter ["One"]."value" = 0 | saved 1"#,
        "host complete | last accepted index 2 at 2 s",
        "initial high at index 0",
        "events incomplete | no accepted rows",
        "missing evidence (no accepted rows)",
        "host vs events unavailable",
        "planned complete | last accepted index 2 at 2 s",
        "events vs planned unavailable",
    ] {
        assert!(text.contains(expected), "{text}");
    }
    rejected(output, "events initialization failed");
}

#[test]
fn exhaustion_and_overflow_report_the_last_accepted_extent() {
    let output = preview(
        SWITCH,
        None,
        &["--solver", "euler", "--step", "1", "--steps", "10000"],
    );
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("host complete | last accepted index 10000 at 10000 s"));
    assert!(text.contains("events incomplete (10000 steps exhausted before 10000 s)"));
    assert!(text.contains("last accepted index 10000 at 9999.5 s"));
    rejected(output, "preview incomplete");
    let plan = json!({
        "kind":"rt-sym-experiment","version":1,"writes":[],
        "alarms":[{"name":"step","signal":{"instance":["Step"],"member":"y"}}]
    });
    let overflow = preview(
        SWITCH,
        Some(&plan.to_string()),
        &["--solver", "euler", "--step", "1e308", "--steps", "2"],
    );
    let text = String::from_utf8_lossy(&overflow.stdout);
    assert!(text.contains("first 0->1 at index 1, "));
    assert!(text.contains("Comparisons skipped"));
    rejected(overflow, "host incomplete at index 1");
}

#[test]
fn rejects_unsupported_host_options_and_invalid_plans() {
    for (solver, step, count, expected) in [
        ("dopri5", "1", "1", "unsupported standalone solver"),
        ("rk4", "NaN", "1", "finite positive"),
        ("rk4", "inf", "1", "finite positive"),
        ("rk4", "0", "1", "finite positive"),
        ("rk4", "-1", "1", "finite positive"),
        ("rk4", "1", "0", "between 1 and 10000"),
        ("rk4", "1", "10001", "between 1 and 10000"),
    ] {
        rejected(
            preview(
                SWITCH,
                None,
                &["--solver", solver, "--step", step, "--steps", count],
            ),
            expected,
        );
    }
    rejected(
        preview(SWITCH, None, &["--target", "adaptive"]),
        "unsupported export target",
    );
    rejected(
        preview(SWITCH, None, &["--step", "1", "--step", "2"]),
        "duplicate",
    );
    rejected(
        preview(SWITCH, None, &["destination"]),
        "no output directory",
    );
    rejected(
        preview(SWITCH, Some("{}"), EULER),
        "invalid experiment plan",
    );
    rejected(
        preview(
            SWITCH,
            None,
            &[
                "--solver",
                "rk4",
                "--step",
                "0.1",
                "--steps",
                "1",
                "--experiment",
                "missing.json",
            ],
        ),
        "could not read experiment missing.json",
    );
    let invalid = json!({"kind":"rt-sym-experiment","version":1, "writes":[
        {"target":{"kind":"project_variable","name":"missing"},"time":4,"value":1}
    ]});
    rejected(
        preview(SWITCH, Some(&invalid.to_string()), EULER),
        "unknown project variable",
    );
}
