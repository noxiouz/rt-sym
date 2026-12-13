use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{DefinitionKind, Document, Instance};
use serde_json::{json, Value};

const H: f64 = f64::from_bits(0x7fe0000000000000);
const RAMP_VALUES: [f64; 7] = [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 2.0];

fn ramp() -> Value {
    let mut model: Value =
        serde_json::from_str(include_str!("fixtures/saturation_ramp.json")).unwrap();
    model["definitions"]["limit"]["operation"] = json!("dead_zone");
    model["definitions"]["limit"]["parameters"] = json!({"lower": -2, "upper": 1});
    model
}

fn parse(model: &Value) -> Document {
    Document::from_json(&model.to_string()).unwrap()
}

fn instance(document: &Document) -> Instance {
    let DefinitionKind::Subsystem { graph, .. } = &document.definitions["actuator"].kind else {
        unreachable!("the fixture uses a subsystem")
    };
    graph.instances["limit"].clone()
}

fn output(block: &BuiltIn, input: f64) -> Result<f64, rt_sym::blocks::BlockError> {
    block.output(
        "y",
        &Evaluation {
            time: 0.0,
            inputs: &Values::from([("u".into(), input)]),
            state: &Values::new(),
        },
    )
}

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|segment| (*segment).into()).collect(),
        member: member.into(),
    }
}

#[test]
fn named_dead_zone_shifts_both_outer_segments_and_returns_positive_zero_inside() {
    let document = parse(&ramp());
    let mut instance = instance(&document);
    let block = BuiltIn::resolve(&document, &instance).unwrap();
    assert!(block.output_inputs("y").unwrap().contains("u"));
    assert!(block.initial_state().is_empty());
    for (input, expected) in (-3..=3).zip(RAMP_VALUES) {
        assert_eq!(
            output(&block, f64::from(input)).unwrap().to_bits(),
            expected.to_bits()
        );
    }
    assert_eq!(output(&block, -0.0).unwrap().to_bits(), 0.0_f64.to_bits());
    for input in [f64::NAN, f64::NEG_INFINITY, f64::INFINITY] {
        assert!(output(&block, input)
            .unwrap_err()
            .to_string()
            .contains("non-finite input"));
    }
    instance.parameters = Values::from([("lower".into(), 2.0), ("upper".into(), 4.0)]);
    let positive_band = BuiltIn::resolve(&document, &instance).unwrap();
    for (input, expected) in [(1.0, -1.0), (3.0, 0.0), (5.0, 1.0)] {
        assert_eq!(output(&positive_band, input).unwrap(), expected);
    }
    instance.parameters.insert("upper".into(), 2.0);
    let equal = BuiltIn::resolve(&document, &instance).unwrap();
    for (input, expected) in [(0.0, -2.0), (2.0, 0.0), (5.0, 3.0)] {
        assert_eq!(output(&equal, input).unwrap(), expected);
    }
    instance.parameters = Values::from([("lower".into(), -H), ("upper".into(), -H)]);
    let extreme = BuiltIn::resolve(&document, &instance).unwrap();
    assert!(output(&extreme, H)
        .unwrap_err()
        .to_string()
        .contains("non-finite block output"));
}

#[test]
fn dead_zone_rejects_malformed_declarations_and_invalid_default_or_effective_limits() {
    let fixture = parse(&ramp());
    let mut instance = instance(&fixture);
    for (key, malformed) in [
        ("inputs", json!(["extra", "u"])),
        ("outputs", json!([])),
        ("parameters", json!({"lower": -2})),
        ("parameters", json!({"lower": -2, "upper": 1, "extra": 12})),
        ("initial_state", json!({"x": 0})),
    ] {
        let mut model = ramp();
        model["definitions"]
            .as_object_mut()
            .unwrap()
            .remove("actuator");
        model["root"] = json!({"instances": {}, "connections": []});
        model["definitions"]["limit"][key] = malformed;
        let error = BuiltIn::resolve(&parse(&model), &instance)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("dead_zone") && error.contains("requires"),
            "{error}"
        );
    }
    instance.parameters = Values::from([("lower".into(), 2.0), ("upper".into(), 1.0)]);
    let error = BuiltIn::resolve(&fixture, &instance)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("effective") && error.contains("dead_zone requires lower <= upper"),
        "{error}"
    );
    let mut defaults = ramp();
    defaults["definitions"]["limit"]["parameters"] = json!({"lower": 4, "upper": 1});
    instance.parameters.insert("upper".into(), 3.0);
    let error = BuiltIn::resolve(&parse(&defaults), &instance)
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("default") && error.contains("dead_zone requires lower <= upper"),
        "{error}"
    );
    instance.parameters.insert("upper".into(), f64::INFINITY);
    assert!(BuiltIn::resolve(&fixture, &instance)
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
    let mut nonfinite = fixture;
    nonfinite
        .definitions
        .get_mut("limit")
        .unwrap()
        .parameters
        .insert("lower".into(), f64::NAN);
    assert!(BuiltIn::resolve(&nonfinite, &instance)
        .unwrap_err()
        .to_string()
        .contains("non-finite"));
}

