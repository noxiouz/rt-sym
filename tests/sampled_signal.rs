use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document, Instance};

const MODEL: &str = include_str!("fixtures/sampled_signal_integrator.json");

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn source(member: &str) -> QualifiedName {
    name(&["wave", "source"], member)
}

fn instance(document: &mut Document) -> &mut Instance {
    let DefinitionKind::Subsystem { graph, .. } =
        &mut document.definitions.get_mut("wave").unwrap().kind
    else {
        unreachable!()
    };
    graph.instances.get_mut("source").unwrap()
}

fn model(points: &[(f64, f64)], mode: u8) -> Document {
    let mut document = Document::from_json(MODEL).unwrap();
    let parameters = &mut document.definitions.get_mut("profile").unwrap().parameters;
    parameters.clear();
    parameters.insert("interpolation".into(), mode.into());
    for (index, &(time, value)) in points.iter().enumerate().rev() {
        parameters.insert(format!("t{index}"), time);
        parameters.insert(format!("v{index}"), value);
    }
    document
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
}

fn check_samples(mut model: Document, samples: &[(f64, f64)]) {
    let instance = instance(&mut model).clone();
    let block = BuiltIn::resolve(&model, &instance).unwrap();
    let plan = CompiledDiagram::compile(&model).unwrap();
    let empty = Values::new();
    assert!(block.output_inputs("y").unwrap().is_empty());
    for &(time, expected) in samples {
        let named = block
            .output(
                "y",
                &Evaluation {
                    time,
                    inputs: &empty,
                    state: &empty,
                },
            )
            .unwrap();
        let snapshot = plan.evaluate(time, &[0.0]).unwrap();
        assert_eq!(named.to_bits(), expected.to_bits(), "time {time}");
        assert_eq!(snapshot.signals[&source("y")].to_bits(), named.to_bits());
        assert_eq!(
            snapshot.signals[&name(&["wave"], "y")].to_bits(),
            named.to_bits()
        );
    }
}

#[test]
fn numeric_index_order_and_instance_overrides_survive_round_trip() {
    let points: Vec<_> = (0..13)
        .map(|index| (f64::from(index - 3), f64::from(index * 7)))
        .collect();
    let mut document = model(&points, 0);
    let overrides = &mut instance(&mut document).parameters;
    overrides.insert("interpolation".into(), 1.0);
    overrides.insert("v10".into(), -10.0);
    overrides.insert("t12".into(), 10.0);
    let restored = Document::from_json(&document.to_json().unwrap()).unwrap();
    assert_eq!(restored, document);
    check_samples(
        restored,
        &[(7.0, -10.0), (-1.0, 14.0), (9.0, 77.0), (10.0, 84.0)],
    );
}

