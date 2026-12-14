use rt_sym::blocks::{validate_transfer_function, BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::diagram::{CompiledDiagram, QualifiedName};
use rt_sym::run::Run;
use rt_sym::solver::{advance, ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{Document, Instance};
use serde_json::{json, Value};

const MODEL: &str = include_str!("fixtures/transfer_function.json");

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn put_coefficients(document: &mut Document, a: &[f64], b: &[f64]) {
    let definition = document.definitions.get_mut("filter").unwrap();
    definition.parameters = a
        .iter()
        .rev()
        .enumerate()
        .map(|(i, &value)| (format!("a{i}"), value))
        .chain(
            b.iter()
                .rev()
                .enumerate()
                .map(|(i, &value)| (format!("b{i}"), value)),
        )
        .collect();
    definition.initial_state = (1..a.len()).map(|i| (format!("x{}", i - 1), 0.0)).collect();
}

fn resolve(document: &Document) -> Result<BuiltIn, rt_sym::blocks::BlockError> {
    BuiltIn::resolve(
        document,
        &Instance {
            definition: "filter".into(),
            parameters: Values::new(),
            initial_state: Values::new(),
            disabled: None,
            parameter_refs: Default::default(),
        },
    )
}

fn close(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-12, "{actual} != {expected}");
}

#[test]
fn companion_response_matches_reference_with_both_solvers() {
    let document = Document::from_json(MODEL).unwrap();
    let filter = ["channel", "filter"];
    for (solver, (x0, x1, output)) in [
        (&ForwardEuler as &dyn Stepper, (0.0, 0.5, 2.5)),
        (
            &RungeKutta4 as &dyn Stepper,
            (31.0 / 384.0, 89.0 / 384.0, 475.0 / 192.0),
        ),
    ] {
        let mut diagram = CompiledDiagram::compile(&document).unwrap();
        assert_eq!(
            diagram.restart(0.0, &[0.0, 0.0]).unwrap().signals[&name(&filter, "y")],
            2.0
        );
        let first = advance(&mut diagram, solver, 0.0, &[0.0, 0.0], 0.5).unwrap();
        assert_eq!(first.time, 0.5);
        close(
            first.state[diagram.state_slot(&name(&filter, "x0")).unwrap()],
            x0,
        );
        close(
            first.state[diagram.state_slot(&name(&filter, "x1")).unwrap()],
            x1,
        );
        close(first.snapshot.signals[&name(&filter, "y")], output);
        close(first.snapshot.signals[&name(&["channel"], "y")], output);
    }
}

#[test]
fn named_and_nested_instances_resolve_independent_coefficients_and_initial_state() {
    let mut data: Value = serde_json::from_str(MODEL).unwrap();
    data["definitions"]["source"]["parameters"]["value"] = json!(3);
    data["definitions"]["branch"]["graph"]["instances"]["filter"]["initial_state"] =
        json!({"x0":-2,"x1":1});
    data["root"]["instances"]["other"] =
        json!({"definition":"filter","parameters":{"b2":2},"initial_state":{"x1":-1}});
    data["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source":{"instance":"source","port":"y"}, "destination":{"instance":"other","port":"u"}
        }));
    let document = Document::from_json(&data.to_string()).unwrap();
    let diagram = CompiledDiagram::compile(&document).unwrap();
    let slots = |member| {
        diagram
            .state_slot(&name(&["channel", "filter"], member))
            .unwrap()
    };
    let initial = diagram.initial_state();
    assert_eq!((initial[slots("x0")], initial[slots("x1")]), (-2.0, 1.0));
    let first = diagram.evaluate(0.0, initial).unwrap();
    assert_eq!(first.signals[&name(&["channel", "filter"], "y")], 1.0);
    assert_eq!(first.signals[&name(&["other"], "y")], -1.0);
    assert_eq!(
        (
            first.derivatives[slots("x0")],
            first.derivatives[slots("x1")]
        ),
        (1.0, 4.0)
    );

    let filter = resolve(&document).unwrap();
    let inputs = Values::from([("u".into(), 3.0)]);
    let state = Values::from([("x0".into(), -2.0), ("x1".into(), 1.0)]);
    let values = Evaluation {
        time: 0.0,
        inputs: &inputs,
        state: &state,
    };
    assert_eq!(filter.output("y", &values).unwrap(), 1.0);
    assert_eq!(filter.derivative("x0", &values).unwrap(), 1.0);
    assert_eq!(filter.derivative("x1", &values).unwrap(), 4.0);
}

