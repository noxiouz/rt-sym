#![cfg(unix)]

use rt_sym::diagram::standalone::{export_native, export_wasm};
use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::Run;
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::Document;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};

#[path = "../src/bin/export_preview/fixed.rs"]
mod fixed;
#[path = "fixtures/unit_delay_models.rs"]
mod unit_delay_models;

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        loop {
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let path =
                std::env::temp_dir().join(format!("rtsym-native-{}-{id}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Self(path),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => panic!("could not create test directory: {error}"),
            }
        }
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn checked(command: &mut Command) -> Output {
    let output = command
        .output()
        .unwrap_or_else(|err| panic!("{command:?}: {err}"));
    assert!(
        output.status.success(),
        "{command:?}: {}\n{}",
        output.status,
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

fn build_native_host(root: &Path, header: &Path, host_source: &str) -> PathBuf {
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR"));
    let host = root.join("host");
    let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
    let mut build = Command::new(compiler);
    build
        .args(["-std=c11", "-Wall", "-Wextra", "-Werror"])
        .arg("-I")
        .arg(header)
        .arg("-I")
        .arg(checkout.join("examples/native"))
        .arg(checkout.join(host_source))
        .arg("-o")
        .arg(&host)
        .arg("-lm");
    if cfg!(target_os = "linux") {
        build.arg("-ldl");
    }
    checked(&mut build);
    host
}

fn run_moved_artifact(root: &Path, library: &Path, host_source: &str, args: &[&str]) -> String {
    let header = library.parent().unwrap();
    let host = build_native_host(root, header, host_source);
    let isolated = root.join("isolated");
    fs::create_dir(&isolated).unwrap();
    let moved_host = isolated.join("host");
    let moved_library = isolated.join(library.file_name().unwrap());
    fs::rename(host, &moved_host).unwrap();
    fs::rename(library, &moved_library).unwrap();
    fs::remove_dir_all(header).unwrap();
    // The separate host starts with only its native binary and the moved library.
    assert_eq!(fs::read_dir(&isolated).unwrap().count(), 2);
    let output = checked(
        Command::new(moved_host)
            .arg(moved_library)
            .args(args)
            .current_dir(isolated)
            .env_clear(),
    );
    String::from_utf8(output.stdout).unwrap()
}

fn named(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|segment| (*segment).into()).collect(),
        member: member.into(),
    }
}

fn rows(text: &str) -> Vec<Vec<f64>> {
    text.lines()
        .map(|line| {
            line.split_whitespace()
                .map(|value| value.parse().unwrap())
                .collect()
        })
        .collect()
}

const STATION: &str = include_str!("../examples/three_reservoir_station.json");
const STATION_STEP: f64 = 1.0 / 64.0;
const STATION_STEPS: usize = 256;

fn check_station_preview<S: Stepper>(
    document: &Document,
    stepper: S,
    output: Output,
    encode: fn(&str) -> String,
) {
    #[derive(serde::Deserialize)]
    struct HostRow {
        status: i32,
        time: f64,
        signal: Vec<(Vec<String>, String, f64)>,
    }

    let (run, status) = fixed::host_run(document, stepper, STATION_STEP, STATION_STEPS).unwrap();
    status.unwrap();
    assert_eq!(run.trace().len(), STATION_STEPS + 1);
    let columns: Vec<_> = run
        .names()
        .signals
        .iter()
        .map(|(name, &slot)| {
            let path: Vec<_> = name.instance.iter().map(|part| encode(part)).collect();
            ((path, encode(&name.member)), name, slot)
        })
        .collect();
    assert_eq!(
        columns.len(),
        56,
        "37 leaf outputs and 19 subsystem aliases"
    );
    let mut rows = serde_json::Deserializer::from_slice(&output.stdout).into_iter::<HostRow>();
    for (index, sample) in run.trace().iter().enumerate() {
        let row = rows.next().expect("missing host row").unwrap();
        assert_eq!(row.status, 0, "host row {index}");
        assert_eq!(row.time, index as f64 * STATION_STEP);
        assert_eq!(row.time, sample.time);
        assert_eq!(row.signal.len(), columns.len());
        let readings: BTreeMap<_, _> = row
            .signal
            .into_iter()
            .map(|(path, member, value)| ((path, member), value))
            .collect();
        for (key, name, slot) in &columns {
            let actual = readings
                .get(key)
                .unwrap_or_else(|| panic!("missing {name} at row {index}"));
            let expected = sample.snapshot[*slot];
            assert!(
                (actual - expected).abs() <= 1e-12,
                "{name} at row {index}: host {actual}, preview {expected}"
            );
        }
    }
    assert!(rows.next().is_none(), "unexpected extra host row");
}

#[test]
fn native_station_matches_every_preview_row() {
    let root = Scratch::new();
    let document = Document::from_json(STATION).unwrap();
    let bundle = root.0.join("native");
    let library = export_native(&document, &bundle).unwrap();
    let host = build_native_host(&root.0, &bundle, "tests/fixtures/native_wasm_host.c");
    let run = |solver: &str| {
        checked(
            Command::new(&host)
                .arg(&library)
                .arg(solver)
                .args(vec![format!("1:{STATION_STEP}"); STATION_STEPS]),
        )
    };
    // The C fixture prints each UTF-8 name segment as hexadecimal bytes.
    let hex = |part: &str| part.bytes().map(|byte| format!("{byte:02x}")).collect();
    check_station_preview(&document, ForwardEuler, run("euler"), hex);
    check_station_preview(&document, RungeKutta4, run("rk4"), hex);
}

#[test]
#[ignore = "requires rustc target wasm32-unknown-unknown and Node.js"]
fn wasm_target_station_matches_every_preview_row() {
    let root = Scratch::new();
    let document = Document::from_json(STATION).unwrap();
    let bundle = root.0.join("wasm");
    export_wasm(&document, &bundle).unwrap();
    for (name, source) in [
        ("wasm_cases.mjs", include_str!("fixtures/wasm_cases.mjs")),
        (
            "station_host.mjs",
            include_str!("fixtures/station_host.mjs"),
        ),
    ] {
        fs::write(bundle.join(name), source).unwrap();
    }
    let node = std::env::var_os("NODE").unwrap_or_else(|| "node".into());
    let run = |solver: &str| {
        checked(
            Command::new(&node)
                .current_dir(&bundle)
                .args(["station_host.mjs", solver])
                .arg(STATION_STEP.to_string())
                .arg(STATION_STEPS.to_string()),
        )
    };
    check_station_preview(&document, ForwardEuler, run("euler"), str::to_owned);
    check_station_preview(&document, RungeKutta4, run("rk4"), str::to_owned);
}

#[test]
fn native_equation_functions_match_compiled_outputs_and_retry_after_failure() {
    let ordinary = include_str!("fixtures/equation_functions.json");
    let rollback = include_str!("fixtures/equation_function_rollback.json");
    for (name, solver) in [
        ("euler", &ForwardEuler as &dyn Stepper),
        ("rk4", &RungeKutta4),
    ] {
        for (model, fail) in [(ordinary, false), (rollback, true)] {
            let root = Scratch::new();
            let document = Document::from_json(model).unwrap();
            let library = export_native(&document, root.0.join("export")).unwrap();
            let steps = if fail {
                &[name, "1:1", "1:0.25"][..]
            } else {
                &[name, "1:0.5"][..]
            };
            let transcript = run_moved_artifact(
                &root.0,
                &library,
                "tests/fixtures/native_wasm_host.c",
                steps,
            );
            let records: Vec<Value> = transcript
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
            assert_eq!(records.len(), if fail { 3 } else { 2 });
            let mut diagram = CompiledDiagram::compile(&document).unwrap();
            let state = diagram.initial_state().to_vec();
            let initial = diagram.restart(0.0, &state).unwrap();
            if fail {
                let mut expected_failure = records[0].clone();
                expected_failure["status"] = json!(3);
                assert_eq!(records[1], expected_failure);
            }
            let accepted = advance(
                &mut diagram,
                solver,
                0.0,
                &state,
                if fail { 0.25 } else { 0.5 },
            )
            .unwrap();
            for (report, time, values, snapshot) in [
                (&records[0], 0.0, &state, &initial),
                (
                    records.last().unwrap(),
                    accepted.time,
                    &accepted.state,
                    &accepted.snapshot,
                ),
            ] {
                assert_eq!(report["status"], 0);
                assert_eq!(report["time"], time);
                for (kind, expected) in [
                    (
                        "signal",
                        snapshot.signals.values().copied().collect::<Vec<_>>(),
                    ),
                    ("state", values.clone()),
                ] {
                    let readings = report[kind].as_array().unwrap();
                    assert_eq!(readings.len(), expected.len());
                    for (reading, expected) in readings.iter().zip(expected) {
                        let actual = reading[2].as_f64().unwrap();
                        assert!((actual - expected).abs() < 1e-12, "{reading}: {expected}");
                    }
                }
            }
        }
    }
}

#[test]
fn native_switch_preserves_the_boundary_after_an_invalid_control() {
    let model = include_str!("fixtures/logic_switch_rollback.json");
    for solver in ["euler", "rk4"] {
        let root = Scratch::new();
        let library =
            export_native(&Document::from_json(model).unwrap(), root.0.join("export")).unwrap();
        let transcript = run_moved_artifact(
            &root.0,
            &library,
            "tests/fixtures/native_wasm_host.c",
            &[solver, "1:0.25", "1:0.125"],
        );
        let reports: Vec<Value> = transcript
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(reports.len(), 3);
        assert_eq!(reports[0]["status"], 0);
        assert_eq!(reports[0]["time"], 0.0);
        let mut expected_failure = reports[0].clone();
        expected_failure["status"] = json!(3);
        assert_eq!(reports[1], expected_failure);
        assert_eq!(reports[2]["status"], 0);
        assert_eq!(reports[2]["time"], 0.125);
        assert!((reports[2]["state"][0][2].as_f64().unwrap() + 0.375).abs() < 1e-12);
    }
}

#[test]
fn native_sampled_control_rolls_back_when_the_final_graph_fails() {
    let model = include_str!("fixtures/sampled_controls_rollback.json");
    for solver in ["euler", "rk4"] {
        let root = Scratch::new();
        let library =
            export_native(&Document::from_json(model).unwrap(), root.0.join("export")).unwrap();
        let transcript = run_moved_artifact(
            &root.0,
            &library,
            "tests/fixtures/native_wasm_host.c",
            &[solver, "1:0.25", "1:0.125"],
        );
        let reports: Vec<Value> = transcript
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(reports.len(), 3);
        assert_eq!(reports[0]["status"], 0);
        assert_eq!(reports[0]["time"], 0.0);
        let mut failed = reports[0].clone();
        failed["status"] = json!(3);
        assert_eq!(reports[1], failed);
        assert_eq!(reports[2]["status"], 0);
        assert_eq!(reports[2]["time"], 0.125);
        assert_eq!(reports[2]["state"][0][2], 0.125);
    }
}

fn dc_motor_check<S: Stepper>(solver_name: &str, solver: S) {
    let document = Document::from_json(include_str!("../examples/dc_motor.json")).unwrap();
    let root = Scratch::new();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let transcript = run_moved_artifact(
        &root.0,
        &library,
        "examples/native/dc_motor_host.c",
        &[solver_name],
    );
    let (header, readings) = transcript.split_once('\n').unwrap();
    assert_eq!(header, "index time_s angle_ref_rad angle_rad speed_ref_rad_s speed_rad_s current_ref_A current_A voltage_V load_Nm");
    let native = rows(readings);
    let columns = [
        ("Command", "y"),
        ("DC Motor", "angle"),
        ("Position Loop", "speed ref"),
        ("DC Motor", "speed"),
        ("Speed Loop", "amps ref"),
        ("DC Motor", "current"),
        ("Current Loop", "voltage"),
        ("Load Step", "y"),
    ]
    .map(|(path, member)| named(&[path], member));
    let indices = [0, 384, 1536, 1600, 3072];
    assert_eq!(native.len(), indices.len());
    let diagram = CompiledDiagram::compile(&document).unwrap();
    let mut run = Run::new(diagram, solver, 1.0 / 1024.0).unwrap();
    for _ in 0..3072 {
        run.step().unwrap();
    }
    assert_eq!(run.trace().len(), 3073);
    for (row, index) in native.into_iter().zip(indices) {
        let accepted = &run.trace()[index];
        assert_eq!(row.len(), columns.len() + 2);
        assert_eq!(row[0], index as f64);
        assert_eq!(row[1], accepted.time);
        for (actual, signal) in row[2..].iter().zip(&columns) {
            assert_eq!(
                *actual, accepted.snapshot.signals[signal],
                "{signal} at index {index}"
            );
        }
    }
}

#[test]
fn dc_motor_moved_native_library_matches_rust_scope_pairs_and_voltage() {
    dc_motor_check("euler", ForwardEuler);
    dc_motor_check("rk4", RungeKutta4);
}

#[test]
fn native_sampled_signal_matches_both_solvers_and_variable_step_boundaries() {
    let y = named(&["wave", "source"], "y");
    let fixture = include_str!("fixtures/sampled_signal_integrator.json");
    for mode in 0..=1 {
        let root = Scratch::new();
        let mut data: Value = serde_json::from_str(fixture).unwrap();
        data["definitions"]["profile"]["parameters"]["interpolation"] = json!(mode);
        let document = Document::from_json(&data.to_string()).unwrap();
        let library = export_native(&document, root.0.join("export")).unwrap();
        let samples = rows(&run_moved_artifact(
            &root.0,
            &library,
            "tests/fixtures/native_sampled_signal.c",
            &["ordinary"],
        ));
        let middle = if mode == 0 { 4.0 } else { 2.0 };
        let mut samples = samples.iter();
        for (solver, stepper) in [&ForwardEuler as &dyn Stepper, &RungeKutta4]
            .into_iter()
            .enumerate()
        {
            let expected_integral = match (mode, solver) {
                (0, 0) => [0.0, 1.0, 3.0, 1.0],
                (0, _) => [0.0, 7.0 / 6.0, 19.0 / 6.0, 7.0 / 6.0],
                (1, 0) => [0.0, 1.0, 2.0, 0.0],
                _ => [0.0, 1.0, 17.0 / 6.0, 5.0 / 6.0],
            };
            for (schedule, steps) in [&[0.5; 3][..], &[0.25; 6], &[0.125, 0.125, 0.5, 0.25]]
                .into_iter()
                .enumerate()
            {
                let mut diagram = CompiledDiagram::compile(&document).unwrap();
                let mut time = 0.0;
                let mut state = vec![0.0];
                let start = diagram.restart(time, &state).unwrap();
                assert_eq!(samples.next().unwrap(), &[0.0, start.signals[&y], 0.0]);
                for (index, &elapsed) in steps.iter().enumerate() {
                    let step = advance(&mut diagram, stepper, time, &state, elapsed).unwrap();
                    let actual = samples.next().unwrap();
                    assert_eq!(
                        actual,
                        &[step.time, step.snapshot.signals[&y], step.state[0]]
                    );
                    match schedule {
                        0 => assert!((actual[2] - expected_integral[index + 1]).abs() < 1e-12),
                        1 => assert_eq!(actual[1], [2.0, middle, 6.0, -4.0, -4.0, -4.0][index]),
                        _ => assert_eq!(
                            (actual[0], actual[1]),
                            [(0.125, 2.0), (0.25, 2.0), (0.75, 6.0), (1.0, -4.0)][index]
                        ),
                    }
                    (time, state) = (step.time, step.state);
                }
            }
        }
        assert!(samples.next().is_none());
    }
}

#[test]
fn native_sampled_signal_preserves_extreme_interpolation_and_adjacent_knots() {
    let h = 2.0_f64.powi(1023);
    let adjacent = 1.0 + f64::EPSILON;
    for (kind, points, expected) in [
        (
            "extreme",
            [(-h, -h), (h, h)],
            vec![[0.0, 0.0, 0.0], [h / 2.0, h / 2.0, 0.0]],
        ),
        (
            "adjacent",
            [(1.0, -1.0), (adjacent, 7.0)],
            vec![[0.0, -1.0, 0.0], [1.0, -1.0, 0.0], [adjacent, 7.0, 0.0]],
        ),
    ] {
        let root = Scratch::new();
        let mut data: Value =
            serde_json::from_str(include_str!("fixtures/sampled_signal_integrator.json")).unwrap();
        data["root"]["instances"]
            .as_object_mut()
            .unwrap()
            .remove("integral");
        data["root"]["connections"] = json!([]);
        data["definitions"]["profile"]["parameters"] = json!({
            "interpolation": 0, "t0": points[0].0, "v0": points[0].1, "t1": points[1].0, "v1": points[1].1,
        });
        let document = Document::from_json(&data.to_string()).unwrap();
        let library = export_native(&document, root.0.join("export")).unwrap();
        let samples = rows(&run_moved_artifact(
            &root.0,
            &library,
            "tests/fixtures/native_sampled_signal.c",
            &[kind],
        ));
        assert_eq!(samples, expected.repeat(2));
    }
}

#[test]
fn native_sine_uses_solver_trial_times_and_rolls_back_nonfinite_candidates() {
    let source = include_str!("fixtures/sine_integrator.json");
    let y = named(&["wave", "sine"], "y");
    for mode in ["ordinary", "overflow"] {
        let root = Scratch::new();
        let mut data: Value = serde_json::from_str(source).unwrap();
        if mode == "overflow" {
            let h = 1.5 * 2.0_f64.powi(1023);
            data["definitions"]["sine"]["parameters"] = json!({
                "amplitude": h, "offset": h, "frequency": 1.0, "phase": -std::f64::consts::FRAC_PI_2,
            });
        }
        let document = Document::from_json(&data.to_string()).unwrap();
        let library = export_native(&document, root.0.join("export")).unwrap();
        let args: &[&str] = if mode == "overflow" { &[mode] } else { &[] };
        let samples = rows(&run_moved_artifact(
            &root.0,
            &library,
            "tests/fixtures/native_sine.c",
            args,
        ));
        assert_eq!(samples.len(), 6);
        for (index, stepper) in [&ForwardEuler as &dyn Stepper, &RungeKutta4]
            .into_iter()
            .enumerate()
        {
            let mut diagram = CompiledDiagram::compile(&document).unwrap();
            let start = diagram.restart(0.0, &[0.0]).unwrap();
            let actual = &samples[index * 3..index * 3 + 3];
            assert_eq!(actual[0], [0.0, start.signals[&y], 0.0]);
            if mode == "overflow" {
                let retry = advance(&mut diagram, stepper, 0.0, &[0.0], 0.125).unwrap();
                let expected = [retry.time, retry.snapshot.signals[&y], retry.state[0]];
                assert_eq!(actual[2], expected);
                if index == 0 {
                    assert_eq!(actual[1], [1.0, 0.0, 0.0]);
                } else {
                    assert_eq!(actual[1], expected);
                }
            } else {
                let mut time = 0.0;
                let mut state = vec![0.0];
                for (row, integral) in actual[1..]
                    .iter()
                    .zip([if index == 0 { 1.0 } else { 2.0 }, 2.0])
                {
                    let step = advance(&mut diagram, stepper, time, &state, 0.5).unwrap();
                    assert_eq!(*row, [step.time, step.snapshot.signals[&y], step.state[0]]);
                    assert!((row[1] - 2.0).abs() < 1e-12);
                    assert!((row[2] - integral).abs() < 1e-12);
                    (time, state) = (step.time, step.state);
                }
            }
        }
    }
}

#[test]
fn native_scalar_reads_match_nested_vector_routes_and_both_solvers() {
    let root = Scratch::new();
    let document = Document::from_json(include_str!("fixtures/vector_feedback.json")).unwrap();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let samples = rows(&run_moved_artifact(
        &root.0,
        &library,
        "tests/fixtures/native_vector_wires.c",
        &[],
    ));
    assert_eq!(samples.len(), 10);
    let expected = [
        [0.0, 3.0, -2.0],
        [0.25, 2.5, 3.0],
        [0.5, 3.25, 2.5],
        [0.75, 3.875, 3.25],
        [1.0, 4.6875, 3.875],
    ];
    let first = named(&["link"], "bus[1]");
    let second = named(&["link"], "bus[2]");
    for (index, stepper) in [&ForwardEuler as &dyn Stepper, &RungeKutta4]
        .into_iter()
        .enumerate()
    {
        let mut diagram = CompiledDiagram::compile(&document).unwrap();
        let mut state = diagram.initial_state().to_vec();
        let mut time = 0.0;
        let mut snapshot = diagram.restart(time, &state).unwrap();
        for (boundary, oracle) in expected.iter().enumerate() {
            assert_eq!(samples[index * 5 + boundary], *oracle);
            assert_eq!(
                samples[index * 5 + boundary],
                [time, snapshot.signals[&first], snapshot.signals[&second]]
            );
            if boundary < 4 {
                let next = advance(&mut diagram, stepper, time, &state, 0.25).unwrap();
                (time, state, snapshot) = (next.time, next.state, next.snapshot);
            }
        }
    }
}

#[test]
fn native_pid_matches_both_solver_boundaries_and_rolls_back_filter_overflow() {
    let path = ["axis", "pid"];
    let source = include_str!("fixtures/pid_controller.json");
    let host = "tests/fixtures/native_pid.c";
    for mode in ["active", "initialized", "overflow"] {
        let root = Scratch::new();
        let mut data: Value = serde_json::from_str(source).unwrap();
        if mode == "overflow" {
            data["definitions"]["source"]["parameters"] = json!({"before":0,"after":4,"time":0.5});
            data["definitions"]["controller"]["parameters"]["tau"] = json!(f64::MIN_POSITIVE);
        }
        if mode == "initialized" {
            data["definitions"]["axis"]["graph"]["instances"]["pid"]["initial_state"] =
                json!({"filter":1});
        }
        let document = Document::from_json(&data.to_string()).unwrap();
        let library = export_native(&document, root.0.join("export")).unwrap();
        let args: &[&str] = if mode == "overflow" { &[mode] } else { &[] };
        let samples = rows(&run_moved_artifact(&root.0, &library, host, args));
        assert_eq!(samples.len(), 4);
        for (index, stepper) in [&ForwardEuler as &dyn Stepper, &RungeKutta4]
            .into_iter()
            .enumerate()
        {
            let mut diagram = CompiledDiagram::compile(&document).unwrap();
            let initial = diagram.initial_state().to_vec();
            let integral = diagram.state_slot(&named(&path, "integral")).unwrap();
            let filter = diagram.state_slot(&named(&path, "filter")).unwrap();
            let y = named(&path, "y");
            let start = diagram.restart(0.0, &initial).unwrap();
            assert_eq!(
                samples[2 * index],
                [0.0, initial[integral], initial[filter], start.signals[&y]]
            );
            let step = advance(&mut diagram, stepper, 0.0, &initial, 0.25).unwrap();
            let row = &samples[2 * index + 1];
            assert_eq!(
                *row,
                [
                    step.time,
                    step.state[integral],
                    step.state[filter],
                    step.snapshot.signals[&y]
                ]
            );
            let (initial_y, expected) = match mode {
                "overflow" => (0.0, [0.25, 0.0, 0.0, 0.0]),
                "initialized" => (2.0, [0.25, 0.25, 1.0, 2.25]),
                _ if index == 0 => (3.0, [0.25, 0.25, 0.5, 11.0 / 4.0]),
                _ => (3.0, [0.25, 0.25, 151.0 / 384.0, 1097.0 / 384.0]),
            };
            assert_eq!(samples[2 * index][3], initial_y);
            for (&actual, wanted) in row.iter().zip(expected) {
                assert!((actual - wanted).abs() < 1e-12);
            }
        }
    }
}

#[test]
fn native_transfer_function_matches_qualified_rust_states_and_outputs() {
    let root = Scratch::new();
    let document = Document::from_json(include_str!("fixtures/transfer_function.json")).unwrap();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let samples = rows(&run_moved_artifact(
        &root.0,
        &library,
        "tests/fixtures/native_transfer_function.c",
        &[],
    ));
    assert_eq!(samples.len(), 4);
    let path = ["channel", "filter"];
    let expected = [
        (&ForwardEuler as &dyn Stepper, [0.0, 0.5, 2.5]),
        (
            &RungeKutta4 as &dyn Stepper,
            [31.0 / 384.0, 89.0 / 384.0, 475.0 / 192.0],
        ),
    ];
    for (index, (stepper, oracle)) in expected.into_iter().enumerate() {
        let mut diagram = CompiledDiagram::compile(&document).unwrap();
        let snapshot = diagram.restart(0.0, &[0.0, 0.0]).unwrap();
        let first = advance(&mut diagram, stepper, 0.0, &[0.0, 0.0], 0.5).unwrap();
        assert_eq!(
            samples[index * 2],
            [0.0, 0.0, 0.0, snapshot.signals[&named(&path, "y")]]
        );
        let x0 = diagram.state_slot(&named(&path, "x0")).unwrap();
        let x1 = diagram.state_slot(&named(&path, "x1")).unwrap();
        let row = &samples[index * 2 + 1];
        assert_eq!(
            *row,
            [
                first.time,
                first.state[x0],
                first.state[x1],
                first.snapshot.signals[&named(&path, "y")]
            ]
        );
        for (&actual, wanted) in row[1..].iter().zip(oracle) {
            assert!((actual - wanted).abs() < 1e-12);
        }
    }
}

#[test]
fn native_unit_delay_preserves_held_trials_captures_and_retries_across_step_sizes() {
    for (mode, document, steps) in [
        (
            "feedback",
            Document::from_json(unit_delay_models::FEEDBACK).unwrap(),
            vec![0.25, 0.125, 0.5],
        ),
        (
            "guarded",
            unit_delay_models::guarded_feedback(),
            vec![0.25, 0.125, 0.5],
        ),
        (
            "decay",
            Document::from_json(unit_delay_models::DECAY).unwrap(),
            vec![0.5, 0.5],
        ),
        (
            "mixed",
            unit_delay_models::mixed_feedback(),
            vec![0.25, 0.125, 0.5, 0.5],
        ),
    ] {
        let root = Scratch::new();
        let library = export_native(&document, root.0.join("export")).unwrap();
        let samples = rows(&run_moved_artifact(
            &root.0,
            &library,
            "tests/fixtures/native_unit_delay.c",
            &[mode],
        ));
        let delayed = if mode == "decay" {
            named(&["lag"], "y")
        } else {
            named(&["memory", "lag"], "y")
        };
        let solvers: [&dyn Stepper; 2] = [&ForwardEuler, &RungeKutta4];
        let solvers = if mode == "guarded" {
            &solvers[1..]
        } else {
            &solvers[..]
        };
        assert_eq!(samples.len(), solvers.len() * (steps.len() + 1));
        for (solver, stepper) in solvers.iter().enumerate() {
            let mut diagram = CompiledDiagram::compile(&document).unwrap();
            let x = diagram.state_slot(&named(&["plant"], "x")).unwrap();
            let mut time = 0.0;
            let mut state = diagram.initial_state().to_vec();
            let mut accepted = diagram.restart(time, &state).unwrap();
            for (index, row) in samples[solver * (steps.len() + 1)..]
                .iter()
                .take(steps.len() + 1)
                .enumerate()
            {
                assert_eq!(
                    row[..3],
                    [time, accepted.signals[&delayed], state[x]],
                    "{mode}"
                );
                match mode {
                    "decay" => {
                        let last = if solver == 0 { 0.5 } else { 233.0 / 384.0 };
                        assert!((row[1] - [0.0, 1.0, last][index]).abs() < 1e-12);
                    }
                    "mixed" => {
                        assert_eq!(
                            row[3..],
                            [
                                accepted.signals[&named(&["transport"], "y")],
                                accepted.signals[&named(&["rate"], "y")],
                            ]
                        );
                        assert_eq!(row[3], [-2.0, -2.0, -2.0, -2.0, 4.0][index]);
                    }
                    _ => {
                        assert_eq!(
                            row[..],
                            [
                                [0.0, 1.0, 0.0],
                                [0.25, 2.0, 0.25],
                                [0.375, 4.0, 0.5],
                                [0.875, 8.0, 2.5],
                            ][index]
                        );
                    }
                }
                if let Some(&step) = steps.get(index) {
                    let next = advance(&mut diagram, *stepper, time, &state, step).unwrap();
                    (time, state, accepted) = (next.time, next.state, next.snapshot);
                }
            }
        }
    }
}

#[test]
fn native_transport_delay_matches_rust_with_fixed_variable_and_decimal_steps() {
    let path = "tests/fixtures/native_transport_delay.c";
    let delay = named(&["actuator", "lag"], "y");
    for (mode, steps) in [
        ("fixed", vec![0.25; 4]),
        ("variable", vec![0.25, 0.125, 0.125, 0.1875]),
        ("decimal", vec![0.1; 24]),
    ] {
        let root = Scratch::new();
        let mut document =
            Document::from_json(include_str!("fixtures/transport_delay.json")).unwrap();
        if mode == "decimal" {
            document
                .definitions
                .get_mut("transport")
                .unwrap()
                .parameters
                .insert("delay".into(), 0.1);
        }
        let library = export_native(&document, root.0.join("export")).unwrap();
        let samples = rows(&run_moved_artifact(&root.0, &library, path, &[mode]));
        assert_eq!(samples.len(), 2 * (steps.len() + 1));
        for (index, stepper) in [&ForwardEuler as &dyn Stepper, &RungeKutta4]
            .into_iter()
            .enumerate()
        {
            let mut diagram = CompiledDiagram::compile(&document).unwrap();
            let x = diagram.state_slot(&named(&["plant"], "x")).unwrap();
            let z = diagram.state_slot(&named(&["ramp"], "z")).unwrap();
            let mut time = 0.0;
            let mut state = diagram.initial_state().to_vec();
            let mut snapshot = diagram.restart(time, &state).unwrap();
            let offset = index * (steps.len() + 1);
            for boundary in 0..=steps.len() {
                let row = &samples[offset + boundary];
                assert_eq!(
                    *row,
                    [time, snapshot.signals[&delay], state[x], state[z]],
                    "{mode}"
                );
                if mode == "variable" {
                    assert_eq!(
                        (row[0], row[1]),
                        [
                            (0.0, 0.0),
                            (0.25, 0.0),
                            (0.375, 2.0),
                            (0.5, 2.5),
                            (0.6875, 3.625)
                        ][boundary]
                    );
                }
                if let Some(&step) = steps.get(boundary) {
                    let next = advance(&mut diagram, stepper, time, &state, step).unwrap();
                    (time, state, snapshot) = (next.time, next.state, next.snapshot);
                }
            }
        }
    }
}

#[test]
fn native_transport_delay_failed_candidate_and_oversized_step_preserve_history() {
    let root = Scratch::new();
    let document =
        Document::from_json(include_str!("fixtures/transport_delay_rollback.json")).unwrap();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let samples = rows(&run_moved_artifact(
        &root.0,
        &library,
        "tests/fixtures/native_transport_delay.c",
        &["rollback"],
    ));
    assert_eq!(
        samples,
        [
            vec![0.0, -1.0, 0.0],
            vec![0.5, -1.0, 0.0],
            vec![1.0, 0.0, 0.5],
            vec![1.5, 0.0, 3.5],
            vec![2.0, 0.5, 6.5],
        ]
    );
}

#[test]
fn export_arranged_instrumented_pilot_and_compare_with_uninstrumented_engine() {
    let root = Scratch::new();
    let model_path = root.0.join("pilot.json");
    let artifact = root.0.join("export");
    let model = include_str!("fixtures/native_pilot.json");
    let mut instrumented: Value = serde_json::from_str(model).unwrap();
    instrumented["layout"] = json!({
        "root": {"plant": {"x": 256.5, "y": 164}},
        "subsystems": {"pi": {"integral": {"x": 52, "y": 63}}}
    });
    instrumented["definitions"]["screen"] = json!({
        "kind": "built_in", "operation": "scope", "inputs": ["r", "q", "spare"],
        "outputs": [], "parameters": {}, "initial_state": {}
    });
    instrumented["root"]["instances"]["screen"] = instance("screen");
    let connections = instrumented["root"]["connections"].as_array_mut().unwrap();
    connections.push(wire(("reference", "y"), ("screen", "r")));
    connections.push(wire(("plant", "q"), ("screen", "q")));
    fs::write(&model_path, instrumented.to_string()).unwrap();
    let output = checked(
        Command::new(env!("CARGO_BIN_EXE_rt-sym-export"))
            .arg(&model_path)
            .arg(&artifact),
    );
    let library = PathBuf::from(String::from_utf8(output.stdout).unwrap().trim());
    fs::remove_file(model_path).unwrap();

    let report = run_moved_artifact(&root.0, &library, "examples/native/pilot_host.c", &[]);
    let (header, samples) = report.split_once('\n').unwrap();
    assert_eq!(header, "time_s position_m integral force_N");
    let samples = rows(samples);
    assert_eq!(samples.len(), 5);

    let document = Document::from_json(model).unwrap();
    let mut diagram = CompiledDiagram::compile(&document).unwrap();
    let position = named(&["plant"], "q");
    let force = named(&["force"], "y");
    let integral = diagram
        .state_slot(&named(&["controller", "integral"], "x"))
        .unwrap();
    let mut state = diagram.initial_state().to_vec();
    let mut time = 0.0;
    let mut current = diagram.restart(time, &state).unwrap();
    for index in 0..=1000 {
        if index > 0 {
            let accepted = advance(&mut diagram, &ForwardEuler, time, &state, 0.001).unwrap();
            time = accepted.time;
            state = accepted.state;
            current = accepted.snapshot;
        }
        if index % 250 == 0 {
            assert_eq!(
                samples[index / 250],
                [
                    time,
                    current.signals[&position],
                    state[integral],
                    current.signals[&force]
                ]
            );
        }
    }
    assert!((samples[4][1] - (1.0 - 1.5 / 1.0_f64.exp())).abs() < 0.001);
    assert_eq!(samples[0], [0.0, 0.0, 0.0, 2.0]);
}

#[test]
fn native_rk4_pilot_matches_rust_at_each_reported_boundary() {
    let root = Scratch::new();
    let document = Document::from_json(include_str!("fixtures/native_pilot.json")).unwrap();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let report = run_moved_artifact(&root.0, &library, "examples/native/pilot_host.c", &["rk4"]);
    let (_, samples) = report.split_once('\n').unwrap();
    let samples = rows(samples);
    let mut diagram = CompiledDiagram::compile(&document).unwrap();
    let position = named(&["plant"], "q");
    let force = named(&["force"], "y");
    let integral = diagram
        .state_slot(&named(&["controller", "integral"], "x"))
        .unwrap();
    let mut state = diagram.initial_state().to_vec();
    let mut time = 0.;
    let mut current = diagram.restart(time, &state).unwrap();
    for index in 0..=1000 {
        if index > 0 {
            let accepted = advance(&mut diagram, &RungeKutta4, time, &state, 0.001).unwrap();
            time = accepted.time;
            state = accepted.state;
            current = accepted.snapshot;
        }
        if index % 250 == 0 {
            assert_eq!(
                samples[index / 250],
                [
                    time,
                    current.signals[&position],
                    state[integral],
                    current.signals[&force]
                ]
            );
        }
    }
}

#[test]
fn native_limit_operations_match_accepted_boundaries() {
    let model = include_str!("fixtures/saturation_ramp.json");
    for (operation, overrides, expected) in [
        (
            "saturation",
            json!({}),
            [-1.0, -1.0, -1.0, 0.0, 1.0, 1.0, 1.0],
        ),
        (
            "saturation",
            json!({"lower": 2, "upper": 3}),
            [2.0, 2.0, 2.0, 2.0, 2.0, 2.0, 3.0],
        ),
        (
            "dead_zone",
            json!({"lower": -2, "upper": 1}),
            [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 2.0],
        ),
    ] {
        let root = Scratch::new();
        let mut model: Value = serde_json::from_str(model).unwrap();
        model["definitions"]["limit"]["operation"] = json!(operation);
        model["definitions"]["actuator"]["graph"]["instances"]["limit"]["parameters"] = overrides;
        let document = Document::from_json(&model.to_string()).unwrap();
        let library = export_native(&document, root.0.join("export")).unwrap();
        let samples = rows(&run_moved_artifact(
            &root.0,
            &library,
            "tests/fixtures/native_saturation.c",
            &[],
        ));
        assert_eq!(samples.len(), 14);
        let signal = named(&["actuator", "limit"], "y");
        for (series, stepper) in [&ForwardEuler as &dyn Stepper, &RungeKutta4]
            .into_iter()
            .enumerate()
        {
            let mut diagram = CompiledDiagram::compile(&document).unwrap();
            let mut state = diagram.initial_state().to_vec();
            let mut time = 0.0;
            let mut snapshot = diagram.restart(time, &state).unwrap();
            for (index, limited) in expected.into_iter().enumerate() {
                assert_eq!(snapshot.signals[&signal], limited);
                let measured = &samples[7 * series + index];
                assert_eq!(measured, &[time, limited, state[0]]);
                assert_eq!(measured[1].to_bits(), limited.to_bits());
                if index < 6 {
                    let next = advance(&mut diagram, stepper, time, &state, 1.0).unwrap();
                    time = next.time;
                    state = next.state;
                    snapshot = next.snapshot;
                }
            }
        }
    }
}

#[test]
fn native_dead_zone_reports_overflow_and_preserves_the_accepted_boundary_for_retry() {
    let root = Scratch::new();
    let document = Document::from_json(include_str!("fixtures/dead_zone_overflow.json")).unwrap();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let samples = rows(&run_moved_artifact(
        &root.0,
        &library,
        "tests/fixtures/native_saturation.c",
        &["overflow"],
    ));
    let h = f64::from_bits(0x7fe0000000000000);
    assert_eq!(
        samples,
        [
            [0.0, h, 0.0],
            [0.0, h, 0.0],
            [0.25, h, 0.25],
            [0.0, h, 0.0],
            [0.0, h, 0.0],
            [0.25, h, 0.25]
        ],
    );
}

#[test]
fn rustc_success_without_a_library_leaves_destination_available_for_retry() {
    let root = Scratch::new();
    let model = root.0.join("pilot.json");
    fs::write(&model, include_str!("fixtures/native_pilot.json")).unwrap();
    let bundle = root.0.join("export");
    let mut exporter = Command::new(env!("CARGO_BIN_EXE_rt-sym-export"));
    exporter.arg(&model).arg(&bundle);
    let result = exporter.env("RUSTC", "true").output().unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr)
        .contains("rustc reported success without producing a nonempty regular library"));
    assert!(!bundle.exists());
    assert_eq!(fs::read_dir(&root.0).unwrap().count(), 1);

    let mut retry = Command::new(env!("CARGO_BIN_EXE_rt-sym-export"));
    checked(retry.arg(&model).arg(&bundle));
    let library = bundle.join(format!(
        "{}rt_sym_model{}",
        std::env::consts::DLL_PREFIX,
        std::env::consts::DLL_SUFFIX
    ));
    assert!(fs::metadata(library).unwrap().len() > 0);
    assert!(bundle.join("rt_sym_model.h").is_file());
}

