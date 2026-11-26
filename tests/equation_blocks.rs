use rt_sym::blocks::{BlockEvaluator, Evaluation, Values};
use rt_sym::equations::{CompiledEquation, EquationInstance};
use rt_sym::Document;
use serde_json::{json, Value};

const PLANT_SOURCE: &str = "q' = v\nv' = (F - b*v - k*q) / m\nq = q\nv = v";

fn model(source: &str) -> Value {
    json!({
        "version": 1,
        "definitions": {
            "plant": {
                "kind": "equation",
                "source": source,
                "inputs": ["F"],
                "outputs": ["q", "v"],
                "parameters": {"m": 1, "b": 3, "k": 1},
                "initial_state": {"q": 0, "v": 0}
            }
        },
        "root": {
            "instances": {
                "base": {"definition": "plant", "parameters": {}, "initial_state": {}},
                "moving": {"definition": "plant", "parameters": {"m": 2}, "initial_state": {"v": 2.5}},
                "zero_mass": {"definition": "plant", "parameters": {"m": 0}, "initial_state": {}}
            },
            "connections": []
        }
    })
}

fn load(model: Value) -> Document {
    Document::from_json(&model.to_string()).unwrap()
}

fn instantiate(equation: &CompiledEquation, document: &Document, id: &str) -> EquationInstance {
    equation.instantiate(&document.root.instances[id]).unwrap()
}

fn plant_expression(document: &Document) -> CompiledEquation {
    CompiledEquation::compile(document, "plant").unwrap()
}

#[test]
fn evaluate_pilot_plant_from_checked_json_with_independent_overrides() {
    let document = load(model(PLANT_SOURCE));
    let equation = plant_expression(&document);
    let base = instantiate(&equation, &document, "base");
    let moving = instantiate(&equation, &document, "moving");
    let inputs = Values::from([("F".into(), 2.)]);
    let base_values = Evaluation {
        time: 0.,
        inputs: &inputs,
        state: base.initial_state(),
    };
    let moving_values = Evaluation {
        state: moving.initial_state(),
        ..base_values
    };

    assert_eq!(base.derivative("q", &base_values).unwrap(), 0.);
    assert_eq!(base.derivative("v", &base_values).unwrap(), 2.);
    assert_eq!(moving.output("v", &moving_values).unwrap(), 2.5);
    assert_eq!(moving.derivative("q", &moving_values).unwrap(), 2.5);
    assert_eq!(moving.derivative("v", &moving_values).unwrap(), -2.75);
    assert_eq!(base.initial_state()["v"], 0.);
    assert_eq!(base.derivative("v", &base_values).unwrap(), 2.);

    let advanced = Values::from([("q".into(), 4.), ("v".into(), 1.)]);
    let advanced_values = Evaluation {
        time: 2.,
        state: &advanced,
        ..base_values
    };
    assert_eq!(base.output("q", &advanced_values).unwrap(), 4.);
    assert_eq!(base.derivative("v", &advanced_values).unwrap(), -5.);
}

#[test]
fn record_dependencies_per_output_and_read_state_without_force() {
    let mut model = model(&format!("{PLANT_SOURCE}\nforce = F + m"));
    model["definitions"]["plant"]["outputs"] = json!(["q", "v", "force"]);
    let document = load(model);
    let block = instantiate(&plant_expression(&document), &document, "moving");
    let empty = Values::new();
    let no_force = Evaluation {
        time: 0.,
        inputs: &empty,
        state: block.initial_state(),
    };
    assert!(block.output_inputs("q").unwrap().is_empty());
    assert!(block.output_inputs("v").unwrap().is_empty());
    assert_eq!(
        block
            .output_inputs("force")
            .unwrap()
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["F"]
    );
    assert_eq!(block.output("q", &no_force).unwrap(), 0.);
    assert_eq!(block.output("v", &no_force).unwrap(), 2.5);
    assert_eq!(block.derivative("q", &no_force).unwrap(), 2.5);
    let missing_force = block.output("force", &no_force).unwrap_err().to_string();
    assert!(
        missing_force.contains("line 5, output \"force\": missing input \"F\""),
        "{missing_force}"
    );
    let force = Values::from([("F".into(), 3.)]);
    assert_eq!(
        block
            .output(
                "force",
                &Evaluation {
                    inputs: &force,
                    ..no_force
                }
            )
            .unwrap(),
        5.
    );
}

#[test]
fn parse_arithmetic_precedence_associativity_and_decimal_exponents() {
    let document = load(model(
        "  q' = v\r\n\r\n v' = +.5e+1 * -(2 + 3.) + 8 / 4 / 2 + 7 - 4 - 2\r\nq=q\nv = v  ",
    ));
    let block = instantiate(&plant_expression(&document), &document, "base");
    let values = Evaluation {
        time: 0.,
        inputs: &Values::new(),
        state: block.initial_state(),
    };
    assert_eq!(block.derivative("v", &values).unwrap(), -23.);
}

