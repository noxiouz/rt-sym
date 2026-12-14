use rt_sym::diagram::{
    CompiledDiagram, ParameterOwner, ProjectVariableBlockerReason, QualifiedName,
};
use rt_sym::run::Run;
use rt_sym::solver::{ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document};
use serde_json::{json, Value};

const SHARED: &str = include_str!("fixtures/subsystem_parameters.json");
const GLOBAL: &str = "gain/β[1]";
const EXPOSED: &str = "P / exposed Ω[2]";
const SECOND: &str = "arm / scale / β[1]";

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn run<S: Stepper>(source: &str, solver: S) -> Run<S> {
    let doc = Document::from_json(source).unwrap();
    Run::new(CompiledDiagram::compile(&doc).unwrap(), solver, 0.25).unwrap()
}

fn shared<S: Stepper>(solver: S) {
    let mut run = run(SHARED, solver);
    let owner = name(&["arm"], EXPOSED);
    let first = name(&["arm"], "West");
    let second = name(&[SECOND], "West");
    let leaf = name(&["arm", "inner . #1", "pair", "scale / β[1]"], "gain");
    let middle = name(&["arm", "inner . #1"], "constructor");
    let other = name(&[SECOND, "inner . #1", "pair", "__proto__"], "gain");
    let sample = &run.trace()[0].snapshot.signals;
    assert_eq!((sample[&first], sample[&second]), (15.0, -22.0));
    let readings = run.parameter_readings();
    let reading = |parameter| {
        readings
            .iter()
            .find(|reading| &reading.parameter == parameter)
            .unwrap()
    };
    assert_eq!(
        reading(&middle).owner,
        ParameterOwner::SubsystemParameter(owner.clone())
    );
    assert_eq!(reading(&leaf).value, 5.0);
    assert!(!reading(&leaf).exposed);
    assert!(reading(&middle).exposed);
    assert_eq!(
        reading(&other).owner,
        ParameterOwner::ProjectVariable {
            name: GLOBAL.into()
        }
    );

    run.pause();
    assert!(run
        .edit_parameter(&leaf, 6.0)
        .unwrap_err()
        .to_string()
        .contains("bound to subsystem parameter"));
    assert!(run
        .edit_parameter(&name(&[SECOND], EXPOSED), 7.0)
        .unwrap_err()
        .to_string()
        .contains("bound to project variable"));
    run.set_frozen(&leaf.instance, true).unwrap();
    let blocker = run
        .parameter_readings()
        .into_iter()
        .find(|reading| reading.parameter == owner)
        .unwrap()
        .blocker
        .unwrap();
    assert_eq!(blocker.instance, leaf.instance);
    assert_eq!(
        blocker.reason,
        ProjectVariableBlockerReason::Frozen {
            frozen_by: leaf.instance.clone()
        }
    );
    assert!(run.edit_parameter(&owner, 6.0).is_err());
    assert_eq!(run.observation().signals[&first], 15.0);
    run.set_frozen(&leaf.instance, false).unwrap();
    run.edit_parameter(&owner, 6.0).unwrap();
    assert_eq!(run.observation().signals[&first], 18.0);
    assert_eq!(run.observation().signals[&second], -22.0);
    assert_eq!(run.trace()[0].snapshot.signals[&first], 15.0);
    run.edit_project_variable(GLOBAL, 3.0).unwrap();
    assert_eq!(run.observation().signals[&second], -6.0);
    run.resume();
    run.step().unwrap();
    assert_eq!(run.trace()[1].snapshot.signals[&first], 18.0);
    run.restart().unwrap();
    assert_eq!(run.trace()[0].snapshot.signals[&first], 18.0);
    assert_eq!(run.trace()[0].snapshot.signals[&second], -6.0);
}

#[test]
fn forwarding_reuses_one_owner_per_placement_or_project_variable() {
    shared(ForwardEuler);
    shared(RungeKutta4);
}

#[test]
fn exposed_transaction_stages_both_limits_and_rejects_invalid_candidates() {
    let source = include_str!("fixtures/subsystem_parameter_rollback.json");
    let owner = name(&["shell"], "both bounds");
    let gain = name(&["shell"], "gain");
    let mut rejected = run(source, RungeKutta4);
    rejected.pause();
    assert!(rejected
        .edit_parameter(&owner, 2.0)
        .unwrap_err()
        .to_string()
        .contains("guard"));
    assert_eq!(rejected.observation().signals[&gain], 3.0);
    let mut accepted: Value = serde_json::from_str(source).unwrap();
    accepted["definitions"]["Layer"]["bindings"]["parameters"]["both bounds"]
        .as_array_mut()
        .unwrap()
        .retain(|target| target["instance"] != "guard");
    let mut accepted = run(&accepted.to_string(), RungeKutta4);
    accepted.pause();
    accepted.edit_parameter(&owner, 2.0).unwrap();
    assert_eq!(
        accepted.observation().signals[&name(&["shell"], "clip")],
        2.0
    );
    let previous = accepted.observation().signals.clone();
    assert!(accepted
        .edit_parameter(&owner, 0.0)
        .unwrap_err()
        .to_string()
        .contains("division by zero"));
    assert_eq!(accepted.observation().signals, previous);
    assert_eq!(accepted.trace()[0].snapshot.signals[&gain], 3.0);
    assert_eq!(
        accepted
            .parameter_readings()
            .into_iter()
            .find(|reading| reading.parameter == owner)
            .unwrap()
            .value,
        2.0
    );
    accepted.resume();
    accepted.step().unwrap();
    assert_eq!(accepted.observation().signals[&name(&["shell"], "u")], 3.0);
    assert_eq!(
        accepted.observation().signals[&name(&["shell"], "diff")],
        12.0
    );
}