#[cfg(target_os = "macos")]
#[test]
fn conventional_macos_link_survives_moving_host_and_library() {
    let root = Scratch::new();
    let document = Document::from_json(include_str!("fixtures/native_pilot.json")).unwrap();
    let bundle = root.0.join("export");
    let library = export_native(&document, &bundle).unwrap();
    let install_id = checked(Command::new("otool").arg("-D").arg(&library));
    let install_id = String::from_utf8(install_id.stdout).unwrap();
    let filename = library.file_name().unwrap().to_str().unwrap();
    assert_eq!(
        install_id.lines().last(),
        Some(format!("@rpath/{filename}").as_str())
    );
    let source = root.0.join("linked.c");
    fs::write(
        &source,
        r#"#include "rt_sym_model.h"
#include <assert.h>

int main(void) {
    rt_sym_model *model;
    double time;
    assert(rt_sym_abi_version() == RT_SYM_ABI_VERSION);
    assert(rt_sym_create(&model) == RT_SYM_OK);
    assert(rt_sym_step(model, 0.001) == RT_SYM_OK);
    assert(rt_sym_time(model, &time) == RT_SYM_OK && time == 0.001);
    rt_sym_destroy(model);
    return 0;
}
"#,
    )
    .unwrap();
    let host = root.0.join("linked");
    let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
    checked(
        Command::new(compiler)
            .args(["-std=c11", "-I"])
            .arg(&bundle)
            .arg(&source)
            .arg("-L")
            .arg(&bundle)
            .args(["-lrt_sym_model", "-Wl,-rpath,@loader_path", "-o"])
            .arg(&host),
    );
    let moved = root.0.join("moved");
    fs::create_dir(&moved).unwrap();
    let moved_host = moved.join("linked");
    fs::rename(host, &moved_host).unwrap();
    fs::rename(&library, moved.join(filename)).unwrap();
    fs::remove_dir_all(bundle).unwrap();
    checked(Command::new(moved_host).current_dir(moved).env_clear());
}

