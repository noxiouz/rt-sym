use rt_sym::diagram::{CompiledDiagram, ProjectVariableBlockerReason, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DisabledMode, Document};
use serde_json::{json, Value};

const VARIABLE: &str = "gain/β[1]";
const SHARED: &str = include_str!("fixtures/project_variables.json");

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|name| (*name).into()).collect(),
        member: member.into(),
    }
}

fn shared<S: Stepper>(solver: S) {
    let document = Document::from_json(SHARED).unwrap();
    let mut run = Run::new(CompiledDiagram::compile(&document).unwrap(), solver, 0.25).unwrap();
    run.pause();
    let a = name(&["arm"], "out");
    let b = name(&["arm / scale / β[1]"], "out");
    let literal = name(&["lit"], "y");
    let proto = name(&["proto"], "y");
    assert_eq!(
        (run.observation().signals[&a], run.observation().signals[&b]),
        (6.0, -4.0)
    );
    let second = name(&["arm / scale / β[1]", "scale / β[1]"], "gain");
    assert!(run
        .edit_parameter(&second, 4.0)
        .unwrap_err()
        .to_string()
        .contains(VARIABLE));
    for target in [&second.instance[..], &second.instance[..1]] {
        run.set_frozen(target, true).unwrap();
        let blocker = &run.project_variable_blockers()[VARIABLE];
        assert_eq!(blocker.instance, second.instance);
        assert_eq!(
            blocker.reason,
            ProjectVariableBlockerReason::Frozen {
                frozen_by: target.to_vec()
            }
        );
        let held = run.edit_project_variable(VARIABLE, 5.0).unwrap_err();
        assert!(held.to_string().contains("frozen placement"));
        assert_eq!(run.observation().signals[&a], 6.0);
        assert_eq!(run.project_variables()[VARIABLE], 2.0);
        run.set_frozen(target, false).unwrap();
    }
    run.edit_project_variable(VARIABLE, 5.0).unwrap();
    let signals = &run.observation().signals;
    assert_eq!(
        (signals[&a], signals[&b], signals[&literal], signals[&proto]),
        (15.0, -10.0, 21.0, 33.0)
    );
    assert_eq!(run.trace()[0].snapshot.signals[&a], 6.0);
    assert_eq!(run.trace().len(), 1);
    run.resume();
    run.step().unwrap();
    assert_eq!(run.trace()[1].snapshot.signals[&b], -10.0);
    run.restart().unwrap();
    assert_eq!(run.project_variables()[VARIABLE], 5.0);
    assert_eq!(run.trace()[0].snapshot.signals[&a], 15.0);
    assert_eq!(document.project_variables[VARIABLE], 2.0);
}

#[test]
fn expanded_occurrences_share_atomic_edits_and_report_qualified_frozen_blockers() {
    shared(ForwardEuler);
    shared(RungeKutta4);
}

#[test]
fn dormant_recipient_inside_a_frozen_parent_blocks_the_shared_edit() {
    let mut model: Value = serde_json::from_str(SHARED).unwrap();
    let parent = "arm / scale / β[1]";
    let mut dormant = model["root"]["instances"][parent].clone();
    dormant["disabled"] = json!("zero");
    model["required_features"] = json!(["block_disable", "project_variables"]);
    model["root"]["instances"][parent] = placed("Hold", json!({}));
    model["definitions"]["Hold"] = json!({
        "kind":"subsystem", "inputs":["in"], "outputs":["out"],
        "parameters":{}, "initial_state":{},
        "graph":{"instances":{"Dormant axis":dormant, "pulse":placed("Three",json!({}))},"connections":[]},
        "bindings":{"inputs":{"in":[{"instance":"Dormant axis","port":"in"}]},
            "outputs":{"out":{"instance":"Dormant axis","port":"out"}}}
    });
    let document = Document::from_json(&model.to_string()).unwrap();
    let diagram = CompiledDiagram::compile(&document).unwrap();
    let mut run = Run::new(diagram, RungeKutta4, 0.25).unwrap();
    let active = name(&["arm"], "out");
    let held = name(&[parent, "Dormant axis", "scale / β[1]"], "gain");
    let dormant_output = name(&[parent], "out");
    let target = vec![parent.to_owned()];
    run.pause();
    assert!(run.project_variable_blockers().is_empty());
    run.set_frozen(&target, true).unwrap();
    let blockers = run.project_variable_blockers();
    let blocker = &blockers[VARIABLE];
    assert_eq!(blocker.instance, held.instance);
    assert_eq!(blocker.member, held.member);
    assert_eq!(
        blocker.reason,
        ProjectVariableBlockerReason::Frozen {
            frozen_by: target.clone()
        }
    );

    let before = run.observation().signals.clone();
    let error = run
        .edit_project_variable(VARIABLE, 5.0)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("Dormant axis") && error.contains("frozen placement"),
        "{error}"
    );
    assert_eq!(run.project_variables()[VARIABLE], 2.0);
    assert_eq!(run.observation().signals, before);
    assert_eq!(run.trace().len(), 1);
    run.resume();
    assert_eq!(run.step().unwrap().snapshot.signals[&active], 6.0);
    run.pause();
    run.set_frozen(&target, false).unwrap();
    assert!(run.project_variable_blockers().is_empty());
    run.edit_project_variable(VARIABLE, 5.0).unwrap();
    assert_eq!(run.observation().signals[&active], 15.0);
    assert_eq!(run.observation().signals[&dormant_output], 0.0);
    assert_eq!(run.trace()[1].snapshot.signals[&active], 6.0);
}

