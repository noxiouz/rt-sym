use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::{Run, RunMode, TraceSample};
use rt_sym::solver::ForwardEuler;
use rt_sym::Document;
use serde_json::{json, Value};

fn builtin(operation: &str, inputs: &[&str], parameters: Value, states: Value) -> Value {
    json!({
        "kind": "built_in", "operation": operation, "inputs": inputs, "outputs": ["y"],
        "parameters": parameters, "initial_state": states
    })
}

fn equation(source: &str, parameters: Value, states: Value) -> Value {
    json!({
        "kind": "equation", "source": source, "inputs": [], "outputs": ["y"],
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

fn diagram(definitions: Value, instances: Value, connections: Vec<Value>) -> CompiledDiagram {
    let model = json!({
        "version": 1, "definitions": definitions,
        "root": {"instances": instances, "connections": connections}
    });
    CompiledDiagram::compile(&Document::from_json(&model.to_string()).unwrap()).unwrap()
}

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn signal(snapshot: &Snapshot, path: &[&str], output: &str) -> f64 {
    snapshot.signals[&name(path, output)]
}

fn times(trace: &[TraceSample]) -> Vec<f64> {
    trace.iter().map(|sample| sample.time).collect()
}

fn compare_traces(left: &[TraceSample], right: &[TraceSample]) {
    assert_eq!(times(left), times(right));
    for (left, right) in left.iter().zip(right) {
        assert_eq!(left.snapshot.signals, right.snapshot.signals);
        assert_eq!(left.snapshot.derivatives, right.snapshot.derivatives);
    }
}

fn controller_diagram(tuned_left_gain: Option<f64>) -> CompiledDiagram {
    let controller = json!({
        "kind": "subsystem", "inputs": ["error"], "outputs": ["command"],
        "parameters": {}, "initial_state": {},
        "graph": {
            "instances": {"p": instance("gain"), "i": instance("integrator"), "sum": instance("sum")},
            "connections": [
                wire(("p", "y"), ("sum", "p")), wire(("i", "y"), ("sum", "i"))
            ]
        },
        "bindings": {
            "inputs": {"error": [endpoint("p", "u"), endpoint("i", "u")]},
            "outputs": {"command": endpoint("sum", "y")}
        }
    });
    let mut definitions = json!({
        "controller": controller,
        "one": builtin("constant", &[], json!({"value": 1}), json!({})),
        "gain": builtin("gain", &["u"], json!({"gain": 2}), json!({})),
        "integrator": builtin("integrator", &["u"], json!({}), json!({"x": 0})),
        "sum": builtin("signed_sum", &["p", "i"], json!({"p": 1, "i": 1}), json!({})),
        "rate": builtin("differentiator", &["u"], json!({}), json!({}))
    });
    let left = if let Some(gain) = tuned_left_gain {
        let mut tuned = controller;
        tuned["graph"]["instances"]["p"]["parameters"]["gain"] = json!(gain);
        definitions["tuned_controller"] = tuned;
        instance("tuned_controller")
    } else {
        instance("controller")
    };
    diagram(
        definitions,
        json!({"left": left, "right": instance("controller"), "source": instance("one"), "rate": instance("rate")}),
        vec![
            wire(("source", "y"), ("left", "error")),
            wire(("source", "y"), ("right", "error")),
            wire(("left", "command"), ("rate", "u")),
        ],
    )
}

#[test]
fn paused_edit_evolves_one_nested_controller_without_rewriting_trace_or_sibling() {
    let mut run = Run::new(controller_diagram(None), ForwardEuler, 0.5).unwrap();
    assert_eq!(run.mode(), RunMode::Running);
    assert_eq!(run.trace_generation(), 0);
    assert_eq!(times(run.trace()), [0.]);
    let left_gain = name(&["left", "p"], "gain");
    assert!(run.edit_parameter(&left_gain, 3.).is_err());
    let left_state = run.state_slot(&name(&["left", "i"], "x")).unwrap();
    let right_state = run.state_slot(&name(&["right", "i"], "x")).unwrap();
    run.step().unwrap();
    assert_eq!(run.pause(), 0.5);
    assert_eq!(run.pause(), 0.5);
    assert_eq!(run.mode(), RunMode::Paused);
    assert!(run.step().is_err());
    let original = run.trace().to_vec();
    run.edit_parameter(&left_gain, 3.).unwrap();
    assert_eq!(run.time(), 0.5);
    assert_eq!(run.state()[left_state], 0.5);
    assert_eq!(run.state()[right_state], 0.5);
    assert_eq!(signal(run.observation(), &["left"], "command"), 3.5);
    assert_eq!(signal(run.observation(), &["right"], "command"), 2.5);
    assert_eq!(signal(run.observation(), &["rate"], "y"), 1.);
    assert_eq!(signal(&run.trace()[1].snapshot, &["left"], "command"), 2.5);
    compare_traces(run.trace(), &original);
    assert_eq!(run.time(), 0.5);
    run.resume();
    run.resume();
    assert_eq!(run.mode(), RunMode::Running);
    assert_eq!(run.step().unwrap().time, 1.);
    assert_eq!(times(run.trace()), [0., 0.5, 1.]);
    compare_traces(&run.trace()[..2], &original);
    assert_eq!(signal(run.observation(), &["left"], "command"), 4.);
    assert_eq!(signal(run.observation(), &["right"], "command"), 3.);
    assert_eq!(signal(run.observation(), &["rate"], "y"), 3.);

    run.pause();
    run.restart().unwrap();
    assert_eq!(run.mode(), RunMode::Paused);
    assert_eq!(run.trace_generation(), 1);
    assert_eq!(times(run.trace()), [0.]);
    assert_eq!(run.time(), 0.);
    assert_eq!(run.state(), [0., 0.]);
    assert_eq!(signal(run.observation(), &["left"], "command"), 3.);
    assert_eq!(signal(run.observation(), &["rate"], "y"), 0.);
    run.resume();

    let mut fresh = Run::new(controller_diagram(Some(3.)), ForwardEuler, 0.5).unwrap();
    for _ in 0..3 {
        run.step().unwrap();
        fresh.step().unwrap();
    }
    compare_traces(run.trace(), fresh.trace());
    assert_eq!(run.state(), fresh.state());
    run.restart().unwrap();
    assert_eq!(run.mode(), RunMode::Running);
    assert_eq!(run.trace_generation(), 2);
}

#[test]
fn invalid_edits_leave_parameters_live_observation_state_and_trace_intact() {
    let mut run = Run::new(controller_diagram(None), ForwardEuler, 0.5).unwrap();
    run.step().unwrap();
    run.pause();
    let before = run.trace().to_vec();
    for (target, value, expected) in [
        (
            name(&["left", "missing"], "gain"),
            3.,
            "unknown executable leaf",
        ),
        (name(&["left"], "gain"), 3., "unknown executable leaf"),
        (name(&["left", "p"], "missing"), 3., "undeclared parameter"),
        (
            name(&["left", "p"], "gain"),
            f64::NAN,
            "non-finite parameter",
        ),
        (name(&["left", "sum"], "p"), 0., "must be -1 or 1"),
    ] {
        let error = run.edit_parameter(&target, value).unwrap_err();
        assert!(error.to_string().contains(expected), "{error}");
        assert_eq!(run.mode(), RunMode::Paused);
        assert_eq!(run.time(), 0.5);
        assert_eq!(run.state(), [0.5, 0.5]);
        assert_eq!(signal(run.observation(), &["left"], "command"), 2.5);
        assert_eq!(signal(run.observation(), &["rate"], "y"), 1.);
        compare_traces(run.trace(), &before);
    }
    run.resume();
    run.step().unwrap();
    assert_eq!(signal(run.observation(), &["left"], "command"), 3.);
    assert_eq!(signal(run.observation(), &["rate"], "y"), 1.);
}

#[test]
fn equation_edits_and_failed_restart_are_atomic() {
    let model = diagram(
        json!({
            "equation": equation("x'=1\ny=1/(x-offset)", json!({"offset": 0}), json!({"x": 1})),
            "rate": builtin("differentiator", &["u"], json!({}), json!({}))
        }),
        json!({"a": instance("equation"), "b": instance("equation"), "rate": instance("rate")}),
        vec![wire(("a", "y"), ("rate", "u"))],
    );
    let mut run = Run::new(model, ForwardEuler, 1.).unwrap();
    run.step().unwrap();
    run.pause();
    let history = run.trace().to_vec();
    let offset = name(&["a"], "offset");
    let invalid = run.edit_parameter(&offset, 2.).unwrap_err();
    assert!(
        invalid.to_string().contains("division by zero"),
        "{invalid}"
    );
    assert_eq!(signal(run.observation(), &["a"], "y"), 0.5);
    run.edit_parameter(&offset, 1.).unwrap();
    assert_eq!(signal(run.observation(), &["a"], "y"), 1.);
    assert_eq!(signal(run.observation(), &["b"], "y"), 0.5);
    let failed_restart = run.restart().unwrap_err();
    assert!(
        failed_restart.to_string().contains("division by zero"),
        "{failed_restart}"
    );
    assert_eq!(run.mode(), RunMode::Paused);
    assert_eq!(run.trace_generation(), 0);
    assert_eq!(run.time(), 1.);
    assert_eq!(run.state(), [2., 2.]);
    assert_eq!(signal(run.observation(), &["a"], "y"), 1.);
    assert_eq!(signal(run.observation(), &["rate"], "y"), -0.5);
    compare_traces(run.trace(), &history);
    run.resume();
    run.step().unwrap();
    assert_eq!(signal(run.observation(), &["a"], "y"), 0.5);
    assert_eq!(signal(run.observation(), &["rate"], "y"), 0.);
}

#[test]
fn failed_step_does_not_publish_a_sample_or_advance_sampled_history() {
    let model = diagram(
        json!({
            "equation": equation("x'=rate/x\ny=x", json!({"rate": -1}), json!({"x": 1})),
            "step": builtin("step", &[], json!({"before": 0, "after": 1, "time": 1}), json!({})),
            "rate": builtin("differentiator", &["u"], json!({}), json!({}))
        }),
        json!({"equation": instance("equation"), "step": instance("step"), "rate": instance("rate")}),
        vec![wire(("step", "y"), ("rate", "u"))],
    );
    let mut run = Run::new(model, ForwardEuler, 1.).unwrap();
    let history = run.trace().to_vec();
    let failure = run.step().unwrap_err();
    assert!(
        failure
            .to_string()
            .contains("derivative [\"equation\"].\"x\": equation definition \"equation\", line 1, state derivative \"x\": division by zero"),
        "{failure}"
    );
    assert_eq!(run.mode(), RunMode::Running);
    assert_eq!(run.time(), 0.);
    assert_eq!(run.state(), [1.]);
    assert_eq!(signal(run.observation(), &["rate"], "y"), 0.);
    compare_traces(run.trace(), &history);
    run.pause();
    run.edit_parameter(&name(&["equation"], "rate"), 0.)
        .unwrap();
    run.resume();
    run.step().unwrap();
    assert_eq!(times(run.trace()), [0., 1.]);
    assert_eq!(signal(run.observation(), &["rate"], "y"), 1.);
}

#[test]
fn validate_step_size_and_initial_snapshot_on_run_creation() {
    for size in [0., -1., f64::NAN, f64::INFINITY] {
        assert!(Run::new(controller_diagram(None), ForwardEuler, size).is_err());
    }
    let model = diagram(
        json!({"equation": equation("y=1/zero", json!({"zero": 0}), json!({}))}),
        json!({"equation": instance("equation")}),
        vec![],
    );
    assert!(Run::new(model, ForwardEuler, 0.5).is_err());
}