fn builtin(operation: &str, inputs: &[&str], parameters: Value, states: Value) -> Value {
    json!({
        "kind": "built_in", "operation": operation, "inputs": inputs, "outputs": ["y"],
        "parameters": parameters, "initial_state": states
    })
}

fn instance(definition: &str) -> Value {
    json!({"definition": definition, "parameters": {}, "initial_state": {}})
}

fn endpoint(instance: &str, port: &str) -> Value {
    json!({"instance": instance, "port": port})
}

fn wire(source: (&str, &str), destination: (&str, &str)) -> Value {
    json!({"source": endpoint(source.0, source.1), "destination": endpoint(destination.0, destination.1)})
}

fn independent_sampled_model() -> Document {
    let pi = json!({
        "kind": "subsystem", "inputs": ["e"], "outputs": ["cmd:μ"], "parameters": {}, "initial_state": {},
        "graph": {
            "instances": {"gain": instance("gain"), "integral": instance("integrator"), "sum": instance("sum")},
            "connections": [wire(("gain", "y"), ("sum", "p")), wire(("integral", "y"), ("sum", "i"))]
        },
        "bindings": {"inputs": {"e": [endpoint("gain", "u"), endpoint("integral", "u")]},
                     "outputs": {"cmd:μ": endpoint("sum", "y")}}
    });
    Document::from_json(&json!({
        "version": 1,
        "definitions": {
            "zero": builtin("constant", &[], json!({"value": 0}), json!({})),
            "one": builtin("constant", &[], json!({"value": 1}), json!({})),
            "five": builtin("constant", &[], json!({"value": 5}), json!({})),
            "step": builtin("step", &[], json!({"time": 0.25, "before": 0, "after": 1}), json!({})),
            "rate": builtin("differentiator", &["u"], json!({}), json!({})),
            "gain": builtin("gain", &["u"], json!({"gain": 2}), json!({})),
            "sum": builtin("signed_sum", &["p", "i"], json!({"p": 1, "i": 1}), json!({})),
            "integrator": builtin("integrator", &["u"], json!({}), json!({"x": 0})),
            "guard": {"kind": "equation", "source": "x' = -1/x", "inputs": [], "outputs": [],
                      "parameters": {}, "initial_state": {"x": 1}},
            "pi": pi
        },
        "root": {
            "instances": {
                "zero": instance("zero"), "one": instance("one"), "step": instance("step"),
                "rate": instance("rate"), "guard": instance("guard"),
                "left.axis": instance("pi"), "right": instance("pi"), "left.axis.integral": instance("five")
            },
            "connections": [wire(("step", "y"), ("rate", "u")),
                            wire(("one", "y"), ("left.axis", "e")), wire(("zero", "y"), ("right", "e"))]
        }
    }).to_string()).unwrap()
}

