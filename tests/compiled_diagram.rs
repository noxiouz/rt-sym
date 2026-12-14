use rt_sym::blocks::{DiagnosticPort, DiagramDiagnostic, PortSide};
use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::Run;
use rt_sym::solver::ForwardEuler;
use rt_sym::Document;
use serde_json::{json, Value};

fn builtin(operation: &str, inputs: &[&str], parameters: Value, states: Value) -> Value {
    json!({
        "kind": "built_in", "operation": operation,
        "inputs": inputs, "outputs": ["y"],
        "parameters": parameters, "initial_state": states
    })
}

fn equation(
    inputs: &[&str],
    outputs: &[&str],
    parameters: Value,
    states: Value,
    source: &str,
) -> Value {
    json!({
        "kind": "equation", "source": source,
        "inputs": inputs, "outputs": outputs,
        "parameters": parameters, "initial_state": states
    })
}

fn subsystem(inputs: &[&str], outputs: &[&str], graph: Value, bindings: Value) -> Value {
    json!({
        "kind": "subsystem", "inputs": inputs, "outputs": outputs,
        "parameters": {}, "initial_state": {},
        "graph": graph, "bindings": bindings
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

fn graph(instances: Value, connections: Vec<Value>) -> Value {
    json!({"instances": instances, "connections": connections})
}

fn load(definitions: Value, root: Value) -> Document {
    Document::from_json(
        &json!({"version": 1, "definitions": definitions, "root": root}).to_string(),
    )
    .unwrap()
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

fn controller_definitions() -> Value {
    let pi = subsystem(
        &["e"],
        &["command"],
        graph(
            json!({
                "p": {"definition": "gain", "parameters": {"gain": 2}, "initial_state": {}},
                "i": instance("gain"), "integral": instance("integrator"), "sum": instance("add")
            }),
            vec![
                wire(("integral", "y"), ("i", "u")),
                wire(("p", "y"), ("sum", "p")),
                wire(("i", "y"), ("sum", "i")),
            ],
        ),
        json!({
            "inputs": {"e": [endpoint("p", "u"), endpoint("integral", "u")]},
            "outputs": {"command": endpoint("sum", "y")}
        }),
    );
    let wrapper = subsystem(
        &["error"],
        &["control"],
        graph(json!({"nested": instance("pi")}), vec![]),
        json!({
            "inputs": {"error": [endpoint("nested", "e")]},
            "outputs": {"control": endpoint("nested", "command")}
        }),
    );
    json!({
        "pi": pi, "wrapper": wrapper,
        "gain": builtin("gain", &["u"], json!({"gain": 1}), json!({})),
        "integrator": builtin("integrator", &["u"], json!({}), json!({"x": 0})),
        "add": builtin("signed_sum", &["p", "i"], json!({"p": 1, "i": 1}), json!({})),
        "zero": builtin("constant", &[], json!({"value": 0}), json!({})),
        "one": builtin("constant", &[], json!({"value": 1}), json!({})),
        "step": builtin("step", &[], json!({"before": 0, "after": 1, "time": 0}), json!({}))
    })
}

#[test]
fn reuse_nested_pi_with_independent_slots_fan_out_and_aliases() {
    let root = graph(
        json!({
            "left": instance("wrapper"), "right": instance("wrapper"),
            "left.nested.integral": instance("integrator"),
            "one": instance("one"), "zero": instance("zero")
        }),
        vec![
            wire(("one", "y"), ("left", "error")),
            wire(("zero", "y"), ("right", "error")),
            wire(("zero", "y"), ("left.nested.integral", "u")),
        ],
    );
    let document = load(controller_definitions(), root);
    let diagram = CompiledDiagram::compile(&document).unwrap();
    let left = diagram
        .state_slot(&name(&["left", "nested", "integral"], "x"))
        .unwrap();
    let right = diagram
        .state_slot(&name(&["right", "nested", "integral"], "x"))
        .unwrap();
    let punctuation = diagram
        .state_slot(&name(&["left.nested.integral"], "x"))
        .unwrap();
    assert_ne!(left, right);
    assert_ne!(left, punctuation);
    let mut state = diagram.initial_state().to_vec();
    assert_eq!(state, [0., 0., 0.]);
    let initial = diagram.evaluate(0., &state).unwrap();
    assert_eq!(initial.derivatives[left], 1.);
    assert_eq!(initial.derivatives[right], 0.);
    assert_eq!(signal(&initial, &["left"], "control"), 2.);
    state[left] = 4.;
    state[punctuation] = 7.;
    let later = diagram.evaluate(1., &state).unwrap();
    assert_eq!(signal(&later, &["left"], "control"), 6.);
    assert_eq!(signal(&later, &["left", "nested"], "command"), 6.);
    assert_eq!(signal(&later, &["left", "nested", "sum"], "y"), 6.);
    assert_eq!(signal(&later, &["right"], "control"), 0.);
    assert_eq!(signal(&later, &["left", "nested", "integral"], "y"), 4.);
    assert_eq!(signal(&later, &["left.nested.integral"], "y"), 7.);
}

#[test]
fn preserve_operand_and_sum_order_in_reused_mixed_subsystems() {
    let large = 2_f64.powi(54);
    let inner = subsystem(
        &["u", "negative"],
        &["value", "sum", "rate"],
        graph(
            json!({
                "expression": instance("expression"), "sum": instance("ordered_sum"),
                "step": instance("trigger"), "rate": instance("differentiator"),
                "scope": instance("scope")
            }),
            vec![
                wire(("step", "y"), ("sum", "c")),
                wire(("sum", "y"), ("rate", "u")),
                wire(("rate", "y"), ("scope", "trace")),
            ],
        ),
        json!({
            "inputs": {
                "u": [endpoint("expression", "u"), endpoint("sum", "a")],
                "negative": [endpoint("sum", "b")]
            },
            "outputs": {
                "value": endpoint("expression", "y"), "sum": endpoint("sum", "y"),
                "rate": endpoint("rate", "y")
            }
        }),
    );
    let outer = subsystem(
        &["u", "negative"],
        &["value", "sum", "rate"],
        graph(json!({"inner": instance("inner")}), vec![]),
        json!({
            "inputs": {"u": [endpoint("inner", "u")], "negative": [endpoint("inner", "negative")]},
            "outputs": {
                "value": endpoint("inner", "value"), "sum": endpoint("inner", "sum"),
                "rate": endpoint("inner", "rate")
            }
        }),
    );
    let document = load(
        json!({
            "inner": inner, "outer": outer,
            "positive": builtin("constant", &[], json!({"value": large}), json!({})),
            "negative": builtin("constant", &[], json!({"value": -large}), json!({})),
            "expression": equation(&["u"], &["y"], json!({"p": large, "rate": 2}),
                                  json!({"x": 1}), "x'=rate\ny=u-p-x"),
            "ordered_sum": builtin("signed_sum", &["a", "b", "c"], json!({"a": 1, "b": 1, "c": 1}), json!({})),
            "trigger": builtin("step", &[], json!({"before": 0, "after": 1, "time": 0.5}), json!({})),
            "differentiator": builtin("differentiator", &["u"], json!({}), json!({})),
            "scope": {"kind": "built_in", "operation": "scope", "inputs": ["trace"],
                      "outputs": [], "parameters": {}, "initial_state": {}}
        }),
        graph(
            json!({
                "positive": instance("positive"), "negative": instance("negative"),
                "left": instance("outer"), "right": instance("outer")
            }),
            ["left", "right"]
                .into_iter()
                .flat_map(|side| {
                    [
                        wire(("positive", "y"), (side, "u")),
                        wire(("negative", "y"), (side, "negative")),
                    ]
                })
                .collect(),
        ),
    );
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.5,
    )
    .unwrap();
    for side in ["left", "right"] {
        assert_eq!(signal(run.observation(), &[side], "value"), -1.);
        assert_eq!(signal(run.observation(), &[side], "sum"), 0.);
        assert_eq!(signal(run.observation(), &[side], "rate"), 0.);
    }
    run.pause();
    run.edit_parameter(&name(&["right", "inner", "expression"], "rate"), 4.)
        .unwrap();
    run.resume();
    run.step().unwrap();
    let snapshot = run.observation();
    for (side, value) in [("left", -2.), ("right", -3.)] {
        assert_eq!(signal(snapshot, &[side], "value"), value);
        assert_eq!(signal(snapshot, &[side, "inner"], "value"), value);
        assert_eq!(signal(snapshot, &[side, "inner", "expression"], "y"), value);
        assert_eq!(signal(snapshot, &[side], "sum"), 1.);
        assert_eq!(signal(snapshot, &[side], "rate"), 2.);
        assert_eq!(signal(snapshot, &[side, "inner", "step"], "y"), 1.);
    }
    assert_eq!(run.state(), [2., 3.]);
    assert!(snapshot
        .signals
        .keys()
        .all(|name| name.instance.last().unwrap() != "scope"));
}

#[test]
fn evaluate_spring_feedback_with_a_mixed_output_plant_independently_of_declaration_order() {
    let mut definitions = controller_definitions();
    definitions["plant"] = equation(
        &["F", "unused"],
        &["q", "v", "force"],
        json!({"m": 1, "b": 3, "k": 1}),
        json!({"q": 0, "v": 0}),
        "q'=v\nv'=(F-b*v-k*q)/m\nq=q\nv=v\nforce=F",
    );
    definitions["subtract"] = builtin(
        "signed_sum",
        &["r", "q"],
        json!({"r": 1, "q": -1}),
        json!({}),
    );
    let mut connections = vec![
        wire(("reference", "y"), ("error", "r")),
        wire(("plant", "q"), ("error", "q")),
        wire(("error", "y"), ("controller", "e")),
        wire(("controller", "command"), ("force", "p")),
        wire(("disturbance", "y"), ("force", "i")),
        wire(("force", "y"), ("plant", "F")),
    ];
    let instances = json!({
        "reference": instance("step"), "plant": instance("plant"), "error": instance("subtract"),
        "controller": instance("pi"), "force": instance("add"), "disturbance": instance("zero")
    });
    let original = CompiledDiagram::compile(&load(
        definitions.clone(),
        graph(instances.clone(), connections.clone()),
    ))
    .unwrap();
    // Reverse the serialized declarations before checked loading, and reverse the connection list.
    connections.reverse();
    let mut declaration_parts: Vec<_> = instances
        .as_object()
        .unwrap()
        .iter()
        .map(|(name, instance)| format!("{}:{instance}", json!(name)))
        .collect();
    declaration_parts.reverse();
    let reversed = Document::from_json(&format!(
        "{{\"version\":1,\"definitions\":{definitions},\"root\":{{\"instances\":{{{}}},\"connections\":{}}}}}",
        declaration_parts.join(","), json!(connections)
    )).unwrap();
    let reordered = CompiledDiagram::compile(&reversed).unwrap();
    let initial = original.evaluate(0., original.initial_state()).unwrap();
    let again = reordered.evaluate(0., reordered.initial_state()).unwrap();
    assert_eq!(initial.signals, again.signals);
    assert_eq!(initial.derivatives, again.derivatives);
    assert_eq!(signal(&initial, &["force"], "y"), 2.);
    assert_eq!(signal(&initial, &["plant"], "force"), 2.);
    let q = original.state_slot(&name(&["plant"], "q")).unwrap();
    let v = original.state_slot(&name(&["plant"], "v")).unwrap();
    assert_eq!(initial.derivatives[q], 0.);
    assert_eq!(initial.derivatives[v], 2.);
}

#[test]
fn report_real_instantaneous_cycle_without_downstream_dependents() {
    let definitions = json!({
        "constant": builtin("constant", &[], json!({"value": 3}), json!({})),
        "sum": builtin("signed_sum", &["r", "y"], json!({"r": 1, "y": -1}), json!({})),
        "gain": builtin("gain", &["u"], json!({"gain": 2}), json!({}))
    });
    let root = graph(
        json!({
            "reference": instance("constant"), "sum.dot": instance("sum"),
            "gain": instance("gain"), "a_downstream": instance("gain")
        }),
        vec![
            wire(("reference", "y"), ("sum.dot", "r")),
            wire(("sum.dot", "y"), ("gain", "u")),
            wire(("gain", "y"), ("sum.dot", "y")),
            wire(("gain", "y"), ("a_downstream", "u")),
        ],
    );
    let diagnostic = CompiledDiagram::compile(&load(definitions, root)).unwrap_err();
    let error = diagnostic.to_string();
    assert!(error.contains("instantaneous output cycle"), "{error}");
    assert!(error.contains("[\"sum.dot\"].\"y\""), "{error}");
    assert!(error.contains("[\"gain\"].\"y\""), "{error}");
    assert!(!error.contains("a_downstream"), "{error}");
    let Some(DiagramDiagnostic::InstantaneousCycle { targets }) = diagnostic.diagnostic() else {
        panic!("expected cycle detail");
    };
    assert_eq!(targets.len(), 2);
    for (target, name) in targets.iter().zip(["sum.dot", "gain"]) {
        assert_eq!(target.path, [name]);
        assert_eq!(target.side, PortSide::Outputs);
        assert_eq!(target.port, "y");
        assert_eq!(target.lane, None);
    }
}

#[test]
fn diagram_check_preserves_derivative_cycle_and_sample_capture_error_order() {
    let definitions = json!({
        "gain": builtin("gain", &["u"], json!({"gain": 1}), json!({})),
        "delay": builtin("unit_delay", &["u"], json!({"initial": 0}), json!({})),
        "integrator": builtin("integrator", &["u"], json!({}), json!({"x": 0})),
    });
    let mut instances = json!({"gain": instance("gain"), "unwired delay": instance("delay")});
    let loop_wire = wire(("gain", "y"), ("gain", "u"));
    let check = |instances| {
        CompiledDiagram::compile(&load(
            definitions.clone(),
            graph(instances, vec![loop_wire.clone()]),
        ))
        .unwrap_err()
    };
    assert!(matches!(
        check(instances.clone()).diagnostic(),
        Some(DiagramDiagnostic::InstantaneousCycle { .. })
    ));
    instances["unwired derivative"] = instance("integrator");
    assert_eq!(
        check(instances).to_string(),
        r#"unconnected required input ["unwired derivative"]."u""#
    );
}

#[test]
fn report_recursive_subsystem_paths_separately_from_signal_cycles() {
    let definitions = json!({
        "first": subsystem(&[], &[], graph(json!({"child": instance("second")}), vec![]), json!({"inputs": {}, "outputs": {}})),
        "second": subsystem(&[], &[], graph(json!({"again": instance("first")}), vec![]), json!({"inputs": {}, "outputs": {}}))
    });
    let document = load(
        definitions,
        graph(json!({"root": instance("first")}), vec![]),
    );
    let error = CompiledDiagram::compile(&document).unwrap_err().to_string();
    assert!(
        error.contains("recursive subsystem definition \"first\""),
        "{error}"
    );
    assert!(
        error.contains("[\"root\", \"child\", \"again\"]"),
        "{error}"
    );
}

#[test]
fn reject_missing_required_operands_and_malformed_executable_blocks() {
    for (block, expected, port) in [
        (
            builtin("integrator", &["u"], json!({}), json!({"x": 0})),
            "unconnected required input [\"outer\", \"leaf\"].\"u\"",
            Some("u"),
        ),
        (
            equation(&["in"], &["y"], json!({}), json!({"x": 0}), "x'=in\ny=x"),
            "unconnected required input [\"outer\", \"leaf\"].\"in\"",
            Some("in"),
        ),
        (
            builtin("gain", &["u"], json!({"gain": 1}), json!({})),
            "unconnected required input [\"outer\", \"leaf\"].\"u\"",
            Some("u"),
        ),
        (
            builtin("unit_delay", &["u"], json!({"initial": 0}), json!({})),
            "unconnected required input [\"outer\", \"leaf\"].\"u\"",
            Some("u"),
        ),
        (
            builtin(
                "transport_delay",
                &["u"],
                json!({"delay": 1, "initial": 0}),
                json!({}),
            ),
            "unconnected required input [\"outer\", \"leaf\"].\"u\"",
            Some("u"),
        ),
        (
            builtin("opaque", &[], json!({}), json!({})),
            "unsupported built-in operation",
            None,
        ),
        (
            builtin("gain", &["u"], json!({}), json!({})),
            "requires parameters",
            None,
        ),
    ] {
        let outer = subsystem(
            &[],
            &[],
            graph(json!({"leaf": instance("leaf")}), vec![]),
            json!({"inputs": {}, "outputs": {}}),
        );
        let document = load(
            json!({"outer": outer, "leaf": block}),
            graph(json!({"outer": instance("outer")}), vec![]),
        );
        let error = CompiledDiagram::compile(&document).unwrap_err();
        assert_eq!(
            error.diagnostic(),
            port.map(|port| DiagramDiagnostic::MissingInput {
                target: DiagnosticPort {
                    path: vec!["outer".into(), "leaf".into()],
                    port: port.to_owned(),
                    side: PortSide::Inputs,
                    lane: None,
                },
            })
            .as_ref()
        );
        let error = error.to_string();
        assert!(
            error.contains(expected) && error.contains("[\"outer\", \"leaf\"]"),
            "{error}"
        );
    }

    let mut unsupported = subsystem(
        &[],
        &[],
        graph(json!({}), vec![]),
        json!({"inputs": {}, "outputs": {}}),
    );
    unsupported["initial_state"] = json!({"x": 1});
    let document = load(
        json!({"outer": unsupported}),
        graph(json!({"outer": instance("outer")}), vec![]),
    );
    let error = CompiledDiagram::compile(&document).unwrap_err().to_string();
    assert!(
        error.contains("subsystem instance [\"outer\"] declares unsupported subsystem"),
        "{error}"
    );
}

#[test]
fn graph_trials_and_failed_acceptances_or_restarts_leave_histories_unchanged() {
    let definitions = json!({
        "rate": builtin("differentiator", &["u"], json!({}), json!({})),
        "step": builtin("step", &[], json!({"before": 0, "after": 1, "time": 1}), json!({})),
        "guard": equation(&[], &["y"], json!({}), json!({"x": 2}), "x'=1/x\ny=x")
    });
    let document = load(
        definitions,
        graph(
            json!({"step": instance("step"), "guard": instance("guard"), "a": instance("rate"), "b": instance("rate")}),
            vec![
                wire(("step", "y"), ("a", "u")),
                wire(("guard", "y"), ("b", "u")),
            ],
        ),
    );
    let mut diagram = CompiledDiagram::compile(&document).unwrap();
    diagram.accept_sample(0., &[2.]).unwrap();
    let trial = diagram.evaluate(1., &[4.]).unwrap();
    assert_eq!(signal(&trial, &["a"], "y"), 1.);
    assert_eq!(signal(&trial, &["b"], "y"), 2.);
    let failure = diagram.accept_sample(1., &[0.]).unwrap_err().to_string();
    assert!(
        failure.contains("derivative [\"guard\"].\"x\"") && failure.contains("division by zero"),
        "{failure}"
    );
    let committed = diagram.accept_sample(1., &[3.]).unwrap();
    assert_eq!(signal(&committed, &["a"], "y"), 1.);
    assert_eq!(signal(&committed, &["b"], "y"), 1.);

    assert!(diagram.restart(0., &[0.]).is_err());
    let repeat = diagram.accept_sample(1., &[8.]).unwrap();
    assert_eq!(signal(&repeat, &["a"], "y"), 1.);
    assert_eq!(signal(&repeat, &["b"], "y"), 1.);
    let next = diagram.evaluate(2., &[4.]).unwrap();
    assert_eq!(signal(&next, &["b"], "y"), 1.);

    // Reset at the current timestamp must reseed the input and reset the output.
    let reset_current = diagram.restart(1., &[4.]).unwrap();
    assert_eq!(signal(&reset_current, &["a"], "y"), 0.);
    assert_eq!(signal(&reset_current, &["b"], "y"), 0.);
    let continued = diagram.evaluate(1.5, &[4.]).unwrap();
    assert_eq!(signal(&continued, &["b"], "y"), 0.);
    let reset_earlier = diagram.restart(0., &[2.]).unwrap();
    assert_eq!(signal(&reset_earlier, &["b"], "y"), 0.);
    let next = diagram.accept_sample(1., &[3.]).unwrap();
    assert_eq!(signal(&next, &["a"], "y"), 1.);
    assert_eq!(signal(&next, &["b"], "y"), 1.);
}

#[test]
fn expand_deep_acyclic_subsystem_nesting() {
    let mut definitions = json!({
        "end": builtin("constant", &[], json!({"value": 7}), json!({}))
    });
    let mut child = String::from("end");
    for depth in 0..512 {
        let id = format!("layer_{depth}");
        definitions[&id] = subsystem(
            &[],
            &["y"],
            graph(json!({"next": instance(&child)}), vec![]),
            json!({"inputs": {}, "outputs": {"y": endpoint("next", "y")}}),
        );
        child = id;
    }
    let document = load(
        definitions,
        graph(json!({"root": instance(&child)}), vec![]),
    );
    let diagram = CompiledDiagram::compile(&document).unwrap();
    let snapshot = diagram.evaluate(0., &[]).unwrap();
    assert_eq!(signal(&snapshot, &["root"], "y"), 7.);
    assert_eq!(snapshot.signals.len(), 513);
}
