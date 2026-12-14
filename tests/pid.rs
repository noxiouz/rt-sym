use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document, Instance};
use serde_json::{json, Value};

const ACTIVE: &str = include_str!("fixtures/pid_controller.json");

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn pid(member: &str) -> QualifiedName {
    name(&["axis", "pid"], member)
}

fn instance(definition: &str) -> Instance {
    Instance {
        definition: definition.into(),
        parameters: Values::new(),
        initial_state: Values::new(),
        disabled: None,
        parameter_refs: Default::default(),
    }
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
}

#[test]
fn pid_named_bypasses_disabled_branches_and_uses_ordered_arithmetic() {
    let document = Document::from_json(ACTIVE).unwrap();
    let mut configured = instance("controller");
    let input = Values::from([("u".into(), 1.0)]);
    let state = Values::from([("integral".into(), 1.0), ("filter".into(), 3.0)]);
    let values = Evaluation {
        time: 0.0,
        inputs: &input,
        state: &state,
    };
    configured.parameters = Values::from([
        ("kp".into(), -2.0),
        ("ki".into(), 0.0),
        ("kd".into(), -0.0),
        ("tau".into(), f64::from_bits(1)),
    ]);
    let p = BuiltIn::resolve(&document, &configured).unwrap();
    assert!(p.output_inputs("y").unwrap().contains("u"));
    assert_eq!(p.output("y", &values).unwrap(), -2.0);
    assert_eq!(p.derivative("integral", &values).unwrap(), 0.0);
    assert_eq!(p.derivative("filter", &values).unwrap(), 0.0);
    configured.parameters.insert("ki".into(), 4.0);
    let pi = BuiltIn::resolve(&document, &configured).unwrap();
    assert_eq!(pi.output("y", &values).unwrap(), 2.0);
    assert_eq!(pi.derivative("integral", &values).unwrap(), 1.0);
    assert_eq!(pi.derivative("filter", &values).unwrap(), 0.0);

    configured.parameters = Values::from([
        ("kp".into(), f64::MAX),
        ("ki".into(), -f64::MAX),
        ("kd".into(), 1.0),
        ("tau".into(), 0.5),
    ]);
    let pid = BuiltIn::resolve(&document, &configured).unwrap();
    assert_eq!(pid.output("y", &values).unwrap(), -4.0);
    assert_eq!(pid.derivative("filter", &values).unwrap(), -4.0);
}