fn engine_measurement(
    diagram: &CompiledDiagram,
    time: f64,
    state: &[f64],
    current: &Snapshot,
) -> [f64; 6] {
    let state_value =
        |path: &[&str], member| state[diagram.state_slot(&named(path, member)).unwrap()];
    [
        time,
        current.signals[&named(&["rate"], "y")],
        state_value(&["guard"], "x"),
        state_value(&["left.axis", "integral"], "x"),
        state_value(&["right", "integral"], "x"),
        current.signals[&named(&["left.axis"], "cmd:μ")],
    ]
}

#[test]
fn native_host_checks_qualified_names_independent_handles_and_failed_history() {
    let root = Scratch::new();
    let document = independent_sampled_model();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let samples = rows(&run_moved_artifact(
        &root.0,
        &library,
        "tests/fixtures/native_host_contract.c",
        &[],
    ));

    let mut first = CompiledDiagram::compile(&document).unwrap();
    let mut second = CompiledDiagram::compile(&document).unwrap();
    let initial = first.initial_state().to_vec();
    let first_start = first.restart(0.0, &initial).unwrap();
    let second_start = second.restart(0.0, &initial).unwrap();
    let before = engine_measurement(&first, 0.0, &initial, &first_start);
    assert!(advance(&mut first, &ForwardEuler, 0.0, &initial, 1.0).is_err());
    let after_failure = first.evaluate(0.0, &initial).unwrap();
    let failed = engine_measurement(&first, 0.0, &initial, &after_failure);
    let accepted_first = advance(&mut first, &ForwardEuler, 0.0, &initial, 0.5).unwrap();
    let first_later = engine_measurement(
        &first,
        accepted_first.time,
        &accepted_first.state,
        &accepted_first.snapshot,
    );
    let second_before = engine_measurement(&second, 0.0, &initial, &second_start);
    let accepted_second = advance(&mut second, &ForwardEuler, 0.0, &initial, 0.25).unwrap();
    let second_later = engine_measurement(
        &second,
        accepted_second.time,
        &accepted_second.state,
        &accepted_second.snapshot,
    );
    let continued = advance(
        &mut first,
        &ForwardEuler,
        accepted_first.time,
        &accepted_first.state,
        0.125,
    )
    .unwrap();
    let first_continued = engine_measurement(
        &first,
        continued.time,
        &continued.state,
        &continued.snapshot,
    );
    let mut rk4 = CompiledDiagram::compile(&document).unwrap();
    let initial_snapshot = rk4.restart(0.0, &initial).unwrap();
    let rk4_before = engine_measurement(&rk4, 0., &initial, &initial_snapshot);
    assert!(advance(&mut rk4, &RungeKutta4, 0., &initial, 1.).is_err());
    let rk4_failed = engine_measurement(&rk4, 0., &initial, &rk4.evaluate(0., &initial).unwrap());
    let retry = advance(&mut rk4, &RungeKutta4, 0., &initial, 0.5).unwrap();
    let rk4_recovered = engine_measurement(&rk4, retry.time, &retry.state, &retry.snapshot);
    assert_eq!(
        samples,
        [
            before,
            failed,
            first_later,
            second_before,
            second_later,
            first_continued,
            rk4_before,
            rk4_failed,
            rk4_recovered,
        ]
    );
}

