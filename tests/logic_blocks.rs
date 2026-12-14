use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::Document;
use serde_json::{json, Value};

fn document(model: &Value) -> Document {
    Document::from_json(&model.to_string()).unwrap()
}

fn block(operation: &str, inputs: &[&str], parameters: Value) -> BuiltIn {
    let document = document(&json!({
        "version":1,
        "definitions":{"logic":{"kind":"built_in","operation":operation,"inputs":inputs,
            "outputs":["y"],"parameters":parameters,"initial_state":{}}},
        "root":{"instances":{"unit":{"definition":"logic","parameters":{},"initial_state":{}}},
            "connections":[]}
    }));
    BuiltIn::resolve(&document, &document.root.instances["unit"]).unwrap()
}

fn evaluate(block: &BuiltIn, inputs: &[(&str, f64)]) -> Result<f64, String> {
    let inputs = inputs
        .iter()
        .map(|&(name, val)| (name.into(), val))
        .collect();
    block
        .output(
            "y",
            &Evaluation {
                time: 0.,
                inputs: &inputs,
                state: &Values::new(),
            },
        )
        .map_err(|error| error.to_string())
}

#[test]
fn exhaust_truth_tables_and_reject_invalid_boolean_operands() {
    let and = block("logic_and", &["a", "b"], json!({}));
    let or = block("logic_or", &["a", "b"], json!({}));
    let not = block("logic_not", &["u"], json!({}));
    for (a, b, all, any) in [
        (-0., -0., 0., 0.),
        (0., 1., 0., 1.),
        (1., 0., 0., 1.),
        (1., 1., 1., 1.),
    ] {
        assert_eq!(evaluate(&and, &[("a", a), ("b", b)]).unwrap(), all);
        assert_eq!(evaluate(&or, &[("a", a), ("b", b)]).unwrap(), any);
    }
    for (input, expected) in [(0., 1.), (-0., 1.), (1., 0.)] {
        assert_eq!(evaluate(&not, &[("u", input)]).unwrap(), expected);
    }
    for (gate, decisive) in [(&and, 0.), (&or, 1.)] {
        let failure = evaluate(gate, &[("a", decisive), ("b", 0.5_f64)]).unwrap_err();
        assert!(
            failure.contains("Boolean input \"b\" requires 0 or 1"),
            "{failure}"
        );
        assert_eq!(
            gate.output_inputs("y").unwrap().iter().collect::<Vec<_>>(),
            &["a", "b"]
        );
    }
    let not_error = evaluate(&not, &[("u", 0.5)]).unwrap_err();
    assert!(not_error.contains("Boolean input \"u\""));
    let selector = block("switch", &["control", "off", "on"], json!({}));
    for (control, expected) in [(-0., -0.), (1., f64::MAX)] {
        assert_eq!(
            evaluate(
                &selector,
                &[("control", control), ("off", -0.), ("on", f64::MAX)]
            )
            .unwrap()
            .to_bits(),
            expected.to_bits()
        );
    }
    let failure = evaluate(&selector, &[("control", 0.5), ("off", 0.), ("on", 1.)]).unwrap_err();
    assert!(failure.contains("Boolean input \"control\""));
    assert!(evaluate(
        &selector,
        &[("control", 0.), ("off", 2.), ("on", f64::INFINITY)]
    )
    .unwrap_err()
    .contains("non-finite input \"on\""));
}

#[test]
fn comparison_relations_use_exact_values_including_adjacent_values_and_zeros() {
    let relations = [
        [1., 0., 0.],
        [1., 1., 0.],
        [0., 1., 0.],
        [1., 0., 1.],
        [0., 1., 1.],
        [0., 0., 1.],
    ];
    let next = f64::from_bits(1.0_f64.to_bits() + 1);
    for (code, expected) in relations.into_iter().enumerate() {
        let compare = block("comparison", &["a", "b"], json!({"relation":code}));
        for (a, b, index) in [(1., next, 0), (-0., 0., 1), (0., -0., 1), (next, 1., 2)] {
            assert_eq!(
                evaluate(&compare, &[("a", a), ("b", b)]).unwrap(),
                expected[index]
            );
        }
    }
}

fn scenario() -> Value {
    serde_json::from_str(include_str!("fixtures/logic_switch.json")).unwrap()
}

fn compiled(model: &Value) -> Result<CompiledDiagram, rt_sym::blocks::BlockError> {
    CompiledDiagram::compile(&document(model))
}

fn output(instance: &str) -> QualifiedName {
    QualifiedName {
        instance: vec![instance.into()],
        member: "y".into(),
    }
}