#[test]
fn strictly_proper_feedback_works_until_an_override_introduces_direct_feedthrough() {
    let mut data: Value = serde_json::from_str(MODEL).unwrap();
    data["definitions"]["filter"]["parameters"] = json!({"a1":2,"a0":2,"b1":0,"b0":2});
    data["definitions"]["filter"]["initial_state"] = json!({"x0":0});
    data["definitions"]["difference"] = json!({
        "kind":"built_in","operation":"signed_sum","inputs":["one","output"],"outputs":["y"],
        "parameters":{"one":1,"output":-1},"initial_state":{}
    });
    data["root"]["instances"]["driver"] =
        json!({"definition":"difference","parameters":{},"initial_state":{}});
    data["root"]["connections"] = json!([
        {"source":{"instance":"source","port":"y"},"destination":{"instance":"driver","port":"one"}},
        {"source":{"instance":"driver","port":"y"},"destination":{"instance":"channel","port":"u"}},
        {"source":{"instance":"channel","port":"y"},"destination":{"instance":"driver","port":"output"}}
    ]);
    let document = Document::from_json(&data.to_string()).unwrap();
    let y = name(&["channel", "filter"], "y");
    let mut euler = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        0.5,
    )
    .unwrap();
    let mut rk4 = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        RungeKutta4,
        0.5,
    )
    .unwrap();
    for (e, r) in [(0.5, 5.0 / 16.0), (0.5, 55.0 / 128.0)] {
        close(euler.step().unwrap().snapshot.signals[&y], e);
        close(rk4.step().unwrap().snapshot.signals[&y], r);
    }
    data["definitions"]["branch"]["graph"]["instances"]["filter"]["parameters"] =
        json!({"b1":2,"b0":6});
    let document = Document::from_json(&data.to_string()).unwrap();
    let error = CompiledDiagram::compile(&document).unwrap_err().to_string();
    assert!(
        error.contains("cycle") && error.contains(r#"["channel", "filter"]."y""#),
        "{error}"
    );
}

#[test]
fn coefficient_exponents_and_companion_state_slots_have_numeric_order() {
    let mut document = Document::from_json(MODEL).unwrap();
    let mut a = vec![0.0; 12];
    let mut b = a.clone();
    (a[0], a[1], a[9], a[11]) = (1.0, 2.0, 3.0, 1.0);
    (b[1], b[9], b[11]) = (1.0, 4.0, 2.0);
    put_coefficients(&mut document, &a, &b);
    let initial = &mut document
        .definitions
        .get_mut("filter")
        .unwrap()
        .initial_state;
    initial.insert("x2".into(), 2.0);
    initial.insert("x10".into(), 5.0);
    document
        .definitions
        .get_mut("source")
        .unwrap()
        .parameters
        .insert("value".into(), 7.0);
    let reopened = Document::from_json(&document.to_json().unwrap()).unwrap();
    assert_eq!(document, reopened);
    assert_eq!(reopened.definitions["filter"].parameters["b11"], 0.0);
    let diagram = CompiledDiagram::compile(&reopened).unwrap();
    let path = ["channel", "filter"];
    assert_eq!(diagram.state_slot(&name(&path, "x2")), Some(2));
    assert_eq!(diagram.state_slot(&name(&path, "x10")), Some(10));
    let snapshot = diagram.evaluate(0.0, diagram.initial_state()).unwrap();
    assert_eq!(snapshot.signals[&name(&path, "y")], 13.0);
    assert_eq!(snapshot.derivatives[10], -9.0);
}