#[test]
fn export_rejects_existing_destination_and_invalid_model() {
    let root = Scratch::new();
    let document = independent_sampled_model();
    let existing = root.0.join("existing");
    fs::create_dir(&existing).unwrap();
    let keep = existing.join("keep");
    fs::write(&keep, b"untouched").unwrap();
    assert!(export_native(&document, &existing).is_err());
    assert_eq!(fs::read(&keep).unwrap(), b"untouched");

    let mut document = document;
    document.root.connections.clear();
    let absent = root.0.join("invalid");
    assert!(export_native(&document, &absent).is_err());
    assert!(!absent.exists());
}

fn wasm_exporter(model: &Path, destination: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_rt-sym-export"));
    command
        .args(["--target", "wasm"])
        .arg(model)
        .arg(destination);
    command
}

#[test]
fn wasm_export_failures_leave_destination_and_neighbours_intact() {
    let root = Scratch::new();
    let model = root.0.join("model.json");
    fs::write(&model, include_str!("fixtures/native_pilot.json")).unwrap();
    let invalid = root.0.join("invalid.json");
    fs::write(&invalid, r#"{"version":3}"#).unwrap();
    let destination = root.0.join("bundle");
    let missing = root.0.join("no-such-rustc");
    let reject = |input: &Path, compiler: &Path, expected| {
        let output = wasm_exporter(input, &destination)
            .env("RUSTC", compiler)
            .output()
            .unwrap();
        assert!(!output.status.success());
        let message = String::from_utf8(output.stderr).unwrap();
        assert!(message.contains(expected), "{message}");
        assert!(fs::symlink_metadata(&destination).is_err());
        assert!(fs::read_dir(&root.0).unwrap().all(|item| !item
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".rt-sym-export-")));
    };
    reject(&invalid, &missing, "UnsupportedVersion(3)");
    fs::write(
        &invalid,
        r#"{"version":2,"definitions":{},"root":{"instances":{},"connections":[]}}"#,
    )
    .unwrap();
    reject(&invalid, &missing, "invalid required_features");
    reject(&model, &missing, "could not start rustc");
    reject(&model, Path::new("true"), "nonempty regular library");
    let script = root.0.join("compiler-test");
    let executable = fs::Permissions::from_mode(0o700);
    fs::write(
        &script,
        "#!/bin/sh\nprintf 'error[E0463]: cannot find crate for std\n' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&script, executable).unwrap();
    reject(&model, &script, "rustup target add wasm32-unknown-unknown");
    fs::write(&script, "#!/bin/sh\nwhile [ \"$1\" != -o ]; do shift; done\nprintf '\\000asm\\001\\000\\000\\000' > \"$2\"\n").unwrap();
    reject(&model, &script, "did not produce a WebAssembly 1 module");
    fs::write(&script, "#!/bin/sh\nwhile [ \"$1\" != -o ]; do shift; done\nprintf '\\000asm\\001\\000\\000\\000x' > \"$2\"\ntouch \"$(dirname \"$2\")/extra\"\n").unwrap();
    reject(&model, &script, "unexpected files");
    let protected = root.0.join("keep");
    fs::write(&protected, "untouched").unwrap();
    fs::write(&script, "#!/bin/sh\nwhile [ \"$1\" != -o ]; do shift; done\nprintf '\\000asm\\001\\000\\000\\000x' > \"$2\"\nln -s \"$(dirname \"$0\")/keep\" \"$(dirname \"$2\")/rt_sym_model.mjs\"\n").unwrap();
    reject(&model, &script, "AlreadyExists");
    assert_eq!(fs::read_to_string(protected).unwrap(), "untouched");

    let existing = root.0.join("existing");
    fs::create_dir(&existing).unwrap();
    fs::write(existing.join("original"), "unchanged").unwrap();
    for target in [&existing, &missing] {
        symlink(target, &destination).unwrap();
        let output = wasm_exporter(&model, &destination)
            .env("RUSTC", &missing)
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert!(String::from_utf8(output.stderr)
            .unwrap()
            .contains("destination already exists"));
        assert_eq!(fs::read_link(&destination).unwrap(), *target);
        fs::remove_file(&destination).unwrap();
    }
    let output = wasm_exporter(&model, &existing)
        .env("RUSTC", &missing)
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert_eq!(
        fs::read_to_string(existing.join("original")).unwrap(),
        "unchanged"
    );
}

fn unicode_model() -> Document {
    let instance = unit_delay_models::instance;
    Document::from_json(&json!({
        "version":1,
        "definitions": {
            "source":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],"parameters":{"value":2},"initial_state":{}},
            "state":{"kind":"built_in","operation":"integrator","inputs":["u"],"outputs":["y"],"parameters":{},"initial_state":{"x":0}},
            "branch":{"kind":"subsystem","inputs":[],"outputs":["\u{feff}out\0 [2]"],"parameters":{},"initial_state":{},
                "bindings":{"inputs":{},"outputs":{"\u{feff}out\0 [2]":{"instance":"source\0.1","port":"y"}}},
                "graph":{"instances":{"source\0.1":instance("source"),"x/γ":instance("state")},
                    "connections":[unit_delay_models::wire(("source\0.1","y"),("x/γ","u"))]}}
        },
        "root":{"instances":{"\u{feff}branch / A":instance("branch"),"branch / A":instance("source")},"connections":[]}
    }).to_string()).unwrap()
}

