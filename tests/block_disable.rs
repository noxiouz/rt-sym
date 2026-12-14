use rt_sym::blocks::{DiagnosticPort, DiagramDiagnostic, PortSide};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DisabledMode, Document};
use serde_json::{json, Value};

fn fixture() -> Document {
    Document::from_json(include_str!("fixtures/disabled_branch.json")).unwrap()
}

fn path(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|part| (*part).into()).collect()
}

fn name(parts: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path(parts),
        member: member.into(),
    }
}

fn run_shared_branch<S: Stepper>(solver: S) {
    let diagram = CompiledDiagram::compile(&fixture()).unwrap();
    assert_eq!(diagram.disabled_paths()[0].path, path(&["Shell", "Bypass"]));
    let dormant_state = diagram
        .state_slot(&name(&["Shell", "Bypass", "Integral"], "x"))
        .unwrap();
    let active_state = diagram
        .state_slot(&name(&["Shell", "Active", "Integral"], "x"))
        .unwrap();
    let mut run = Run::new(diagram, solver, 0.25).unwrap();
    let readings = |run: &Run<S>| {
        let signals = &run.observation().signals;
        [
            signals[&name(&["Shell"], "effective")],
            signals[&name(&["Shell", "Bypass"], "out")],
            signals[&name(&["Shell", "Bypass", "Integral"], "y")],
            signals[&name(&["Shell", "Delay"], "y")],
            signals[&name(&["Shell"], "active")],
        ]
    };
    assert_eq!(readings(&run), [3.0, 3.0, 0.0, 0.0, 7.0]);
    run.step().unwrap();
    assert_eq!(run.state()[dormant_state], 7.0);
    assert_eq!(run.state()[active_state], 7.75);
    assert_eq!(readings(&run), [3.0, 3.0, 0.0, 0.0, 7.75]);

    for target in [
        &["Shell", "Bypass"][..],
        &["Shell", "Bypass", "Integral"],
        &["Shell", "Delay"],
    ] {
        assert!(run
            .set_frozen(&path(target), true)
            .unwrap_err()
            .to_string()
            .contains("disabled"));
    }
    run.set_frozen(&path(&["Shell"]), true).unwrap();
    run.pause();
    assert!(run
        .edit_parameter(&name(&["Shell", "Delay"], "initial"), 9.0)
        .unwrap_err()
        .to_string()
        .contains("disabled"));
    run.edit_parameter(&name(&["Source"], "value"), 5.0)
        .unwrap();
    assert_eq!(readings(&run), [3.0, 3.0, 0.0, 0.0, 7.75]);
    run.set_frozen(&path(&["Shell"]), false).unwrap();
    assert_eq!(readings(&run), [5.0, 5.0, 0.0, 0.0, 7.75]);
    run.resume();
    run.step().unwrap();
    assert_eq!(run.state()[dormant_state], 7.0);
    assert_eq!(run.state()[active_state], 9.0);
}

#[test]
fn bypass_boundary_and_aliases_follow_the_driver_without_executing_the_body() {
    run_shared_branch(ForwardEuler);
    run_shared_branch(RungeKutta4);
}

#[test]
fn outer_zero_shadows_child_bypass_and_preserves_dormant_states() {
    let mut model = fixture();
    model.root.instances.get_mut("Shell").unwrap().disabled = Some(DisabledMode::Zero);
    let diagram = CompiledDiagram::compile(&model).unwrap();
    let mut run = Run::new(diagram, RungeKutta4, 0.25).unwrap();
    run.step().unwrap();
    for target in [&["Shell"][..], &["Shell", "Bypass"], &["Shell", "Active"]] {
        let member = if target.len() == 1 {
            "effective"
        } else {
            "out"
        };
        assert_eq!(run.observation().signals[&name(target, member)], 0.0);
    }
    assert_eq!(run.state(), &[7.0, 7.0]);
}

fn placement(id: &str) -> Value {
    json!({"definition": id, "parameters": {}, "initial_state": {}})
}

fn endpoint(instance: &str, port: &str) -> Value {
    json!({"instance": instance, "port": port})
}

fn wire(source: (&str, &str), destination: (&str, &str)) -> Value {
    json!({"source":endpoint(source.0, source.1),"destination":endpoint(destination.0,destination.1)})
}

fn compiled(value: &Value) -> Result<CompiledDiagram, rt_sym::blocks::BlockError> {
    CompiledDiagram::compile(&Document::from_json(&value.to_string()).unwrap())
}