#[test]
fn both_owner_kinds_see_holds_while_dormant_fixed_slots_only_constrain_after_enabling() {
    let source = include_str!("fixtures/subsystem_parameter_dormant.json");
    let owner = name(&["arm"], EXPOSED);
    let held = name(&["arm", "disabled / branch"], "constructor");
    let other_hold = name(&[SECOND, "disabled / branch"], "constructor");
    let mut model = Document::from_json(source).unwrap();
    let mut run = Run::new(
        CompiledDiagram::compile(&model).unwrap(),
        ForwardEuler,
        0.25,
    )
    .unwrap();
    run.pause();
    assert!(run.project_variable_blockers().is_empty());
    for target in [&held, &other_hold] {
        run.set_frozen(&target.instance, true).unwrap();
    }
    let readings = run.parameter_readings();
    assert!(readings.iter().any(|reading| !reading.active
        && reading.parameter.member == "initial"
        && reading.blocker.is_some()));
    assert!(readings.iter().any(|reading| reading.parameter == owner
        && reading.blocker.as_ref().unwrap().instance == held.instance));
    assert_eq!(
        run.project_variable_blockers()[GLOBAL].instance,
        other_hold.instance
    );
    let previous = run.observation().signals.clone();
    assert!(run.edit_parameter(&owner, 5.0).is_err());
    assert!(run.edit_project_variable(GLOBAL, 6.0).is_err());
    assert_eq!(run.observation().signals, previous);
    for target in [&held, &other_hold] {
        run.set_frozen(&target.instance, false).unwrap();
    }
    run.edit_parameter(&owner, 5.0).unwrap();
    run.edit_project_variable(GLOBAL, 6.0).unwrap();

    let DefinitionKind::Subsystem { graph, .. } =
        &mut model.definitions.get_mut("Dormant").unwrap().kind
    else {
        unreachable!("fixture subsystem")
    };
    graph.instances.get_mut("idle fixed").unwrap().disabled = None;
    let mut fixed = Run::new(
        CompiledDiagram::compile(&model).unwrap(),
        ForwardEuler,
        0.25,
    )
    .unwrap();
    fixed.pause();
    assert_eq!(
        fixed.project_variable_blockers()[GLOBAL].reason,
        ProjectVariableBlockerReason::CompileFixed
    );
    assert!(fixed
        .edit_parameter(&owner, 5.0)
        .unwrap_err()
        .to_string()
        .contains("compile-fixed"));
}

#[test]
fn malformed_and_hidden_bindings_are_rejected_by_the_header_or_structural_checks() {
    let source: Value = serde_json::from_str(SHARED).unwrap();
    let reject = |value: &Value| {
        Document::from_json(&value.to_string())
            .unwrap_err()
            .to_string()
    };
    let mut invalid = source.clone();
    invalid["required_features"] = json!(["subsystem_parameters", "project_variables"]);
    assert!(reject(&invalid).contains("required_features"));
    let mut invalid = source.clone();
    let bindings = &mut invalid["definitions"]["Pair"]["bindings"];
    *bindings = json!([
        bindings["inputs"],
        bindings["outputs"],
        bindings["parameters"]
    ]);
    invalid["root"] = json!({"instances":{},"connections":[]});
    assert!(reject(&invalid).contains("require named fields"));
    let mut invalid = source.clone();
    invalid["definitions"]["Pair"]["bindings"]["parameters"][GLOBAL][0] =
        json!(["scale / β[1]", "gain"]);
    assert!(reject(&invalid).contains("named instance and member"));
    let mut invalid = source.clone();
    invalid["definitions"]["Pair"]["graph"]["instances"]["scale / β[1]"]["parameters"]["gain"] =
        json!(3);
    assert!(reject(&invalid).contains("literal override"));
    let mut invalid = source.clone();
    let pair = &mut invalid["definitions"]["Pair"]["bindings"]["parameters"][GLOBAL];
    pair.as_array_mut()
        .unwrap()
        .push(json!({"instance":"__proto__","member":"gain"}));
    assert!(reject(&invalid).contains("already has a parent binding"));
}