#[test]
#[ignore = "requires rustc target wasm32-unknown-unknown, Node.js and a native C compiler"]
fn wasm_target_matches_moved_native_and_node_hosts() {
    let root = Scratch::new();
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR"));
    let host = build_native_host(
        &root.0,
        &checkout.join("src/standalone"),
        "tests/fixtures/native_wasm_host.c",
    );

    let overflow = Document::from_json(&json!({
        "version":1,
        "definitions":{
            "source":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],"parameters":{"value":1e308},"initial_state":{}},
            "gain":{"kind":"built_in","operation":"gain","inputs":["u"],"outputs":["y"],"parameters":{"gain":2},"initial_state":{}}
        },
        "root":{"instances":{"source":unit_delay_models::instance("source"),"gain":unit_delay_models::instance("gain")},
            "connections":[unit_delay_models::wire(("source","y"),("gain","u"))]}
    }).to_string()).unwrap();
    let disabled = Document::from_json(include_str!("fixtures/disabled_branch.json")).unwrap();
    let with_mode = |mode| {
        let mut document = disabled.clone();
        let rt_sym::DefinitionKind::Subsystem { graph, .. } =
            &mut document.definitions.get_mut("Assembly").unwrap().kind
        else {
            unreachable!("Assembly is a subsystem")
        };
        graph.instances.get_mut("Bypass").unwrap().disabled = mode;
        document
    };
    let models = [
        (
            "motor",
            Document::from_json(include_str!("../examples/dc_motor.json")).unwrap(),
        ),
        (
            "vector",
            Document::from_json(include_str!("fixtures/vector_feedback.json")).unwrap(),
        ),
        ("unicode", unicode_model()),
        ("guard", unit_delay_models::guarded_feedback()),
        (
            "transport",
            Document::from_json(include_str!("fixtures/transport_delay_rollback.json")).unwrap(),
        ),
        ("startup", overflow),
        ("disabled_zero", with_mode(Some(rt_sym::DisabledMode::Zero))),
        ("disabled_enabled", with_mode(None)),
        ("disabled", disabled),
        (
            "project_variables",
            Document::from_json(include_str!("fixtures/project_variables.json")).unwrap(),
        ),
        (
            "subsystem_parameters",
            Document::from_json(include_str!("fixtures/subsystem_parameters.json")).unwrap(),
        ),
        (
            "equation_functions",
            Document::from_json(include_str!("fixtures/equation_functions.json")).unwrap(),
        ),
        (
            "equation_function_rollback",
            Document::from_json(include_str!("fixtures/equation_function_rollback.json")).unwrap(),
        ),
        (
            "logic_switch",
            Document::from_json(include_str!("fixtures/logic_switch.json")).unwrap(),
        ),
        (
            "logic_switch_rollback",
            Document::from_json(include_str!("fixtures/logic_switch_rollback.json")).unwrap(),
        ),
        (
            "sampled_controls",
            Document::from_json(include_str!("fixtures/sampled_controls.json")).unwrap(),
        ),
        (
            "sampled_controls_mixed",
            Document::from_json(include_str!("fixtures/sampled_controls_mixed.json")).unwrap(),
        ),
        (
            "sampled_controls_rollback",
            Document::from_json(include_str!("fixtures/sampled_controls_rollback.json")).unwrap(),
        ),
    ];
    let node = std::env::var_os("NODE").unwrap_or_else(|| "node".into());
    for (name, document) in models {
        let parent = root.0.join(name);
        fs::create_dir(&parent).unwrap();
        let native = export_native(&document, parent.join("native")).unwrap();
        let source = parent.join("model.json");
        fs::write(&source, document.to_json().unwrap()).unwrap();
        let bundle = parent.join("bundle");
        let artifact = if name == "motor" {
            let output = checked(&mut wasm_exporter(&source, &bundle));
            assert_eq!(
                String::from_utf8(output.stdout).unwrap().trim(),
                bundle.join("rt_sym_model.wasm").to_str().unwrap()
            );
            bundle.join("rt_sym_model.wasm")
        } else {
            export_wasm(&document, &bundle).unwrap()
        };
        let header = fs::read(artifact).unwrap();
        assert!(header.len() > 8 && &header[..8] == b"\0asm\x01\0\0\0");
        assert_eq!(fs::read_dir(&bundle).unwrap().count(), 2);
        let isolated = parent.join("isolated");
        fs::rename(bundle, &isolated).unwrap();
        fs::remove_file(source).unwrap();
        for (name, content) in [
            ("wasm_host.mjs", include_str!("fixtures/wasm_host.mjs")),
            ("wasm_cases.mjs", include_str!("fixtures/wasm_cases.mjs")),
        ] {
            fs::write(isolated.join(name), content).unwrap();
        }
        checked(
            Command::new(&node)
                .args(["wasm_host.mjs", name])
                .arg(&host)
                .arg(native)
                .current_dir(isolated),
        );
    }
}

