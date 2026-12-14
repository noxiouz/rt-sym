use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::{CompactRun, Run};
use rt_sym::solver::{advance, AdaptiveOptions, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::Document;
use serde_json::{json, Value};

const MODEL: &str = include_str!("fixtures/sampled_controls.json");
const MIXED: &str = include_str!("fixtures/sampled_controls_mixed.json");
const ROLLBACK: &str = include_str!("fixtures/sampled_controls_rollback.json");

fn parsed(source: &str) -> Value {
    serde_json::from_str(source).unwrap()
}

fn document(model: &Value) -> Document {
    Document::from_json(&model.to_string()).unwrap()
}

fn compile(model: &Value) -> CompiledDiagram {
    CompiledDiagram::compile(&document(model)).unwrap()
}

fn name(instance: &str, member: &str) -> QualifiedName {
    QualifiedName {
        instance: vec![instance.into()],
        member: member.into(),
    }
}

fn signal(snapshot: &Snapshot, instance: &str) -> f64 {
    snapshot.signals[&name(instance, "y")]
}

fn wire(from: &str, to: &str, port: &str) -> Value {
    json!({"source":{"instance":from,"port":"y"},"destination":{"instance":to,"port":port}})
}

#[test]
fn relay_holds_and_timer_uses_accepted_time_with_fixed_solvers() {
    for solver in [&ForwardEuler as &dyn Stepper, &RungeKutta4] {
        let mut diagram = compile(&parsed(MODEL));
        let mut state = diagram.initial_state().to_vec();
        let mut snapshot = diagram.restart(0., &state).unwrap();
        let mut time = 0.;
        let relay = [0., 1., 1., 0., 0., 1.];
        let timer = [0., 0., 0., 1., 0., 0.];
        let latch = [0., 0., 1., 1., 1., 0.];
        for index in 0..6 {
            assert_eq!(signal(&snapshot, "Relay"), relay[index]);
            assert_eq!(
                signal(&snapshot, "Other relay"),
                if index == 0 { 1. } else { relay[index] }
            );
            assert_eq!(signal(&snapshot, "Timer"), timer[index]);
            assert_eq!(signal(&snapshot, "Latch"), latch[index]);
            if index == 4 {
                assert_eq!(time, 1.);
                assert!((state[0] - 0.25).abs() < 1e-12);
            }
            let accepted = advance(&mut diagram, solver, time, &state, 0.25).unwrap();
            time = accepted.time;
            state = accepted.state;
            snapshot = accepted.snapshot;
        }
    }
}

#[test]
fn named_latch_validates_both_inputs_and_same_time_does_not_sample() {
    let document = document(&parsed(MODEL));
    let mut latch = BuiltIn::resolve(&document, &document.root.instances["Latch"]).unwrap();
    let values = |set, reset| Values::from([("set".into(), set), ("reset".into(), reset)]);
    let empty = Values::new();
    let accepted = values(1., 0.);
    let initial = Evaluation {
        time: 0.,
        inputs: &accepted,
        state: &empty,
    };
    assert_eq!(latch.output("y", &initial).unwrap(), 0.);
    assert!(latch.output_inputs("y").unwrap().is_empty());
    latch.restart(&initial).unwrap();
    assert_eq!(latch.output("y", &initial).unwrap(), 1.);
    let invalid = values(0.5, 1.);
    latch
        .accept_sample(&Evaluation {
            inputs: &invalid,
            ..initial
        })
        .unwrap();
    let later = Evaluation {
        time: 0.25,
        inputs: &invalid,
        ..initial
    };
    assert!(latch
        .accept_sample(&later)
        .unwrap_err()
        .to_string()
        .contains("Boolean input \"set\""));
    assert_eq!(latch.output("y", &later).unwrap(), 1.);
    let both = values(1., 1.);
    latch
        .accept_sample(&Evaluation {
            inputs: &both,
            ..later
        })
        .unwrap();
    assert_eq!(latch.output("y", &later).unwrap(), 0.);
    assert!(latch
        .accept_sample(&initial)
        .unwrap_err()
        .to_string()
        .contains("Restart"));
}

#[test]
fn mixed_histories_capture_once_and_controls_advance_one_hop_per_boundary() {
    let mut diagram = compile(&parsed(MIXED));
    let names = [
        "Relay",
        "Delay",
        "Latch",
        "Timer",
        "Derivative",
        "Transport",
    ];
    let values = |snapshot: &Snapshot| names.map(|name| signal(snapshot, name));
    let initial = diagram.restart(0., &[]).unwrap();
    assert_eq!(values(&initial), [1., 0., 0., 0., 0., 0.]);
    assert_eq!(
        values(&diagram.evaluate(1., &[]).unwrap()),
        [1., 1., 1., 0., 0., 1.]
    );
    assert_eq!(
        values(&diagram.accept_sample(0., &[]).unwrap()),
        values(&initial)
    );
    let later = diagram.accept_sample(1., &[]).unwrap();
    assert_eq!(values(&later), [1., 1., 1., 0., 0., 1.]);
    assert_eq!(
        values(&diagram.accept_sample(2., &[]).unwrap()),
        [1., 1., 1., 1., 0., 1.]
    );
}

#[test]
fn latch_feedback_and_chain_are_independent_of_instance_order() {
    let original = parsed(ROLLBACK);
    for (first, second) in [("A", "Z"), ("Z", "A")] {
        let mut model = original.clone();
        model["root"]["instances"] = json!({
            "Set":{"definition":"constant","parameters":{"value":1},"initial_state":{}},
            "Zero":{"definition":"constant","parameters":{"value":0},"initial_state":{}},
            (first):{"definition":"sr_latch","parameters":{},"initial_state":{}},
            (second):{"definition":"sr_latch","parameters":{},"initial_state":{}},
        });
        model["root"]["connections"] = json!([
            wire("Set", first, "set"),
            wire(first, first, "reset"),
            wire(first, second, "set"),
            wire("Zero", second, "reset"),
        ]);
        let mut diagram = compile(&model);
        let first_values = diagram.restart(0., &[]).unwrap();
        assert_eq!(
            [signal(&first_values, first), signal(&first_values, second)],
            [1., 0.]
        );
        let next = diagram.accept_sample(1., &[]).unwrap();
        assert_eq!([signal(&next, first), signal(&next, second)], [0., 1.]);
        let repeated = diagram.accept_sample(1., &[]).unwrap();
        assert_eq!(
            [signal(&repeated, first), signal(&repeated, second)],
            [0., 1.]
        );
        let later = diagram.accept_sample(2., &[]).unwrap();
        assert_eq!([signal(&later, first), signal(&later, second)], [1., 1.]);
    }
}

#[test]
fn unrelated_startup_output_and_rate_use_the_final_latch_value() {
    let mut model = parsed(ROLLBACK);
    model["root"]["instances"]["Set"]["parameters"]["time"] = json!(0);
    model["definitions"]["guard"]["source"] = json!("x' = 1/u\ny = 1/u");
    model["definitions"]["guard"]["initial_state"] = json!({"x":0});
    let mut diagram = compile(&model);
    let start = diagram.restart(0., &[0., 0.]).unwrap();
    assert_eq!(signal(&start, "Latch"), 1.);
    assert_eq!(signal(&start, "Guard"), 1.);
    assert_eq!(start.derivatives, [1., 1.]);
}

#[test]
fn final_graph_failure_preserves_samples_and_allows_fixed_and_adaptive_retry() {
    let model = parsed(ROLLBACK);
    for solver in [&ForwardEuler as &dyn Stepper, &RungeKutta4] {
        let mut diagram = compile(&model);
        let before = diagram.restart(0., &[0.]).unwrap();
        let error = advance(&mut diagram, solver, 0., &[0.], 0.25)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("Guard") && error.contains("division by zero"),
            "{error}"
        );
        assert_eq!(diagram.evaluate(0., &[0.]).unwrap().signals, before.signals);
        let accepted = advance(&mut diagram, solver, 0., &[0.], 0.125).unwrap();
        assert_eq!(accepted.time, 0.125);
        assert_eq!(accepted.state, [0.125]);
        assert_eq!(signal(&accepted.snapshot, "Timer"), 0.);
        assert_eq!(signal(&accepted.snapshot, "Latch"), 0.);
    }
    let options = AdaptiveOptions {
        min_step: 0.125,
        max_step: 0.25,
        abs_tol: 1e-6,
        rel_tol: 0.,
    };
    let mut adaptive =
        CompactRun::new_adaptive_compact(compile(&model), ForwardEuler, 0.25, options).unwrap();
    adaptive.step().unwrap();
    assert_eq!(adaptive.time(), 0.125);
    assert_eq!(adaptive.trace().len(), 2);
    assert_eq!(adaptive.adaptive_status().unwrap().rejected_steps, 1);
    for id in ["Latch", "Timer"] {
        let slot = adaptive.names().signals[&name(id, "y")];
        assert_eq!(adaptive.observation()[slot], 0.);
    }
}

