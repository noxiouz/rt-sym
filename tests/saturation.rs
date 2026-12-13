use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document, Instance};
use serde_json::{json, Value};

fn ramp() -> Document {
    Document::from_json(include_str!("fixtures/saturation_ramp.json")).unwrap()
}

fn values(entries: &[(&str, f64)]) -> Values {
    entries
        .iter()
        .map(|(name, value)| ((*name).into(), *value))
        .collect()
}

fn limit_instance(document: &Document) -> Instance {
    let DefinitionKind::Subsystem { graph, .. } = &document.definitions["actuator"].kind else {
        unreachable!("ramp uses a subsystem")
    };
    graph.instances["limit"].clone()
}

fn output(block: &BuiltIn, input: f64) -> Result<f64, rt_sym::blocks::BlockError> {
    block.output(
        "y",
        &Evaluation {
            time: 0.0,
            inputs: &values(&[("u", input)]),
            state: &Values::new(),
        },
    )
}

#[test]
fn named_saturation_keeps_exact_boundaries_and_requires_a_finite_current_input() {
    let document = ramp();
    let mut instance = limit_instance(&document);
    let block = BuiltIn::resolve(&document, &instance).unwrap();
    assert!(block.initial_state().is_empty());
    assert_eq!(
        block.output_inputs("y").unwrap().iter().collect::<Vec<_>>(),
        &["u"]
    );
    for (input, limited) in [
        (-5.0, -1.0),
        (-1.0, -1.0),
        (0.25, 0.25),
        (1.0, 1.0),
        (3.0, 1.0),
    ] {
        assert_eq!(output(&block, input).unwrap(), limited);
    }
    for input in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(output(&block, input)
            .unwrap_err()
            .to_string()
            .contains("non-finite input"));
    }
    instance.parameters = values(&[("lower", 0.0), ("upper", 0.0)]);
    let equal = BuiltIn::resolve(&document, &instance).unwrap();
    assert_eq!(output(&equal, -3.0).unwrap(), 0.0);
    assert_eq!(output(&equal, 3.0).unwrap(), 0.0);
    assert_eq!(
        output(&equal, -0.0).unwrap().to_bits(),
        (-0.0_f64).to_bits()
    );
    let empty = Values::new();
    let at = Evaluation {
        time: 0.0,
        inputs: &empty,
        state: &empty,
    };
    assert!(equal
        .output("y", &at)
        .unwrap_err()
        .to_string()
        .contains("missing input"));
    assert!(equal.derivative("x", &at).is_err());
}