#[test]
fn native_observation_recovers_latest_after_a_stalled_pipe_and_survives_reader_loss() {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    let checkout = Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = Scratch::new();
    let document = Document::from_json(include_str!("../examples/dc_motor.json")).unwrap();
    let library = export_native(&document, root.0.join("export")).unwrap();
    let host = root.0.join("observation-host");
    let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
    let mut build = Command::new(compiler);
    build
        .args(["-std=c11", "-Wall", "-Wextra", "-Werror", "-pthread"])
        .arg("-I")
        .arg(library.parent().unwrap())
        .arg("-I")
        .arg(checkout.join("examples/native"))
        .arg(checkout.join("tests/fixtures/native_observation_host.c"))
        .arg(checkout.join("examples/native/native_observation.c"))
        .arg("-o")
        .arg(&host);
    if cfg!(target_os = "linux") {
        build.arg("-ldl");
    }
    checked(&mut build);

    let spawn = || {
        Command::new(&host)
            .arg(&library)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap()
    };
    let diagram = CompiledDiagram::compile(&document).unwrap();
    let mut run = Run::new(diagram, RungeKutta4, 1.0 / 1024.0).unwrap();
    let mut states_at = Vec::new();
    for index in 0..=1384 {
        if index >= 384 {
            states_at.push(
                run.named_state()
                    .map(|(name, value)| (name.clone(), value))
                    .collect::<std::collections::BTreeMap<_, _>>(),
            );
        }
        if index < 1384 {
            run.step().unwrap();
        }
    }

    for resume in [true, false] {
        let mut child = spawn();
        let mut control = child.stdin.take().unwrap();
        let mut stream = child.stdout.take().unwrap();
        let mut log = BufReader::new(child.stderr.take().unwrap());
        let mut header = [0_u8; 12];
        stream.read_exact(&mut header).unwrap();
        assert_eq!(&header[..8], b"RTSYMOB\x01");
        let mut metadata = vec![0; u32::from_le_bytes(header[8..].try_into().unwrap()) as usize];
        stream.read_exact(&mut metadata).unwrap();
        let mut metadata = metadata.as_slice();
        let uint = |input: &mut &[u8]| {
            let mut bytes = [0; 4];
            input.read_exact(&mut bytes).unwrap();
            u32::from_le_bytes(bytes) as usize
        };
        let string = |input: &mut &[u8]| {
            let len = uint(input);
            let mut bytes = vec![0; len];
            input.read_exact(&mut bytes).unwrap();
            String::from_utf8(bytes).unwrap()
        };
        let signals = uint(&mut metadata);
        let states = uint(&mut metadata);
        let names = (0..signals + states)
            .map(|_| QualifiedName {
                instance: (0..uint(&mut metadata))
                    .map(|_| string(&mut metadata))
                    .collect(),
                member: string(&mut metadata),
            })
            .collect::<Vec<_>>();
        assert!(metadata.is_empty());
        let mut bytes = vec![0; 16 + 8 * names.len()];
        let mut read_boundary = || {
            stream.read_exact(&mut bytes).unwrap();
            let index = u64::from_le_bytes(bytes[..8].try_into().unwrap()) as usize;
            let accepted = &run.trace()[384 + index];
            let mut numbers = bytes[8..]
                .as_chunks::<8>()
                .0
                .iter()
                .map(|part| f64::from_le_bytes(*part));
            assert_eq!(numbers.next().unwrap(), accepted.time);
            assert_eq!(
                names.len(),
                accepted.snapshot.signals.len() + states_at[index].len()
            );
            for (slot, (actual, name)) in numbers.zip(&names).enumerate() {
                let expected = if slot < signals {
                    accepted.snapshot.signals[name]
                } else {
                    states_at[index][name]
                };
                assert_eq!(actual, expected, "{name} at capture index {index}");
            }
            index
        };
        assert_eq!(read_boundary(), 0);

        control.write_all(b"b").unwrap();
        // The producer reports completion while the reader still consumes
        // nothing, including whether the last capture fit in the FIFO.
        let mut report = String::new();
        log.read_line(&mut report).unwrap();
        assert_eq!(report.trim_end(), "burst complete 0 1.3515625");
        if resume {
            let mut last = 0;
            let mut gap = false;
            while last < 1000 {
                let index = read_boundary();
                assert!(index > last);
                gap |= index > last + 1;
                last = index;
            }
            assert!(gap);
            drop(stream);
            control.write_all(b"l").unwrap();
            report.clear();
            log.read_line(&mut report).unwrap();
            assert_eq!(report.trim_end(), "host continued 1.44921875");
            assert!(child.wait().unwrap().success());
        } else {
            let start = Instant::now();
            control.write_all(b"d").unwrap();
            assert!(child.wait().unwrap().success());
            assert!(start.elapsed() < Duration::from_secs(2));
        }
    }
}