#[test]
fn validates_both_vectors_and_representable_normalization_and_residuals() {
    let mut document = Document::from_json(MODEL).unwrap();
    for (denominator, numerator, error) in [
        (&[][..], &[1.0][..], "both contain coefficients"),
        (&[0.0, 1.0], &[1.0], "must be nonzero"),
        (&[1.0], &[1.0, 0.0], "exceeds denominator degree"),
        (&[1e-310, 1.0], &[1.0], "normalized coefficient a0"),
        (&[1e308, 1.0], &[1e-308, 1.0], "normalized coefficient b1"),
        (&[1.0, 1e308], &[2.0, 0.0], "output coefficient for x0"),
        (&[1.0, 1.0], &[f64::INFINITY], "non-finite parameter"),
    ] {
        put_coefficients(&mut document, denominator, numerator);
        let actual = resolve(&document).unwrap_err().to_string();
        assert!(actual.contains(error), "{actual}");
    }
    put_coefficients(&mut document, &[1.0, 1.0], &[1.0]);
    document
        .definitions
        .get_mut("filter")
        .unwrap()
        .parameters
        .insert("b01".into(), 1.0);
    assert!(resolve(&document)
        .unwrap_err()
        .to_string()
        .contains("invalid coefficient"));
    put_coefficients(&mut document, &[1.0, 1.0], &[1.0]);
    document
        .definitions
        .get_mut("filter")
        .unwrap()
        .initial_state
        .clear();
    assert!(resolve(&document)
        .unwrap_err()
        .to_string()
        .contains("continuous states"));

    for (denominator, numerator, input, position, output, derivative) in [
        (&[1e-310, 1e-310][..], &[1e-310][..], 2.0, 1.0, 1.0, 1.0),
        (&[1.0, 1e308], &[2.0, 1e308], 1.0, 1.0, -1e308, -1e308),
    ] {
        put_coefficients(&mut document, denominator, numerator);
        let block = resolve(&document).unwrap();
        let inputs = Values::from([("u".into(), input)]);
        let state = Values::from([("x0".into(), position)]);
        let values = Evaluation {
            time: 0.0,
            inputs: &inputs,
            state: &state,
        };
        assert_eq!(block.output("y", &values).unwrap(), output);
        assert_eq!(block.derivative("x0", &values).unwrap(), derivative);
    }

    let mut data: Value = serde_json::from_str(MODEL).unwrap();
    data["root"]["connections"] = json!([]);
    data["definitions"]["branch"]["graph"]["instances"]["filter"]["parameters"] = json!({"a2":0});
    let invalid = Document::from_json(&data.to_string()).unwrap();
    let error = validate_transfer_function(&invalid, "filter")
        .unwrap_err()
        .to_string();
    assert!(
        error.contains(r#"subsystem "branch", instance "filter": effective"#),
        "{error}"
    );
    data["definitions"]["branch"]["graph"]["instances"]["filter"]["parameters"] = json!({"b0":-4});
    let unfinished = Document::from_json(&data.to_string()).unwrap();
    validate_transfer_function(&unfinished, "filter").unwrap();
    assert!(CompiledDiagram::compile(&unfinished)
        .unwrap_err()
        .to_string()
        .contains("unconnected required input"));
}

#[test]
fn rejects_residual_underflow_but_preserves_subnormals_and_exact_cancellation() {
    let tiny = f64::from_bits(1);
    let beta = f64::from_bits((1023 - 971) << 52);
    let delta = f64::EPSILON;
    let mut document = Document::from_json(MODEL).unwrap();
    for (alpha, direct, beta) in [
        (1e-200, 1e-200, 0.0),
        (tiny, 0.75, tiny),
        (0.75, tiny, tiny),
        ((1.0 - delta) * beta, 1.0 + delta, beta),
    ] {
        assert_eq!((-direct).mul_add(alpha, beta), 0.0);
        put_coefficients(&mut document, &[1.0, alpha], &[direct, beta]);
        let error = resolve(&document).unwrap_err().to_string();
        assert!(
            error.contains("output coefficient for x0") && error.contains("underflows to zero"),
            "{error}"
        );
    }

    let input = Values::from([("u".into(), 0.0)]);
    let state = Values::from([("x0".into(), 1.0)]);
    let values = Evaluation {
        time: 0.0,
        inputs: &input,
        state: &state,
    };
    for (alpha, direct, beta, residual) in [
        (2.0 * tiny, 0.5, 2.0 * tiny, tiny),
        (tiny, 1.0, tiny, 0.0),
        (2.0, 1.0, 2.0, 0.0),
    ] {
        put_coefficients(&mut document, &[1.0, alpha], &[direct, beta]);
        assert_eq!(
            resolve(&document).unwrap().output("y", &values).unwrap(),
            residual
        );
    }

    put_coefficients(&mut document, &[1.0, tiny], &[1.0, tiny]);
    let mut data: Value = serde_json::from_str(&document.to_json().unwrap()).unwrap();
    data["definitions"]["branch"]["graph"]["instances"]["filter"]["parameters"] =
        json!({"b1": 0.75});
    let effective = Document::from_json(&data.to_string()).unwrap();
    let validation = validate_transfer_function(&effective, "filter")
        .unwrap_err()
        .to_string();
    assert!(
        validation.contains(r#"subsystem "branch", instance "filter": effective"#),
        "{validation}"
    );
    assert!(validation.contains("underflows to zero"), "{validation}");
    let compile = CompiledDiagram::compile(&effective)
        .unwrap_err()
        .to_string();
    assert!(
        compile.contains(r#"instance ["channel", "filter"]: effective"#),
        "{compile}"
    );
    assert!(compile.contains("underflows to zero"), "{compile}");
}

#[test]
fn zero_order_and_zero_numerator_keep_only_real_dependencies() {
    let mut document = Document::from_json(MODEL).unwrap();
    put_coefficients(&mut document, &[2.0], &[0.0, 6.0]);
    let nonzero = CompiledDiagram::compile(&document).unwrap();
    assert!(nonzero.initial_state().is_empty());
    assert_eq!(
        nonzero.evaluate(0.0, &[]).unwrap().signals[&name(&["channel"], "y")],
        3.0
    );
    put_coefficients(&mut document, &[2.0], &[0.0, 0.0]);
    document.root.connections.clear();
    let zero = CompiledDiagram::compile(&document).unwrap();
    assert_eq!(
        zero.evaluate(0.0, &[]).unwrap().signals[&name(&["channel"], "y")],
        0.0
    );
    put_coefficients(&mut document, &[2.0, 1.0], &[0.0, 0.0]);
    assert!(CompiledDiagram::compile(&document)
        .unwrap_err()
        .to_string()
        .contains("unconnected required input"));
}

#[test]
fn non_finite_trial_keeps_previous_accepted_sample_and_state() {
    let mut document = Document::from_json(MODEL).unwrap();
    put_coefficients(&mut document, &[1.0, 0.0], &[1e308]);
    let mut run = Run::new(
        CompiledDiagram::compile(&document).unwrap(),
        ForwardEuler,
        2.0,
    )
    .unwrap();
    let target = name(&["channel", "filter"], "y");
    assert_eq!(run.observation().signals[&target], 0.0);
    let error = run.step().unwrap_err().to_string();
    assert!(
        error.contains(r#"output ["channel", "filter"]."y": non-finite"#),
        "{error}"
    );
    assert_eq!(run.time(), 0.0);
    assert_eq!(run.state(), &[0.0]);
    assert_eq!(run.trace().len(), 1);
    assert_eq!(run.observation().signals[&target], 0.0);
}