#[test]
fn comparison_validates_default_and_effective_settings_even_when_dormant() {
    for (field, invalid) in [
        ("default", json!(6)),
        ("default", json!(1.5)),
        ("effective", json!(-1)),
        ("effective", json!(2.5)),
    ] {
        let mut model = scenario();
        model["version"] = json!(2);
        model["required_features"] = json!(["block_disable"]);
        model["root"]["instances"]["Compare"]["disabled"] = json!("zero");
        if field == "default" {
            model["definitions"]["comparison"]["parameters"]["relation"] = invalid;
            model["root"]["instances"]["Compare"]["parameters"]["relation"] = json!(4);
        } else {
            model["root"]["instances"]["Compare"]["parameters"]["relation"] = invalid;
        }
        let error = compiled(&model).unwrap_err().to_string();
        assert!(
            error.contains("instance [\"Compare\"]")
                && error.contains(&format!("{field} relation")),
            "{error}"
        );
    }
}

#[test]
fn switch_requires_both_arms_and_rejects_cycles_or_width_one_vectors() {
    for arm in ["off", "on"] {
        let mut model = scenario();
        let connections = model["root"]["connections"].as_array_mut().unwrap();
        let edge = connections
            .iter()
            .position(|wire| wire["destination"]["port"] == arm)
            .unwrap();
        let mut removed = connections.remove(edge);
        assert!(compiled(&model).unwrap_err().to_string().contains(&format!(
            "unconnected required input [\"Choose\"].\"{arm}\""
        )));
        removed["source"]["instance"] = json!("Choose");
        model["root"]["connections"]
            .as_array_mut()
            .unwrap()
            .push(removed);
        assert!(compiled(&model)
            .unwrap_err()
            .to_string()
            .contains("instantaneous output cycle"));
    }
    let mut model = scenario();
    model["definitions"]["Mux"] = json!({
        "kind":"built_in", "operation":"mux", "inputs":["u1"],"outputs":["y"],"parameters":{},"initial_state":{}
    });
    model["root"]["instances"]["Bus / α"] =
        json!({"definition":"Mux","parameters":{},"initial_state":{}});
    model["root"]["connections"][3]["source"]["instance"] = json!("Bus / α");
    model["root"]["connections"].as_array_mut().unwrap().push(json!({
        "source":{"instance":"Below","port":"y"},"destination":{"instance":"Bus / α","port":"u1"}
    }));
    let error = compiled(&model).unwrap_err().to_string();
    assert!(
        error.contains("[\"Bus / α\"].\"y\" (vector width 1)")
            && error.contains("[\"Choose\"].\"off\" (scalar)"),
        "{error}"
    );
}

#[test]
fn disabled_not_zero_omits_boolean_evaluation_and_bypass_forwards_the_scalar() {
    let mut model = scenario();
    model["version"] = json!(2);
    model["required_features"] = json!(["block_disable"]);
    model["definitions"]["logic_not"] = json!({
        "kind":"built_in", "operation":"logic_not", "inputs":["u"],"outputs":["y"],"parameters":{},"initial_state":{}
    });
    model["root"]["instances"]["Negate"] =
        json!({"definition":"logic_not","parameters":{},"initial_state":{},"disabled":"zero"});
    let graph = |model: &Value| compiled(model).unwrap().evaluate(0., &[]).unwrap();
    assert_eq!(graph(&model).signals[&output("Negate")], 0.);
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source":{"instance":"Above","port":"y"},"destination":{"instance":"Negate","port":"u"}
        }));
    assert_eq!(graph(&model).signals[&output("Negate")], 0.);
    model["root"]["instances"]["Negate"]["disabled"] = json!("bypass");
    assert_eq!(graph(&model).signals[&output("Negate")], 7.);
    model["root"]["instances"]["Choose"]["disabled"] = json!("bypass");
    assert!(compiled(&model).unwrap_err().to_string().contains("bypass"));
}

#[test]
fn invalid_switch_control_rolls_back_and_same_compiled_instance_can_retry() {
    let model: Value =
        serde_json::from_str(include_str!("fixtures/logic_switch_rollback.json")).unwrap();
    for solver in [&ForwardEuler as &dyn Stepper, &RungeKutta4] {
        let mut diagram = compiled(&model).unwrap();
        let initial = diagram.initial_state().to_vec();
        let before = diagram.restart(0., &initial).unwrap();
        let failure = advance(&mut diagram, solver, 0., &initial, 0.25)
            .unwrap_err()
            .to_string();
        assert!(
            failure.contains("output [\"Choose\"].\"y\": Boolean input \"control\"")
                && failure.ends_with("0.5"),
            "{failure}"
        );
        assert_eq!(
            diagram.evaluate(0., &initial).unwrap().signals,
            before.signals
        );
        let accepted = advance(&mut diagram, solver, 0., &initial, 0.125).unwrap();
        assert_eq!(accepted.time, 0.125);
        assert_eq!(accepted.snapshot.signals[&output("Choose")], -3.);
        assert!((accepted.state[0] + 0.375).abs() < 1e-12);
    }
}
