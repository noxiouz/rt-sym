use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::Run;
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document};
use serde_json::{json, Value};

const RAMP: &str = include_str!("fixtures/transport_delay.json");
const ROLLBACK: &str = include_str!("fixtures/transport_delay_rollback.json");

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn assert_same_snapshot(actual: Snapshot, expected: &Snapshot) {
    assert_eq!(actual.signals, expected.signals);
    assert_eq!(actual.derivatives, expected.derivatives);
}

#[test]
fn trial_ramp_matches_the_accepted_times_channels_and_states_for_both_solvers() {
    let delayed = name(&["actuator", "lag"], "y");
    let alias = name(&["actuator"], "delayed");
    let document = Document::from_json(RAMP).unwrap();
    let expected = [
        (
            &ForwardEuler as &dyn Stepper,
            [0.0, 0.0, 0.0, 5.0 / 8.0, 7.0 / 4.0],
        ),
        (
            &RungeKutta4 as &dyn Stepper,
            [0.0, 0.0, 7.0 / 16.0, 59.0 / 48.0, 133.0 / 48.0],
        ),
    ];
    for (stepper, x_values) in expected {
        let mut diagram = CompiledDiagram::compile(&document).unwrap();
        let x = diagram.state_slot(&name(&["plant"], "x")).unwrap();
        let z = diagram.state_slot(&name(&["ramp"], "z")).unwrap();
        let mut state = diagram.initial_state().to_vec();
        let mut time = 0.0;
        let mut snapshot = diagram.restart(time, &state).unwrap();
        for (index, (y, position)) in [0.0, 0.0, 2.5, 4.5, 8.5]
            .into_iter()
            .zip(x_values)
            .enumerate()
        {
            assert_eq!(time, index as f64 * 0.25);
            assert_eq!(snapshot.signals[&delayed], y);
            assert_eq!(snapshot.signals[&alias], y);
            assert_eq!(state[z], index as f64);
            assert!((state[x] - position).abs() < 1e-14);
            if index < 4 {
                let next = advance(&mut diagram, stepper, time, &state, 0.25).unwrap();
                (time, state, snapshot) = (next.time, next.state, next.snapshot);
            }
        }
    }
}