#[test]
fn report_malformed_or_incomplete_source_after_checked_model_load() {
    for (source, expected) in [
        ("q' = v\nv' = absent", "line 2"),
        ("q' = v\nv' = absent", "unknown operand \"absent\""),
        (
            "q'=v\nv'=q\nq=q\nv=v\nq=q",
            "duplicate assignment for output \"q\"",
        ),
        (
            "q'=v\nv'=q\nq'=v\nq=q\nv=v",
            "duplicate assignment for state derivative \"q\"",
        ),
        (
            "q'=v\nq=q\nv=v",
            "missing assignment for state derivative \"v\"",
        ),
        ("q'=v\nv'=q\nv=v", "missing assignment for output \"q\""),
        ("q'=v\nv'=q\nq=q\nv=v\nF=F", "undeclared output \"F\""),
        (
            "q'=v\nv'=q\nq=q\nv=v\nb'=0",
            "undeclared state derivative \"b\"",
        ),
        ("q'=v\nv'=(F", "expected ')'"),
        ("q'=v\nv'=F 2", "unexpected text after expression"),
        ("q'=v\nv'=1e+", "invalid finite decimal literal"),
        ("q'=v\nv'=1e999", "invalid finite decimal literal"),
        ("q''=F", "expected '='"),
    ] {
        let document = load(model(source));
        let error = CompiledEquation::compile(&document, "plant")
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("equation definition \"plant\"") && error.contains(expected),
            "{error}"
        );
    }
}

#[test]
fn distinguish_output_aliases_from_ambiguous_operands() {
    let mut ambiguous = model(PLANT_SOURCE);
    ambiguous["definitions"]["plant"]["parameters"]["q"] = json!(1);
    let document = load(ambiguous);
    let error = CompiledEquation::compile(&document, "plant")
        .unwrap_err()
        .to_string();
    assert!(error.contains("ambiguous operand \"q\""), "{error}");

    let mut output_read = model("q'=v\nv'=echo\nq=q\nv=v\necho=F");
    output_read["definitions"]["plant"]["outputs"] = json!(["q", "v", "echo"]);
    let document = load(output_read);
    let error = CompiledEquation::compile(&document, "plant")
        .unwrap_err()
        .to_string();
    assert!(error.contains("unknown operand \"echo\""), "{error}");

    let mut invalid_name = model(PLANT_SOURCE);
    invalid_name["definitions"]["plant"]["inputs"] = json!(["界"]);
    let document = load(invalid_name);
    let error = CompiledEquation::compile(&document, "plant")
        .unwrap_err()
        .to_string();
    assert!(error.contains("invalid input identifier"), "{error}");
}

#[test]
fn report_runtime_diagnostics_with_source_context() {
    let document = load(model(PLANT_SOURCE));
    let compiled = plant_expression(&document);
    let zero_mass = instantiate(&compiled, &document, "zero_mass");
    let base = instantiate(&compiled, &document, "base");
    let force = Values::from([("F".into(), 2.)]);
    let values = Evaluation {
        time: 0.,
        inputs: &force,
        state: zero_mass.initial_state(),
    };
    let error = zero_mass.derivative("v", &values).unwrap_err().to_string();
    assert!(
        error.contains("line 2, state derivative \"v\": division by zero"),
        "{error}"
    );

    let missing = Values::new();
    let error = base
        .output(
            "q",
            &Evaluation {
                state: &missing,
                ..values
            },
        )
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("line 3, output \"q\": missing state \"q\""),
        "{error}"
    );

    let overflow_document = load(model("q'=v\nv'=F*F\nq=q\nv=v"));
    let overflow = instantiate(
        &plant_expression(&overflow_document),
        &overflow_document,
        "base",
    );
    let huge = Values::from([("F".into(), f64::MAX)]);
    let error = overflow
        .derivative(
            "v",
            &Evaluation {
                inputs: &huge,
                ..values
            },
        )
        .unwrap_err()
        .to_string();
    assert!(error.contains("non-finite arithmetic result"), "{error}");
}

#[test]
fn bound_nested_source_without_restricting_flat_arithmetic() {
    let nested = format!(
        "q' = v\nv' = {}0{}\nq=q\nv=v",
        "(".repeat(256),
        ")".repeat(256)
    );
    let document = load(model(&nested));
    let error = CompiledEquation::compile(&document, "plant")
        .unwrap_err()
        .to_string();
    assert!(error.contains("expression nesting"), "{error}");

    let chain = format!("q' = v\nv' = 0{}\nq=q\nv=v", " + 1".repeat(4096));
    let document = load(model(&chain));
    let block = instantiate(&plant_expression(&document), &document, "base");
    let values = Evaluation {
        time: 0.,
        inputs: &Values::new(),
        state: block.initial_state(),
    };
    assert_eq!(block.derivative("v", &values).unwrap(), 4096.);
}