fn block(operation: &str, inputs: &[&str], parameters: Value) -> Value {
    json!({"kind":"built_in","operation":operation,"inputs":inputs,"outputs":["y"],"parameters":parameters,"initial_state":{}})
}

fn placed(definition: &str, refs: Value) -> Value {
    json!({"definition":definition,"parameters":{},"initial_state":{},"parameter_refs":refs})
}

fn wire(source: &str, destination: &str) -> Value {
    json!({"source":{"instance":source,"port":"y"},"destination":{"instance":destination,"port":"u"}})
}

fn transaction_model(limit_refs: Value) -> Document {
    Document::from_json(&json!({
        "version":2,"required_features":["project_variables"],"project_variables":{"shared":1},
        "definitions":{
            "source":block("constant",&[],json!({"value":3})),
            "gain":block("gain",&["u"],json!({"gain":4})),
            "limits":block("saturation",&["u"],json!({"lower":0,"upper":1})),
            "reciprocal":{"kind":"equation","source":"y = 1 / u","inputs":["u"],"outputs":["y"],"parameters":{},"initial_state":{}},
            "derivative":block("differentiator",&["u"],json!({})),
            "memory":block("unit_delay",&["u"],json!({"initial":-3}))
        },
        "root":{"instances":{
            "source":placed("source",json!({})), "gain":placed("gain",json!({"gain":"shared"})),
            "limits":placed("limits",limit_refs),"reciprocal":placed("reciprocal",json!({})),
            "derivative":placed("derivative",json!({})),"memory":placed("memory",json!({}))
        },"connections":[wire("source","gain"),wire("source","limits"),wire("gain","reciprocal"),wire("gain","derivative"),wire("gain","memory")]}
    }).to_string()).unwrap()
}

#[test]
fn coupled_limits_validate_the_candidate_and_numerical_failure_keeps_history() {
    let diagram = CompiledDiagram::compile(&transaction_model(
        json!({"lower":"shared","upper":"shared"}),
    ))
    .unwrap();
    let mut run = Run::new(diagram, RungeKutta4, 0.25).unwrap();
    let signal = |run: &Run<RungeKutta4>, block| run.observation().signals[&name(&[block], "y")];
    run.pause();
    run.edit_project_variable("shared", 2.0).unwrap();
    assert_eq!(signal(&run, "limits"), 2.0);
    assert_eq!(signal(&run, "gain"), 6.0);
    let accepted = run.observation().signals.clone();
    let error = run
        .edit_project_variable("shared", 0.0)
        .unwrap_err()
        .to_string();
    assert!(error.contains("division by zero"), "{error}");
    assert_eq!(run.project_variables()["shared"], 2.0);
    assert_eq!(run.observation().signals, accepted);
    assert_eq!(run.trace().len(), 1);
    assert_eq!(run.trace()[0].snapshot.signals[&name(&["gain"], "y")], 3.0);
    run.resume();
    run.step().unwrap();
    assert_eq!(signal(&run, "memory"), 3.0);
    assert_eq!(signal(&run, "derivative"), 12.0);
    run.step().unwrap();
    assert_eq!(signal(&run, "memory"), 6.0);

    let diagram = CompiledDiagram::compile(&transaction_model(json!({"lower":"shared"}))).unwrap();
    let mut run = Run::new(diagram, RungeKutta4, 0.25).unwrap();
    run.pause();
    let before = run.observation().signals.clone();
    let error = run
        .edit_project_variable("shared", 2.0)
        .unwrap_err()
        .to_string();
    assert!(error.contains(r#"["limits"]."lower""#), "{error}");
    assert_eq!(run.project_variables()["shared"], 1.0);
    assert_eq!(run.observation().signals, before);
}

#[test]
fn compile_fixed_slots_block_changes_only_while_the_recipient_is_active() {
    let mut document = transaction_model(json!({"lower":"shared","upper":"shared"}));
    let delay = document.root.instances.get_mut("memory").unwrap();
    delay
        .parameter_refs
        .insert("initial".into(), "shared".into());
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.25,
    )
    .unwrap();
    run.pause();
    assert_eq!(
        run.project_variable_blockers()["shared"].reason,
        ProjectVariableBlockerReason::CompileFixed
    );
    assert!(run
        .edit_project_variable("shared", 2.0)
        .unwrap_err()
        .to_string()
        .contains("compile-fixed"));

    document.root.instances.get_mut("memory").unwrap().disabled = Some(DisabledMode::Zero);
    let mut dormant = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.25,
    )
    .unwrap();
    dormant.pause();
    dormant.edit_project_variable("shared", 2.0).unwrap();
    assert_eq!(dormant.observation().signals[&name(&["memory"], "y")], 0.0);
    assert_eq!(dormant.observation().signals[&name(&["gain"], "y")], 6.0);
    document.root.instances.get_mut("memory").unwrap().disabled = None;
    let enabled = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.25,
    )
    .unwrap();
    assert_eq!(enabled.observation().signals[&name(&["memory"], "y")], 1.0);
}