#[test]
fn timer_deadline_follows_the_local_clock_through_freeze_and_restart() {
    let mut model = parsed(MODEL);
    model["definitions"]["pulse"]["parameters"]["v0"] = json!(1);
    model["definitions"]["pulse"]["parameters"]["v2"] = json!(1);
    let mut run = Run::new(compile(&model), RungeKutta4, 0.25).unwrap();
    let path = [String::from("Timer")];
    run.step().unwrap();
    assert_eq!(signal(run.observation(), "Timer"), 0.);
    run.set_frozen(&path, true).unwrap();
    run.step().unwrap();
    run.step().unwrap();
    run.set_frozen(&path, false).unwrap();
    assert_eq!(run.time(), 0.75);
    assert_eq!(signal(run.observation(), "Timer"), 0.);
    run.step().unwrap();
    assert_eq!(run.time(), 1.);
    assert_eq!(signal(run.observation(), "Timer"), 1.);
    assert_eq!(run.state(), [0.]);
    run.restart().unwrap();
    assert_eq!(signal(run.observation(), "Timer"), 0.);
    run.step().unwrap();
    run.step().unwrap();
    assert_eq!(signal(run.observation(), "Timer"), 1.);

    let mut diagram = compile(&model);
    let failed = diagram
        .restart(2.0_f64.powi(53), &[0.])
        .unwrap_err()
        .to_string();
    assert!(
        failed.contains("Timer") && failed.contains("deadline must be finite and strictly later"),
        "{failed}"
    );
}