#[test]
fn invalid_defaults_and_effective_tables_are_reported() {
    let original = Document::from_json(MODEL).unwrap();
    for (name, value, expected) in [
        ("t1", None, "missing parameter \"t1\""),
        ("v2", None, "missing parameter \"v2\""),
        ("v5", Some(0.0), "unexpected table parameter \"v5\""),
        ("t01", Some(0.0), "unexpected table parameter \"t01\""),
        ("extra", Some(0.0), "unexpected table parameter \"extra\""),
        ("interpolation", None, "interpolation"),
        ("interpolation", Some(2.0), "interpolation"),
        ("v1", Some(f64::INFINITY), "non-finite"),
        ("t1", Some(f64::NAN), "non-finite"),
        ("t1", Some(0.25), "row 2 (t1)"),
        ("t1", Some(-1.0), "row 2 (t1)"),
    ] {
        let mut document = original.clone();
        let parameters = &mut document.definitions.get_mut("profile").unwrap().parameters;
        match value {
            Some(value) => {
                parameters.insert(name.into(), value);
            }
            None => {
                parameters.remove(name);
            }
        }
        let error = CompiledDiagram::compile(&document).unwrap_err().to_string();
        assert!(error.contains(expected), "{error}");
    }
    assert!(CompiledDiagram::compile(&model(&[], 0))
        .unwrap_err()
        .to_string()
        .contains("at least one"));
    for field in ["inputs", "outputs", "initial_state"] {
        let mut document = original.clone();
        let definition = document.definitions.get_mut("profile").unwrap();
        match field {
            "inputs" => {
                definition.inputs.insert("q".into());
            }
            "outputs" => {
                definition.outputs.insert("q".into());
            }
            _ => {
                definition.initial_state.insert("x".into(), 0.0);
            }
        }
        let error = CompiledDiagram::compile(&document).unwrap_err().to_string();
        let expected = if field == "initial_state" {
            "continuous states"
        } else {
            field
        };
        assert!(error.contains(expected), "{error}");
    }
    assert!(
        Document::from_json(&MODEL.replace(r#""outputs": ["y"]"#, r#""outputs": ["y", "y"]"#))
            .unwrap_err()
            .to_string()
            .contains("repeats output port")
    );
    let mut document = original;
    instance(&mut document).parameters.insert("t1".into(), 0.25);
    let error = CompiledDiagram::compile(&document).unwrap_err().to_string();
    assert!(
        error.contains(r#"["wave", "source"]"#)
            && error.contains("effective sampled_signal row 2 (t1)"),
        "{error}"
    );
    document
        .definitions
        .get_mut("profile")
        .unwrap()
        .parameters
        .insert("t1".into(), 0.0);
    instance(&mut document).parameters.insert("t1".into(), 0.5);
    assert!(CompiledDiagram::compile(&document)
        .unwrap_err()
        .to_string()
        .contains("default sampled_signal"));
}

#[test]
fn named_and_compiled_reads_share_knot_and_interpolation_semantics() {
    let h = 2.0_f64.powi(1023);
    for mode in 0..=1 {
        check_samples(
            model(&[(-8.0, -7.0)], mode),
            &[(3.0, -7.0), (-9.0, -7.0), (-8.0, -7.0)],
        );
        check_samples(
            model(&[(1.0, -0.0), (1.0 + f64::EPSILON, 2.0)], mode),
            &[
                (2.0, 2.0),
                (1.0, -0.0),
                (1.0 + f64::EPSILON, 2.0),
                (-1.0, -0.0),
            ],
        );
        check_samples(model(&[(-0.0, -0.0), (1.0, 1.0)], mode), &[(0.0, -0.0)]);
    }
    check_samples(
        model(&[(-h, -h), (h, h)], 0),
        &[(h / 2.0, h / 2.0), (0.0, 0.0), (-h / 2.0, -h / 2.0)],
    );
    check_samples(model(&[(-h, -h), (0.0, 0.0)], 0), &[(-1.0, -1.0)]);
    let points = [(0.25, 2.0), (0.75, 6.0), (1.0, -4.0)];
    for mode in 0..=1 {
        let middle = if mode == 0 { 4.0 } else { 2.0 };
        check_samples(
            model(&points, mode),
            &[
                (1.5, -4.0),
                (0.5, middle),
                (0.25, 2.0),
                (1.25, -4.0),
                (0.0, 2.0),
                (0.75, 6.0),
                (1.0, -4.0),
                (0.5, middle),
            ],
        );
    }
}

fn accepted<S: Stepper>(mode: u8, solver: S, expected: [f64; 4]) {
    let document = model(&[(0.25, 2.0), (0.75, 6.0), (1.0, -4.0)], mode);
    let mut run = Run::new(CompiledDiagram::compile(&document).unwrap(), solver, 0.5).unwrap();
    for _ in 0..3 {
        run.step().unwrap();
    }
    assert_eq!(run.trace().len(), 4);
    for (index, (row, integral)) in run.trace().iter().zip(expected).enumerate() {
        assert_eq!(row.time, index as f64 * 0.5);
        close(row.snapshot.signals[&name(&["integral"], "y")], integral);
        assert_eq!(
            row.snapshot.signals[&source("y")],
            [2.0, if mode == 0 { 4.0 } else { 2.0 }, -4.0, -4.0][index]
        );
    }
    run.pause();
    for member in ["interpolation", "t0", "v0"] {
        let error = run
            .edit_parameter(&source(member), 1.0)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains(&format!(r#"parameter ["wave", "source"]."{member}""#))
                && error.contains("fixed for this run"),
            "{error}"
        );
    }
    run.edit_parameter(&name(&["other"], "value"), 10.0)
        .unwrap();
    assert_eq!(run.observation().signals[&name(&["other"], "y")], 10.0);
    assert_eq!(run.trace()[3].snapshot.signals[&name(&["other"], "y")], 1.0);
    run.restart().unwrap();
    assert_eq!(run.trace().len(), 1);
    assert_eq!(run.time(), 0.0);
    assert_eq!(run.observation().signals[&source("y")], 2.0);
    assert_eq!(run.state(), [0.0]);
}

#[test]
fn both_solvers_integrate_interpolation_at_trial_times() {
    accepted(0, ForwardEuler, [0.0, 1.0, 3.0, 1.0]);
    accepted(0, RungeKutta4, [0.0, 7.0 / 6.0, 19.0 / 6.0, 7.0 / 6.0]);
    accepted(1, ForwardEuler, [0.0, 1.0, 2.0, 0.0]);
    accepted(1, RungeKutta4, [0.0, 1.0, 17.0 / 6.0, 5.0 / 6.0]);
}