#[test]
fn a_disabled_unit_delay_can_break_or_introduce_direct_feedthrough() {
    let mut model = json!({
        "version":2,"required_features":["block_disable"],
        "definitions":{
            "sum":{"kind":"built_in","operation":"signed_sum","inputs":["x","x2"],"outputs":["y"],
                   "parameters":{"x":1,"x2":1},"initial_state":{}},
            "delay":{"kind":"built_in","operation":"unit_delay","inputs":["u"],"outputs":["y"],
                   "parameters":{"initial":5},"initial_state":{}},
            "source":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],
                   "parameters":{"value":3},"initial_state":{}}
        },
        "root":{"instances":{"sum":placement("sum"),"delay":placement("delay"), "source":placement("source")},
            "connections":[wire(("sum","y"),("delay","u")),wire(("delay","y"),("sum","x")),
                           wire(("source","y"),("sum","x2"))]}
    });
    model["root"]["instances"]["delay"]["disabled"] = json!("zero");
    let mut run = Run::new(compiled(&model).unwrap(), RungeKutta4, 0.25).unwrap();
    run.step().unwrap();
    assert_eq!(run.observation().signals[&name(&["sum"], "y")], 3.0);

    model["root"]["instances"]["delay"]["disabled"] = json!("bypass");
    let err = compiled(&model).unwrap_err();
    assert!(
        matches!(err.diagnostic(), Some(DiagramDiagnostic::InstantaneousCycle { targets })
        if targets.len() == 2)
    );
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    let err = compiled(&model).unwrap_err();
    assert_eq!(
        err.diagnostic(),
        Some(&DiagramDiagnostic::MissingInput {
            target: DiagnosticPort {
                path: path(&["delay"]),
                side: PortSide::Inputs,
                port: "u".into(),
                lane: None
            },
        })
    );
}

#[test]
fn vector_bypass_keeps_lane_order_and_reports_actual_ports_in_cycles() {
    let mut model = json!({
        "version":2,"required_features":["block_disable"],
        "definitions":{
            "source":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],"parameters":{"value":2},"initial_state":{}},
            "mux":{"kind":"built_in","operation":"mux","inputs":["u1","u2"],"outputs":["y"],"parameters":{},"initial_state":{}},
            "demux":{"kind":"built_in","operation":"demux","inputs":["u"],"outputs":["y1","y2"],"parameters":{},"initial_state":{}},
            "reverse":{"kind":"subsystem","inputs":["data / in"],"outputs":["data[7]"],"parameters":{},"initial_state":{},
                "graph":{"instances":{"mux":placement("mux"),"demux":placement("demux")},"connections":[
                    wire(("demux","y2"),("mux","u1")),wire(("demux","y1"),("mux","u2"))]},
                "bindings":{"inputs":{"data / in":[endpoint("demux","u")]},"outputs":{"data[7]":endpoint("mux","y")}}}
        },
        "root":{"instances":{"src 1":placement("source"),"src 2":placement("source"),"mux":placement("mux"),
            "reverse":placement("reverse"),"demux":placement("demux")},
            "connections":[wire(("src 1","y"),("mux","u1")),wire(("src 2","y"),("mux","u2")),
                wire(("mux","y"),("reverse","data / in")),wire(("reverse","data[7]"),("demux","u"))]}
    });
    model["root"]["instances"]["reverse"]["disabled"] = json!("bypass");
    model["root"]["instances"]["src 2"]["parameters"]["value"] = json!(-3);
    let run = Run::new(compiled(&model).unwrap(), ForwardEuler, 0.25).unwrap();
    assert_eq!(run.observation().signals[&name(&["demux"], "y1")], 2.0);
    assert_eq!(run.observation().signals[&name(&["demux"], "y2")], -3.0);
    assert_eq!(
        run.observation().signals[&name(&["reverse", "demux"], "y1")],
        0.0
    );
    model["root"]["connections"][2]["source"] = endpoint("reverse", "data[7]");
    let err = compiled(&model).unwrap_err();
    assert!(
        matches!(err.diagnostic(), Some(DiagramDiagnostic::InstantaneousCycle { targets })
        if targets == &[DiagnosticPort { path: path(&["reverse"]), side: PortSide::Outputs,
            port: "data[7]".into(), lane: std::num::NonZeroUsize::new(1) }])
    );
}