#[test]
fn live_invalid_input_waits_until_the_next_sample_and_duration_is_fixed() {
    let mut model = parsed(ROLLBACK);
    let new_input = model["root"]["instances"].as_object_mut().unwrap();
    new_input.insert(
        "Set".into(),
        json!({"definition":"constant","parameters":{"value":0},"initial_state":{}}),
    );
    let mut run = Run::new(compile(&model), ForwardEuler, 0.125).unwrap();
    run.pause();
    let locked = run
        .edit_parameter(&name("Timer", "duration"), 1.)
        .unwrap_err()
        .to_string();
    assert!(locked.contains("fixed for this run"), "{locked}");
    run.edit_parameter(&name("Set", "value"), 0.5).unwrap();
    assert_eq!(signal(run.observation(), "Timer"), 0.);
    assert_eq!(signal(run.observation(), "Latch"), 0.);
    assert_eq!(run.trace().len(), 1);
    run.resume();
    let failure = run.step().unwrap_err().to_string();
    assert!(
        failure.contains("Boolean input") && failure.contains("0.5"),
        "{failure}"
    );
    assert_eq!(run.time(), 0.);
    assert_eq!(run.trace().len(), 1);
}

#[test]
fn frozen_control_does_not_require_its_pretransition_input_graph() {
    let mut model = parsed(ROLLBACK);
    model["definitions"]["guard"]["source"] = json!("y = 1/(1-step+u)");
    model["definitions"]["guard"]["inputs"] = json!(["step", "u"]);
    let wires = model["root"]["connections"].as_array_mut().unwrap();
    wires.retain(|wire| wire["destination"]["instance"] != "Timer");
    wires.push(wire("Guard", "Timer", "u"));
    wires.push(wire("Set", "Guard", "step"));
    let mut run = Run::new(compile(&model), ForwardEuler, 0.25).unwrap();
    run.set_frozen(&["Timer".into()], true).unwrap();
    run.step().unwrap();
    assert_eq!(run.time(), 0.25);
    assert_eq!(signal(run.observation(), "Latch"), 1.);
    assert_eq!(signal(run.observation(), "Guard"), 1.);
    assert_eq!(signal(run.observation(), "Timer"), 0.);
}