#[test]
fn dead_zone_requires_current_input_and_only_stateful_feedback_is_valid() {
    let mut model = ramp();
    model["definitions"]["limit"]["parameters"] = json!({"lower": 0, "upper": 0});
    model["root"]["connections"].as_array_mut().unwrap().pop();
    let error = CompiledDiagram::compile(&parse(&model))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains(r#"unconnected required input ["actuator", "limit"]."u""#),
        "{error}"
    );
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source": {"instance": "actuator", "port": "limited"},
            "destination": {"instance": "actuator", "port": "command"}
        }));
    let error = CompiledDiagram::compile(&parse(&model))
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("cycle") && error.contains(r#"["actuator", "limit"]."y""#),
        "{error}"
    );
    let mut model = ramp();
    model["root"]["connections"][0]["source"] = json!({"instance": "actuator", "port": "limited"});
    let mut run = Run::new(
        CompiledDiagram::compile(&parse(&model)).unwrap(),
        ForwardEuler,
        1.0,
    )
    .unwrap();
    run.step().unwrap();
    assert_eq!(run.state(), [-4.0]);
}

fn check_ramp(stepper: impl Stepper) {
    let mut run = Run::new(
        CompiledDiagram::compile(&parse(&ramp())).unwrap(),
        stepper,
        1.0,
    )
    .unwrap();
    let limit = name(&["actuator", "limit"], "y");
    let alias = name(&["actuator"], "limited");
    for (index, expected) in RAMP_VALUES.into_iter().enumerate() {
        let sample = &run.trace()[index];
        assert_eq!(sample.time, index as f64);
        assert_eq!(
            sample.snapshot.signals[&limit].to_bits(),
            expected.to_bits()
        );
        assert_eq!(
            sample.snapshot.signals[&alias].to_bits(),
            expected.to_bits()
        );
        assert_eq!(run.state(), [index as f64 - 3.0]);
        if index < 6 {
            run.step().unwrap();
        }
    }
}

fn check_trial_integration(stepper: impl Stepper, expected: f64) {
    let mut model = ramp();
    model["root"]["instances"]["area"] =
        json!({"definition": "integrator", "parameters": {}, "initial_state": {"x": 0}});
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source": {"instance": "actuator", "port": "limited"},
            "destination": {"instance": "area", "port": "u"}
        }));
    let mut run = Run::new(
        CompiledDiagram::compile(&parse(&model)).unwrap(),
        stepper,
        6.0,
    )
    .unwrap();
    let area = run.state_slot(&name(&["area"], "x")).unwrap();
    let ramp = run.state_slot(&name(&["ramp"], "x")).unwrap();
    run.step().unwrap();
    assert_eq!(run.state()[area], expected);
    assert_eq!(run.state()[ramp], 3.0);
    assert_eq!(
        run.observation().signals[&name(&["actuator", "limit"], "y")],
        2.0
    );
}

#[test]
fn compiled_dead_zone_matches_the_ramp_and_uses_solver_trial_inputs() {
    check_ramp(ForwardEuler);
    check_ramp(RungeKutta4);
    check_trial_integration(ForwardEuler, -6.0);
    check_trial_integration(RungeKutta4, 1.0);
}

#[test]
fn dead_zone_overflow_at_startup_or_step_does_not_accept_a_candidate() {
    let json = include_str!("fixtures/dead_zone_overflow.json");
    let mut overflow: Value = serde_json::from_str(json).unwrap();
    overflow["definitions"]["switch"]["parameters"]["time"] = json!(0.0);
    let diagram = CompiledDiagram::compile(&parse(&overflow)).unwrap();
    let error = Run::new(diagram, ForwardEuler, 0.5)
        .err()
        .expect("startup should reject the overflowing output")
        .to_string();
    assert!(
        error.contains(r#"output ["actuator", "limit"]."y": non-finite"#),
        "{error}"
    );

    let document = Document::from_json(json).unwrap();
    let limit = name(&["actuator", "limit"], "y");
    for stepper in [&ForwardEuler as &dyn Stepper, &RungeKutta4] {
        let mut diagram = CompiledDiagram::compile(&document).unwrap();
        let initial = diagram.initial_state().to_vec();
        let accepted = diagram.restart(0.0, &initial).unwrap();
        assert_eq!(accepted.signals[&limit], H);
        let error = advance(&mut diagram, stepper, 0.0, &initial, 0.5)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains(r#"output ["actuator", "limit"]."y": non-finite"#),
            "{error}"
        );
        assert_eq!(
            diagram.evaluate(0.0, &initial).unwrap().signals,
            accepted.signals
        );
        let retry = advance(&mut diagram, stepper, 0.0, &initial, 0.25).unwrap();
        assert_eq!(
            (retry.time, retry.state, retry.snapshot.signals[&limit]),
            (0.25, vec![0.25], H)
        );
    }
}