#[test]
fn native_control_is_owner_ordered_idempotent_and_bounded_by_the_lease() {
    let root = Scratch::new();
    let checkout = Path::new(env!("CARGO_MANIFEST_DIR"));
    let host = root.0.join("control-host");
    let compiler = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
    let mut build = Command::new(compiler);
    build
        .args(["-std=c11", "-Wall", "-Wextra", "-Werror", "-pthread"])
        .arg("-I")
        .arg(checkout.join("src/standalone"))
        .arg("-I")
        .arg(checkout.join("examples/native"))
        .arg(checkout.join("tests/fixtures/native_control_host.c"))
        .arg(checkout.join("examples/native/native_observation.c"))
        .arg(checkout.join("examples/native/native_control.c"))
        .arg("-o")
        .arg(&host)
        .arg("-lm");
    if cfg!(target_os = "linux") {
        build.arg("-ldl");
    }
    checked(&mut build);
    for (name, source) in [
        ("motor", include_str!("../examples/dc_motor.json")),
        ("overflow", include_str!("fixtures/dead_zone_overflow.json")),
    ] {
        let document = Document::from_json(source).unwrap();
        let library = export_native(&document, root.0.join(name)).unwrap();
        for solver in ["euler", "rk4"] {
            checked(Command::new(&host).arg(&library).args([solver, name]));
        }
    }
}

#[test]
fn native_control_rejects_an_uninherited_or_non_socket_descriptor() {
    use std::process::Stdio;

    let missing = Command::new(env!("CARGO_BIN_EXE_rt-sym-observe-native"))
        .args(["--control-fd", "120"])
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert_eq!(missing.status.code(), Some(1));
    assert!(missing.stdout.is_empty());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("inherited stream socket"));

    // The shell opens descriptor 3 as a file without involving a Tokio FD.
    let output = Command::new("sh")
        .args(["-c", r#"exec 3</dev/null; exec "$1" --control-fd 3"#, "sh"])
        .arg(env!("CARGO_BIN_EXE_rt-sym-observe-native"))
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("inherited stream socket"));
}