#[test]
fn false_at_a_timer_deadline_cancels_and_the_next_true_sample_rearms() {
    let document = document(&parsed(MODEL));
    let mut timer = BuiltIn::resolve(&document, &document.root.instances["Timer"]).unwrap();
    for (time, input, expected) in [
        (0., 1., 0.),
        (0.25, 1., 0.),
        (0.5, -0., 0.),
        (0.75, 1., 0.),
        (1., 1., 0.),
        (1.25, 1., 1.),
        (1.5, 0., 0.),
    ] {
        let inputs = Values::from([("u".into(), input)]);
        let values = Evaluation {
            time,
            inputs: &inputs,
            state: &Values::new(),
        };
        timer.accept_sample(&values).unwrap();
        assert_eq!(timer.output("y", &values).unwrap(), expected);
    }
}

#[test]
fn invalid_declarations_missing_inputs_and_bound_runtime_edits_are_rejected() {
    for (definition, member, bad, detail) in [
        ("hysteresis_relay", "lower", 1.0, "lower < upper"),
        ("sr_latch", "initial", 0.5, "initial requires 0 or 1"),
        ("on_delay_timer", "duration", -0.5, "positive duration"),
    ] {
        let mut model = parsed(MODEL);
        model["definitions"][definition]["parameters"][member] = json!(bad);
        let error = CompiledDiagram::compile(&document(&model))
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("default") && error.contains(detail),
            "{error}"
        );
    }
    let mut model = parsed(MODEL);
    let wires = model["root"]["connections"].as_array_mut().unwrap();
    wires.retain(|edge| edge["destination"] != json!({"instance":"Latch","port":"reset"}));
    let error = CompiledDiagram::compile(&document(&model))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("unconnected required input [\"Latch\"].\"reset\""),
        "{error}"
    );

    let mut model = parsed(MODEL);
    model["version"] = json!(2);
    model["required_features"] = json!(["project_variables"]);
    model["project_variables"] = json!({"wait / Ω":0.5});
    model["root"]["instances"]["Timer"] = json!({
        "definition":"on_delay_timer","parameters":{},"initial_state":{},"parameter_refs":{"duration":"wait / Ω"}
    });
    let mut run = Run::new(compile(&model), ForwardEuler, 0.25).unwrap();
    run.pause();
    let error = run
        .edit_project_variable("wait / Ω", 1.)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("Timer") && error.contains("compile-fixed"),
        "{error}"
    );
    model["project_variables"]["wait / Ω"] = json!(0);
    let error = CompiledDiagram::compile(&document(&model))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("effective") && error.contains("positive duration"),
        "{error}"
    );

    let mut model = parsed(MODEL);
    model["version"] = json!(2);
    model["required_features"] = json!(["subsystem_parameters"]);
    model["definitions"]["Wait"] = json!({
        "kind":"subsystem","parameters":{"seconds":0.5},"initial_state":{},"inputs":["in"],"outputs":["y"],
        "graph":{"instances":{"timer":{"definition":"on_delay_timer","parameters":{},"initial_state":{}}},"connections":[]},
        "bindings":{"inputs":{"in":[{"instance":"timer","port":"u"}]},
                    "outputs":{"y":{"instance":"timer","port":"y"}},
                    "parameters":{"seconds":[{"instance":"timer","member":"duration"}]}}
    });
    model["root"]["instances"]["Timer"] =
        json!({"definition":"Wait","parameters":{},"initial_state":{}});
    for wire in model["root"]["connections"].as_array_mut().unwrap() {
        if wire["destination"]["instance"] == "Timer" {
            wire["destination"]["port"] = json!("in");
        }
    }
    let mut run = Run::new(compile(&model), ForwardEuler, 0.25).unwrap();
    run.pause();
    let error = run
        .edit_parameter(&name("Timer", "seconds"), 2.)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("timer") && error.contains("compile-fixed"),
        "{error}"
    );
}