#[test]
fn pid_declares_exact_ports_parameters_states_and_keeps_its_input_dependency() {
    let document = Document::from_json(ACTIVE).unwrap();
    for field in ["inputs", "outputs", "parameters", "initial_state"] {
        let mut data: Value = serde_json::from_str(ACTIVE).unwrap();
        data["definitions"]["controller"][field] = if field.ends_with('s') && field != "parameters"
        {
            json!([])
        } else {
            json!({})
        };
        let definition = serde_json::from_value(data["definitions"]["controller"].clone()).unwrap();
        let mut invalid = document.clone();
        invalid.definitions.insert("controller".into(), definition);
        assert!(BuiltIn::resolve(&invalid, &instance("controller"))
            .unwrap_err()
            .to_string()
            .contains("requires"));
    }
    let mut configured = instance("controller");
    configured.parameters.insert("tau".into(), -1.0);
    assert!(BuiltIn::resolve(&document, &configured)
        .unwrap_err()
        .to_string()
        .contains("positive finite tau"));
    configured.parameters.insert("tau".into(), 0.1);
    configured.parameters.insert("ki".into(), f64::INFINITY);
    assert!(BuiltIn::resolve(&document, &configured)
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
    configured.parameters.remove("ki");
    configured.initial_state.insert("filter".into(), f64::NAN);
    assert!(BuiltIn::resolve(&document, &configured)
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
    let mut invalid = document.clone();
    invalid
        .definitions
        .get_mut("controller")
        .unwrap()
        .parameters
        .insert("kp".into(), f64::INFINITY);
    assert!(BuiltIn::resolve(&invalid, &instance("controller"))
        .unwrap_err()
        .to_string()
        .contains("non-finite"));

    let mut unwired = document.clone();
    unwired.root.connections.clear();
    assert!(CompiledDiagram::compile(&unwired)
        .unwrap_err()
        .to_string()
        .contains(r#"["axis", "pid"]."u""#));
    let mut data: Value = serde_json::from_str(ACTIVE).unwrap();
    data["definitions"]["controller"]["parameters"] = json!({"kp":0,"ki":0,"kd":0,"tau":0.5});
    data["root"]["connections"][0]["source"]["instance"] = json!("axis");
    let cycle = Document::from_json(&data.to_string()).unwrap();
    let error = CompiledDiagram::compile(&cycle).unwrap_err().to_string();
    assert!(
        error.contains("cycle") && error.contains(r#"["axis", "pid"]."y""#),
        "{error}"
    );
}

fn check_controller<S: Stepper>(stepper: S, first_filter: f64, first_y: f64, second_y: f64) {
    let document = Document::from_json(ACTIVE).unwrap();
    let mut run = Run::new(CompiledDiagram::compile(&document).unwrap(), stepper, 0.25).unwrap();
    let filter = run.state_slot(&pid("filter")).unwrap();
    let integral = run.state_slot(&pid("integral")).unwrap();
    assert_eq!(run.observation().signals[&pid("y")], 3.0);
    let first = run.step().unwrap();
    assert_eq!(first.time, 0.25);
    close(first.snapshot.signals[&pid("y")], first_y);
    assert_eq!(
        first.snapshot.signals[&name(&["axis"], "y")],
        first.snapshot.signals[&pid("y")]
    );
    assert_eq!(run.state()[integral], 0.25);
    close(run.state()[filter], first_filter);
    let named = BuiltIn::resolve(&document, &instance("controller")).unwrap();
    let input = Values::from([("u".into(), 1.0)]);
    let state = Values::from([("integral".into(), 0.25), ("filter".into(), first_filter)]);
    let values = Evaluation {
        time: 0.25,
        inputs: &input,
        state: &state,
    };
    close(named.output("y", &values).unwrap(), first_y);
    close(
        named.derivative("filter", &values).unwrap(),
        (1.0 - first_filter) / 0.5,
    );

    run.pause();
    let recorded = run.trace()[1].snapshot.clone();
    let accepted_state = run.state().to_vec();
    run.edit_parameter(&pid("ki"), 3.0).unwrap();
    close(run.observation().signals[&pid("y")], first_y + 0.5);
    assert!(run
        .edit_parameter(&pid("tau"), 0.0)
        .unwrap_err()
        .to_string()
        .contains("positive finite tau"));
    let overflow = run
        .edit_parameter(&pid("tau"), f64::from_bits(1))
        .unwrap_err()
        .to_string();
    assert!(overflow.contains("non-finite"), "{overflow}");
    assert_eq!(run.state(), accepted_state);
    close(run.observation().signals[&pid("y")], first_y + 0.5);
    assert_eq!(run.trace()[1].snapshot.signals, recorded.signals);
    run.resume();
    let next = run.step().unwrap();
    assert_eq!(next.time, 0.5);
    close(next.snapshot.signals[&pid("y")], second_y);

    run.pause();
    let held_filter = run.state()[filter];
    run.edit_parameter(&pid("kd"), 0.0).unwrap();
    run.resume();
    run.step().unwrap();
    assert_eq!(run.state()[filter], held_filter);
    run.pause();
    run.edit_parameter(&pid("tau"), 0.25).unwrap();
    run.edit_parameter(&pid("kd"), 0.5).unwrap();
    let output = run.observation().signals[&pid("y")];
    close(
        output,
        2.0 + 3.0 * run.state()[integral] + 2.0 * (1.0 - held_filter),
    );
    run.edit_parameter(&pid("tau"), 0.5).unwrap();
    run.restart().unwrap();
    assert_eq!(run.time(), 0.0);
    assert_eq!(run.state(), &[0.0, 0.0]);
    assert_eq!(run.observation().signals[&pid("y")], 3.0);
    run.resume();
    close(
        run.step().unwrap().snapshot.signals[&pid("y")],
        first_y + 0.5,
    );
}

#[test]
fn pid_accepted_states_and_paused_tuning_match_reference_for_both_solvers() {
    check_controller(ForwardEuler, 0.5, 11.0 / 4.0, 15.0 / 4.0);
    check_controller(
        RungeKutta4,
        151.0 / 384.0,
        1097.0 / 384.0,
        570385.0 / 147456.0,
    );
}

#[test]
fn pid_overflowing_step_rolls_back_and_a_shorter_retry_succeeds() {
    let mut document = Document::from_json(ACTIVE).unwrap();
    let step = &mut document.definitions.get_mut("source").unwrap().parameters;
    step.insert("before".into(), 0.0);
    step.insert("after".into(), 4.0);
    document
        .definitions
        .get_mut("controller")
        .unwrap()
        .parameters
        .insert("tau".into(), f64::MIN_POSITIVE);
    for stepper in [&ForwardEuler as &dyn Stepper, &RungeKutta4] {
        let mut diagram = CompiledDiagram::compile(&document).unwrap();
        let start = diagram.restart(0.0, &[0.0, 0.0]).unwrap();
        let error = advance(&mut diagram, stepper, 0.0, &[0.0, 0.0], 0.5)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains(r#"["axis", "pid"]."y""#) && error.contains("non-finite"),
            "{error}"
        );
        assert_eq!(
            diagram.evaluate(0.0, &[0.0, 0.0]).unwrap().signals,
            start.signals
        );
        let retry = advance(&mut diagram, stepper, 0.0, &[0.0, 0.0], 0.25).unwrap();
        assert_eq!(retry.time, 0.25);
        assert_eq!(retry.state, [0.0, 0.0]);
        assert_eq!(retry.snapshot.signals[&pid("y")], 0.0);
    }
}

#[test]
fn pid_failed_restart_preserves_tuning_and_the_accepted_state() {
    let mut document = Document::from_json(ACTIVE).unwrap();
    let step = &mut document.definitions.get_mut("source").unwrap().parameters;
    step.insert("before".into(), 4.0);
    step.insert("after".into(), 0.0);
    document
        .definitions
        .get_mut("controller")
        .unwrap()
        .parameters
        .insert("kd".into(), 0.0);
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.25,
    )
    .unwrap();
    run.step().unwrap();
    run.step().unwrap();
    run.pause();
    run.edit_parameter(&pid("tau"), f64::MIN_POSITIVE).unwrap();
    run.edit_parameter(&pid("kd"), 0.5).unwrap();
    let before = run.observation().signals.clone();
    let state = run.state().to_vec();
    assert!(run
        .restart()
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
    assert_eq!(run.time(), 0.5);
    assert_eq!(run.trace_generation(), 0);
    assert_eq!(run.trace().len(), 3);
    assert_eq!(run.observation().signals, before);
    assert_eq!(run.state(), state);
    run.resume();
    assert_eq!(
        run.step().unwrap().snapshot.signals[&pid("y")],
        before[&pid("y")]
    );
}

#[test]
fn pid_initial_overrides_and_tuning_are_independent_in_a_cascade() {
    let mut data: Value = serde_json::from_str(ACTIVE).unwrap();
    data["definitions"]["difference"] = json!({
        "kind":"built_in","operation":"signed_sum","inputs":["reference","position"],"outputs":["y"],
        "parameters":{"reference":1,"position":-1},"initial_state":{}
    });
    data["definitions"]["plant"] = json!({
        "kind":"built_in","operation":"integrator","inputs":["u"],"outputs":["y"],
        "parameters":{},"initial_state":{"x":0}
    });
    data["definitions"]["axis"]["graph"]["instances"]["pid"]["initial_state"] = json!({"filter":1});
    data["root"]["instances"]["inner"] =
        json!({"definition":"controller","parameters":{},"initial_state":{"integral":1}});
    data["root"]["instances"]["difference"] =
        json!({"definition":"difference","parameters":{},"initial_state":{}});
    data["root"]["instances"]["plant"] =
        json!({"definition":"plant","parameters":{},"initial_state":{}});
    data["root"]["connections"].as_array_mut().unwrap().extend([
        json!({"source":{"instance":"axis","port":"y"},"destination":{"instance":"difference","port":"reference"}}),
        json!({"source":{"instance":"plant","port":"y"},"destination":{"instance":"difference","port":"position"}}),
        json!({"source":{"instance":"difference","port":"y"},"destination":{"instance":"inner","port":"u"}}),
        json!({"source":{"instance":"inner","port":"y"},"destination":{"instance":"plant","port":"u"}}),
    ]);
    let document = Document::from_json(&data.to_string()).unwrap();
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.25,
    )
    .unwrap();
    let inner_y = name(&["inner"], "y");
    assert_eq!(run.observation().signals[&pid("y")], 2.0);
    assert_eq!(run.observation().signals[&inner_y], 7.0);
    run.step().unwrap();
    run.pause();
    let y = run.observation().signals[&pid("y")];
    let state_before = run.state().to_vec();
    let inner_before = run.observation().signals[&inner_y];
    run.edit_parameter(&name(&["inner"], "ki"), -2.0).unwrap();
    let edited = run.observation();
    assert_eq!(edited.signals[&pid("y")], y);
    assert_ne!(edited.signals[&inner_y], inner_before);
    assert_eq!(run.state(), state_before);
    run.restart().unwrap();
    assert_eq!(run.observation().signals[&pid("y")], 2.0);
    assert_eq!(run.observation().signals[&inner_y], 4.0);
}

#[test]
fn pid_as_pi_matches_every_pilot_reference_and_position_with_both_solvers() {
    let original = include_str!("fixtures/native_pilot.json");
    let pilot = Document::from_json(original).unwrap();
    let mut replacement: Value = serde_json::from_str(original).unwrap();
    let pid_document: Value = serde_json::from_str(ACTIVE).unwrap();
    replacement["definitions"]["pid"] = pid_document["definitions"]["controller"].clone();
    replacement["definitions"]["pid"]["parameters"]["kd"] = json!(0);
    replacement["root"]["instances"]["controller"]["definition"] = json!("pid");
    for connection in replacement["root"]["connections"].as_array_mut().unwrap() {
        if connection["source"]["instance"] == "controller" {
            connection["source"]["port"] = json!("y");
        }
        if connection["destination"]["instance"] == "controller" {
            connection["destination"]["port"] = json!("u");
        }
    }
    let replacement = Document::from_json(&replacement.to_string()).unwrap();
    assert!(matches!(
        replacement.definitions["pid"].kind,
        DefinitionKind::BuiltIn { .. }
    ));
    for stepper in [&ForwardEuler as &dyn Stepper, &RungeKutta4] {
        let mut original = CompiledDiagram::compile(&pilot).unwrap();
        let mut updated = CompiledDiagram::compile(&replacement).unwrap();
        let reference = name(&["reference"], "y");
        let position = name(&["plant"], "q");
        let mut a = original.initial_state().to_vec();
        let mut b = updated.initial_state().to_vec();
        let mut time = 0.0;
        let start_a = original.restart(time, &a).unwrap();
        let start_b = updated.restart(time, &b).unwrap();
        assert_eq!(start_a.signals[&reference], start_b.signals[&reference]);
        assert_eq!(start_a.signals[&position], start_b.signals[&position]);
        for _ in 0..1000 {
            let next_a = advance(&mut original, stepper, time, &a, 0.001).unwrap();
            let next_b = advance(&mut updated, stepper, time, &b, 0.001).unwrap();
            assert_eq!(next_a.time, next_b.time);
            assert_eq!(
                next_a.snapshot.signals[&reference],
                next_b.snapshot.signals[&reference]
            );
            assert_eq!(
                next_a.snapshot.signals[&position],
                next_b.snapshot.signals[&position]
            );
            (time, a, b) = (next_a.time, next_a.state, next_b.state);
        }
    }
}