#[test]
fn feedback_through_reused_subsystems_starts_at_five_with_independent_history() {
    let mut model: Value = serde_json::from_str(RAMP).unwrap();
    model["definitions"]["transport"]["parameters"]["initial"] = json!(1);
    model["definitions"]["gain"] = json!({
        "kind":"built_in", "operation":"gain", "inputs":["u"], "outputs":["y"],
        "parameters":{"gain":2}, "initial_state":{}
    });
    model["root"] = json!({
        "instances": {
            "left":{"definition":"actuator","parameters":{},"initial_state":{}},
            "right":{"definition":"actuator","parameters":{},"initial_state":{}},
            "two":{"definition":"gain","parameters":{},"initial_state":{}},
            "three":{"definition":"gain","parameters":{"gain":3},"initial_state":{}}
        },
        "connections":[
            {"source":{"instance":"left","port":"delayed"},"destination":{"instance":"two","port":"u"}},
            {"source":{"instance":"two","port":"y"},"destination":{"instance":"left","port":"command"}},
            {"source":{"instance":"right","port":"delayed"},"destination":{"instance":"three","port":"u"}},
            {"source":{"instance":"three","port":"y"},"destination":{"instance":"right","port":"command"}}
        ]
    });
    let mut diagram =
        CompiledDiagram::compile(&Document::from_json(&model.to_string()).unwrap()).unwrap();
    let left = name(&["left", "lag"], "y");
    let right = name(&["right", "lag"], "y");
    assert_eq!(diagram.evaluate(5.0, &[]).unwrap().signals[&left], 1.0);
    assert!(advance(&mut diagram, &ForwardEuler, 5.0, &[], 0.25)
        .unwrap_err()
        .to_string()
        .contains("initialize transport delay"));
    let initial = diagram.restart(5.0, &[]).unwrap();
    assert_eq!(initial.signals[&left], 1.0);
    assert_eq!(initial.signals[&right], 1.0);
    let mut time = 5.0;
    for expected in [1.0, 2.0, 3.0, 5.0, 8.0, 13.0] {
        let next = advance(&mut diagram, &ForwardEuler, time, &[], 0.25).unwrap();
        assert_eq!(next.snapshot.signals[&left], expected);
        time = next.time;
        if time == 5.25 {
            let first_delayed = diagram.evaluate(5.375, &[]).unwrap();
            assert_eq!(first_delayed.signals[&left], 2.0);
            assert_eq!(first_delayed.signals[&right], 3.0);
            assert_same_snapshot(diagram.accept_sample(5.25, &[]).unwrap(), &next.snapshot);
            let error = diagram.evaluate(5.626, &[]).unwrap_err().to_string();
            assert!(error.contains(r#"output ["left", "lag"]."y""#), "{error}");
            assert!(error.contains("causal boundary"), "{error}");
        }
    }
}

#[test]
fn decimal_delay_equal_to_step_reads_the_previous_accepted_input_exactly() {
    let mut document = Document::from_json(RAMP).unwrap();
    let delayed = name(&["actuator", "lag"], "y");
    let driver = name(&["ramp"], "u");
    document
        .definitions
        .get_mut("transport")
        .unwrap()
        .parameters
        .insert("delay".into(), 0.1);
    let diagram = CompiledDiagram::compile(&document).unwrap();
    let mut run = Run::new(diagram, RungeKutta4, 0.1).unwrap();
    let mut prior = run.observation().signals[&driver];
    for _ in 0..24 {
        let sample = run.step().unwrap();
        assert_eq!(sample.snapshot.signals[&delayed], prior);
        prior = sample.snapshot.signals[&driver];
    }
    document
        .definitions
        .get_mut("transport")
        .unwrap()
        .parameters
        .insert("delay".into(), 1.0);
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.1,
    )
    .unwrap();
    for _ in 0..10 {
        assert_eq!(run.step().unwrap().snapshot.signals[&delayed], 0.0);
    }
    assert!(run.time() < 1.0);
}

#[test]
fn rejected_trial_and_restart_leave_the_accepted_history_available_for_retry() {
    let document = Document::from_json(ROLLBACK).unwrap();
    let mut diagram = CompiledDiagram::compile(&document).unwrap();
    let mut state = diagram.initial_state().to_vec();
    let x = diagram.state_slot(&name(&["plant"], "x")).unwrap();
    let delay = name(&["lag"], "y");
    let start = diagram.accept_sample(0.0, &state).unwrap();
    assert_eq!(start.signals[&delay], -1.0);
    let error = advance(&mut diagram, &RungeKutta4, 0.0, &state, 1.0)
        .unwrap_err()
        .to_string();
    assert!(error.contains("division by zero"), "{error}");
    assert_same_snapshot(diagram.evaluate(0.0, &state).unwrap(), &start);
    let mut time = 0.0;
    for (position, delayed) in [(0.0, -1.0), (0.5, 0.0), (3.5, 0.0), (6.5, 0.5)] {
        let next = advance(&mut diagram, &RungeKutta4, time, &state, 0.5).unwrap();
        assert_eq!(next.state[x], position);
        assert_eq!(next.snapshot.signals[&delay], delayed);
        (time, state) = (next.time, next.state);
        if time == 1.5 {
            let mut invalid = state.clone();
            invalid[x] = 1.0;
            assert!(diagram
                .restart(4.0, &invalid)
                .unwrap_err()
                .to_string()
                .contains("division by zero"));
            assert_same_snapshot(diagram.evaluate(time, &state).unwrap(), &next.snapshot);
        }
    }
}

#[test]
fn named_capture_rejects_missing_and_non_finite_values_and_keeps_repeats() {
    let document = Document::from_json(ROLLBACK).unwrap();
    let mut delay = BuiltIn::resolve(&document, &document.root.instances["lag"]).unwrap();
    let state = Values::new();
    let none = Values::new();
    let normal = Values::from([("u".into(), 2.0)]);
    let different = Values::from([("u".into(), 4.0)]);
    let invalid = Values::from([("u".into(), f64::INFINITY)]);
    let at = |time, inputs| Evaluation {
        time,
        inputs,
        state: &state,
    };
    assert!(delay.output_inputs("y").unwrap().is_empty());
    assert_eq!(delay.output("y", &at(5.0, &none)).unwrap(), -1.0);
    assert!(delay.accept_sample(&at(5.0, &none)).is_err());
    delay.restart(&at(5.0, &normal)).unwrap();
    delay.accept_sample(&at(5.0, &different)).unwrap();
    assert!(delay
        .accept_sample(&at(5.5, &invalid))
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
    assert!(delay.restart(&at(1.0, &invalid)).is_err());
    assert_eq!(delay.output("y", &at(5.0, &none)).unwrap(), -1.0);
    assert_eq!(delay.output("y", &at(6.0, &none)).unwrap(), 2.0);
    assert!(delay.output("y", &at(6.01, &none)).is_err());
    assert!(delay.accept_sample(&at(4.0, &normal)).is_err());
}

#[test]
fn invalid_delay_declarations_input_and_requested_step_identify_the_qualified_instance() {
    let document = Document::from_json(RAMP).unwrap();
    fn compile_error(document: &Document, expected: &str) {
        let error = CompiledDiagram::compile(document)
            .err()
            .unwrap()
            .to_string();
        assert!(error.contains(r#"["actuator", "lag"]"#), "{error}");
        assert!(error.contains(expected), "{error}");
    }
    let mut invalid = document.clone();
    invalid
        .definitions
        .get_mut("transport")
        .unwrap()
        .parameters
        .remove("initial");
    compile_error(&invalid, "initial");
    let mut invalid = document.clone();
    let DefinitionKind::Subsystem { graph, .. } =
        &mut invalid.definitions.get_mut("actuator").unwrap().kind
    else {
        unreachable!()
    };
    graph
        .instances
        .get_mut("lag")
        .unwrap()
        .parameters
        .insert("delay".into(), -1.0);
    compile_error(&invalid, "positive effective delay");
    let mut invalid = document.clone();
    invalid
        .definitions
        .get_mut("transport")
        .unwrap()
        .parameters
        .insert("initial".into(), f64::INFINITY);
    let error = CompiledDiagram::compile(&invalid).unwrap_err().to_string();
    assert!(
        error.contains(r#"definition "transport": non-finite parameter "initial""#),
        "{error}"
    );
    let mut invalid = document.clone();
    invalid.root.connections.remove(0);
    compile_error(&invalid, "unconnected required input");

    let diagram = CompiledDiagram::compile(&document).unwrap();
    let error = Run::new(diagram, ForwardEuler, 0.5)
        .err()
        .unwrap()
        .to_string();
    assert!(error.contains(r#"["actuator", "lag"]."y""#), "{error}");
    assert!(
        error.contains("smaller than the requested step 0.5"),
        "{error}"
    );

    // The requested step is too large even when it rounds to a shorter
    // representable interval at a large accepted time.
    let mut document = document;
    document
        .definitions
        .get_mut("transport")
        .unwrap()
        .parameters
        .insert("delay".into(), 1.0);
    let mut diagram = CompiledDiagram::compile(&document).unwrap();
    let time = 2.0_f64.powi(52);
    let state = diagram.initial_state().to_vec();
    diagram.restart(time, &state).unwrap();
    let error = advance(&mut diagram, &ForwardEuler, time, &state, 1.25)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("smaller than the requested step 1.25"),
        "{error}"
    );
}
