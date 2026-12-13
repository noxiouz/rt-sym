use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document};
use serde_json::{json, Value};

#[path = "fixtures/unit_delay_models.rs"]
mod models;

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

#[test]
fn named_unit_delay_previews_captures_and_preserves_the_latest_accepted_values() {
    let mut document = Document::from_json(models::DECAY).unwrap();
    document
        .root
        .instances
        .get_mut("lag")
        .unwrap()
        .parameters
        .insert("initial".into(), -1.0);
    let mut delay = BuiltIn::resolve(&document, &document.root.instances["lag"]).unwrap();
    assert!(delay.output_inputs("y").unwrap().is_empty());
    let empty = Values::new();
    let first = Values::from([("u".into(), 10.0)]);
    let repeat = Values::from([("u".into(), 99.0)]);
    let second = Values::from([("u".into(), 20.0)]);
    let invalid = Values::from([("u".into(), f64::INFINITY)]);
    let at = |time, inputs| Evaluation {
        time,
        inputs,
        state: &empty,
    };
    assert_eq!(delay.output("y", &at(5.0, &empty)).unwrap(), -1.0);
    delay.restart(&at(5.0, &first)).unwrap();
    assert_eq!(delay.output("y", &at(6.0, &empty)).unwrap(), 10.0);
    delay.accept_sample(&at(5.0, &repeat)).unwrap();
    assert_eq!(delay.output("y", &at(5.0, &empty)).unwrap(), -1.0);
    assert_eq!(delay.output("y", &at(5.25, &empty)).unwrap(), 10.0);
    delay.accept_sample(&at(5.25, &second)).unwrap();
    assert!(delay.accept_sample(&at(5.5, &empty)).is_err());
    assert!(delay.accept_sample(&at(5.5, &invalid)).is_err());
    assert!(delay.restart(&at(0.0, &invalid)).is_err());
    assert!(delay.output("y", &at(f64::NAN, &empty)).is_err());
    assert!(delay.accept_sample(&at(5.0, &first)).is_err());
    assert!(delay.output("y", &at(5.0, &empty)).is_err());
    assert_eq!(delay.output("y", &at(5.25, &empty)).unwrap(), 10.0);
    assert_eq!(delay.output("y", &at(5.5, &empty)).unwrap(), 20.0);
}