#[test]
fn saturation_checks_declarations_defaults_and_the_complete_effective_pair() {
    let model: Value = serde_json::from_str(include_str!("fixtures/saturation_ramp.json")).unwrap();
    for (key, broken, expected) in [
        ("inputs", json!([]), "inputs"),
        ("inputs", json!(["u", "extra"]), "inputs"),
        ("outputs", json!([]), "outputs"),
        ("outputs", json!(["y", "extra"]), "outputs"),
        ("parameters", json!({"lower": -1}), "parameters"),
        (
            "parameters",
            json!({"lower": -1, "upper": 1, "extra": 1}),
            "parameters",
        ),
        ("initial_state", json!({"x": 0}), "continuous states"),
    ] {
        let mut changed = model.clone();
        // The checked document loader validates references separately from executable declarations.
        changed["definitions"]
            .as_object_mut()
            .unwrap()
            .remove("actuator");
        changed["root"] = json!({"instances": {}, "connections": []});
        changed["definitions"]["limit"][key] = broken;
        let document = Document::from_json(&changed.to_string()).unwrap();
        let instance = limit_instance(&ramp());
        let error = BuiltIn::resolve(&document, &instance)
            .unwrap_err()
            .to_string();
        assert!(error.contains(expected), "{error}");
    }

    let mut document = ramp();
    let mut instance = limit_instance(&document);
    for overrides in [
        values(&[("lower", 2.0)]),
        values(&[("lower", 3.0), ("upper", 2.0)]),
    ] {
        instance.parameters = overrides;
        let error = BuiltIn::resolve(&document, &instance)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("effective") && error.contains("lower <= upper"),
            "{error}"
        );
    }
    instance.parameters = values(&[("lower", 2.0), ("upper", 3.0)]);
    assert_eq!(
        output(&BuiltIn::resolve(&document, &instance).unwrap(), 0.0).unwrap(),
        2.0
    );

    for nonfinite in [f64::NAN, f64::INFINITY] {
        instance.parameters.insert("upper".into(), nonfinite);
        assert!(BuiltIn::resolve(&document, &instance)
            .unwrap_err()
            .to_string()
            .contains("non-finite"));
    }
    instance.parameters = values(&[("lower", 2.0), ("upper", 3.0)]);
    document.definitions.get_mut("limit").unwrap().parameters =
        values(&[("lower", 4.0), ("upper", 1.0)]);
    let error = BuiltIn::resolve(&document, &instance)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("default") && error.contains("lower <= upper"),
        "{error}"
    );
    assert!(CompiledDiagram::compile(&document)
        .unwrap_err()
        .to_string()
        .contains(r#"["actuator", "limit"]"#));
    document
        .definitions
        .get_mut("limit")
        .unwrap()
        .parameters
        .insert("upper".into(), f64::INFINITY);
    assert!(BuiltIn::resolve(&document, &instance)
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
}

#[test]
fn equal_limits_still_require_the_current_input_and_report_a_qualified_cycle() {
    let mut model: Value =
        serde_json::from_str(include_str!("fixtures/saturation_ramp.json")).unwrap();
    model["definitions"]["limit"]["parameters"] = json!({"lower": 1, "upper": 1});
    model["root"]["connections"].as_array_mut().unwrap().pop();
    let compile_error = |model: &Value| {
        CompiledDiagram::compile(&Document::from_json(&model.to_string()).unwrap())
            .unwrap_err()
            .to_string()
    };
    let error = compile_error(&model);
    assert!(
        error.contains("unconnected required input")
            && error.contains(r#"["actuator", "limit"]."u""#),
        "{error}"
    );
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source": {"instance": "actuator", "port": "limited"},
            "destination": {"instance": "actuator", "port": "command"}
        }));
    let error = compile_error(&model);
    assert!(
        error.contains("cycle") && error.contains(r#"["actuator", "limit"]."y""#),
        "{error}"
    );
}

fn check_ramp(stepper: impl Stepper) {
    let mut run = Run::new(CompiledDiagram::compile(&ramp()).unwrap(), stepper, 1.0).unwrap();
    let limited = QualifiedName {
        instance: vec!["actuator".into(), "limit".into()],
        member: "y".into(),
    };
    for (index, expected) in [-1.0, -1.0, -1.0, 0.0, 1.0, 1.0, 1.0]
        .into_iter()
        .enumerate()
    {
        assert_eq!(run.trace()[index].snapshot.signals[&limited], expected);
        assert_eq!(run.time(), index as f64);
        assert_eq!(run.state(), [index as f64 - 3.0]);
        if index < 6 {
            run.step().unwrap();
        }
    }
}

#[test]
fn compiled_ramp_clips_at_each_accepted_boundary_with_either_solver() {
    check_ramp(ForwardEuler);
    check_ramp(RungeKutta4);
}

fn check_feedback(stepper: impl Stepper, expected: f64) {
    let mut model: Value =
        serde_json::from_str(include_str!("fixtures/saturation_ramp.json")).unwrap();
    model["definitions"]["integrator"]["initial_state"]["x"] = json!(2.0);
    model["definitions"]["inverter"] = json!({
        "kind": "built_in", "operation": "gain", "inputs": ["u"], "outputs": ["y"],
        "parameters": {"gain": -1}, "initial_state": {}
    });
    model["root"]["instances"]
        .as_object_mut()
        .unwrap()
        .remove("source");
    model["root"]["instances"]["inverter"] = json!({
        "definition": "inverter", "parameters": {}, "initial_state": {}
    });
    model["root"]["connections"][0]["source"]["instance"] = json!("inverter");
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source": {"instance": "actuator", "port": "limited"},
            "destination": {"instance": "inverter", "port": "u"}
        }));
    let document = Document::from_json(&model.to_string()).unwrap();
    let mut run = Run::new(CompiledDiagram::compile(&document).unwrap(), stepper, 0.5).unwrap();
    for _ in 0..3 {
        run.step().unwrap();
    }
    assert_eq!(run.time(), 1.5);
    assert!((run.state()[0] - expected).abs() < 1e-12);
}

#[test]
fn stateful_feedback_uses_trial_saturation_values() {
    check_feedback(ForwardEuler, 0.5);
    check_feedback(RungeKutta4, 233.0 / 384.0);
}