#[test]
fn requires_exact_declarations_finite_initial_and_a_capture_source() {
    let document = Document::from_json(models::FEEDBACK).unwrap();
    for (field, value) in [
        ("inputs", json!(["other"])),
        ("outputs", json!(["other"])),
        ("parameters", json!({"initial": 1, "delay": 1})),
        ("initial_state", json!({"x": 0})),
    ] {
        let mut data: Value = serde_json::from_str(models::DECAY).unwrap();
        data["definitions"]["unit_delay"][field] = value;
        if field == "inputs" {
            data["root"]["connections"][0]["destination"]["port"] = json!("other");
        }
        let model = Document::from_json(&data.to_string()).unwrap();
        let invalid = CompiledDiagram::compile(&model).unwrap_err().to_string();
        assert!(invalid.contains(r#"["lag"]"#), "{invalid}");
        assert!(
            invalid.contains("operation \"unit_delay\" requires"),
            "{invalid}"
        );
    }
    let mut invalid = document.clone();
    invalid.root.connections.remove(0);
    let error = CompiledDiagram::compile(&invalid).unwrap_err().to_string();
    assert!(
        error.contains(r#"unconnected required input ["memory", "lag"]."u""#),
        "{error}"
    );
    let mut invalid = document.clone();
    invalid
        .definitions
        .get_mut("unit_delay")
        .unwrap()
        .parameters
        .insert("initial".into(), f64::NAN);
    assert!(CompiledDiagram::compile(&invalid)
        .unwrap_err()
        .to_string()
        .contains("non-finite parameter"));
    let mut invalid = document.clone();
    let definition = invalid.definitions.get_mut("unit_delay").unwrap();
    definition.kind = DefinitionKind::BuiltIn {
        operation: "gain".into(),
    };
    definition.parameters = Values::from([("gain".into(), 1.0)]);
    let DefinitionKind::Subsystem { graph, .. } =
        &mut invalid.definitions.get_mut("memory").unwrap().kind
    else {
        unreachable!()
    };
    graph.instances.get_mut("lag").unwrap().parameters.clear();
    let error = CompiledDiagram::compile(&invalid).unwrap_err().to_string();
    assert!(error.contains("cycle"), "{error}");
    assert!(error.contains(r#"["memory", "lag"]."y""#), "{error}");
}

#[test]
fn both_solvers_hold_the_previous_output_for_every_trial_and_publish_the_next_rate() {
    let model = Document::from_json(models::FEEDBACK).unwrap();
    let delay = name(&["memory", "lag"], "y");
    let alias = name(&["memory"], "y");
    for stepper in [&ForwardEuler as &dyn Stepper, &RungeKutta4] {
        let mut diagram = CompiledDiagram::compile(&model).unwrap();
        let mut time = 0.0;
        let mut state = diagram.initial_state().to_vec();
        let error = advance(&mut diagram, stepper, time, &state, 0.25)
            .unwrap_err()
            .to_string();
        assert!(error.contains("initialize unit delay"), "{error}");
        let initial = diagram.accept_sample(time, &state).unwrap();
        assert_eq!(initial.signals[&delay], 1.0);
        assert_eq!(initial.derivatives, [1.0]);
        assert!(advance(&mut diagram, stepper, 0.125, &state, 0.25)
            .unwrap_err()
            .to_string()
            .contains("must equal the last accepted delay time"));
        let endpoint = diagram.evaluate(0.25, &[0.25]).unwrap();
        assert_eq!(endpoint.signals[&delay], 2.0);
        assert_eq!(endpoint.derivatives, [2.0]);
        assert_eq!(
            diagram.evaluate(0.0, &state).unwrap().signals,
            initial.signals
        );
        for (step, expected_time, output, position) in [
            (0.25, 0.25, 2.0, 0.25),
            (0.125, 0.375, 4.0, 0.5),
            (0.5, 0.875, 8.0, 2.5),
        ] {
            let next = advance(&mut diagram, stepper, time, &state, step).unwrap();
            (time, state) = (next.time, next.state);
            assert_eq!(time, expected_time);
            assert_eq!(state, [position]);
            assert_eq!(next.snapshot.signals[&delay], output);
            assert_eq!(next.snapshot.signals[&alias], output);
            assert_eq!(next.snapshot.derivatives, [output]);
            assert_eq!(
                diagram.accept_sample(time, &state).unwrap().signals,
                next.snapshot.signals
            );
        }
    }
}

#[test]
fn unit_delay_captures_the_weighted_endpoint_state_for_rk4() {
    let model = Document::from_json(models::DECAY).unwrap();
    let delay = name(&["lag"], "y");
    for (stepper, expected) in [
        (&ForwardEuler as &dyn Stepper, 0.5),
        (&RungeKutta4 as &dyn Stepper, 233.0 / 384.0),
    ] {
        let mut diagram = CompiledDiagram::compile(&model).unwrap();
        assert_eq!(diagram.restart(0.0, &[1.0]).unwrap().signals[&delay], 0.0);
        let first = advance(&mut diagram, stepper, 0.0, &[1.0], 0.5).unwrap();
        assert_eq!(first.snapshot.signals[&delay], 1.0);
        assert_eq!(
            diagram.accept_sample(first.time, &[99.0]).unwrap().signals[&delay],
            1.0
        );
        assert_eq!(
            diagram.evaluate(0.75, &[99.0]).unwrap().signals[&delay],
            first.state[0]
        );
        assert!(diagram
            .evaluate(0.25, &[1.0])
            .unwrap_err()
            .to_string()
            .contains("precedes the accepted time"));
        let second = advance(&mut diagram, stepper, first.time, &first.state, 0.5).unwrap();
        assert!((second.snapshot.signals[&delay] - expected).abs() < 1e-12);
        assert_eq!(second.snapshot.signals[&delay], first.state[0]);
    }
}

#[test]
fn trial_endpoint_and_restart_failures_keep_the_next_capture_for_retry() {
    let mut diagram = CompiledDiagram::compile(&models::guarded_feedback()).unwrap();
    let delay = name(&["memory", "lag"], "y");
    let start = diagram.restart(0.0, &[0.0]).unwrap();
    let endpoint = advance(&mut diagram, &RungeKutta4, 0.0, &[0.0], 1.0)
        .unwrap_err()
        .to_string();
    assert!(endpoint.contains("division by zero"), "{endpoint}");
    let trial = advance(&mut diagram, &RungeKutta4, 0.0, &[0.0], 2.0)
        .unwrap_err()
        .to_string();
    assert!(trial.contains("division by zero"), "{trial}");
    assert!(diagram
        .restart(5.0, &[2.0])
        .unwrap_err()
        .to_string()
        .contains("division by zero"));
    assert_eq!(
        diagram.evaluate(0.0, &[0.0]).unwrap().signals,
        start.signals
    );
    let mut time = 0.0;
    let mut state = vec![0.0];
    for (step, output, position) in [(0.25, 2.0, 0.25), (0.125, 4.0, 0.5), (0.5, 8.0, 2.5)] {
        let next = advance(&mut diagram, &RungeKutta4, time, &state, step).unwrap();
        (time, state) = (next.time, next.state);
        assert_eq!(state, [position]);
        assert_eq!(next.snapshot.signals[&delay], output);
    }
}

#[test]
fn mutually_wired_reused_unit_delays_capture_one_shared_accepted_snapshot() {
    let mut data: Value = serde_json::from_str(models::FEEDBACK).unwrap();
    data["root"] = json!({
        "instances": {
            "first": models::instance("memory"), "second": models::instance("memory"),
            "two": models::instance("gain"), "three": models::instance("gain")
        },
        "connections": [
            models::wire(("first", "y"), ("two", "u")),
            models::wire(("two", "y"), ("second", "u")),
            models::wire(("second", "y"), ("three", "u")),
            models::wire(("three", "y"), ("first", "u"))
        ]
    });
    data["root"]["instances"]["three"]["parameters"] = json!({"gain": 3});
    let mut diagram =
        CompiledDiagram::compile(&Document::from_json(&data.to_string()).unwrap()).unwrap();
    let a = name(&["first", "lag"], "y");
    let b = name(&["second", "lag"], "y");
    assert_eq!(diagram.restart(5.0, &[]).unwrap().signals[&a], 1.0);
    for (time, expected) in [(5.25, (3.0, 2.0)), (8.0, (6.0, 6.0)), (100.0, (18.0, 12.0))] {
        let preview = diagram.evaluate(time, &[]).unwrap();
        assert_eq!((preview.signals[&a], preview.signals[&b]), expected);
        let accepted = diagram.accept_sample(time, &[]).unwrap();
        assert_eq!(accepted.signals, preview.signals);
    }
}

#[test]
fn unit_delay_slot_coexists_with_transport_delay_and_differentiator() {
    let diagram = CompiledDiagram::compile(&models::mixed_feedback()).unwrap();
    assert!(Run::new(diagram, RungeKutta4, 1.125).is_err());
    let mut run = Run::new(
        CompiledDiagram::compile(&models::mixed_feedback()).unwrap(),
        RungeKutta4,
        0.25,
    )
    .unwrap();
    for (output, transport, rate) in [
        (2.0, -2.0, 4.0),
        (4.0, -2.0, 8.0),
        (8.0, -2.0, 16.0),
        (16.0, 1.0, 32.0),
    ] {
        let next = run.step().unwrap();
        assert_eq!(
            next.snapshot.signals[&name(&["memory", "lag"], "y")],
            output
        );
        assert_eq!(next.snapshot.signals[&name(&["transport"], "y")], transport);
        assert_eq!(next.snapshot.signals[&name(&["rate"], "y")], rate);
    }
}
