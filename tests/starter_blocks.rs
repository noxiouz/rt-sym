use rt_sym::blocks::{BlockEvaluator, BuiltIn, Evaluation, Values};
use rt_sym::Document;

fn diagram() -> Document {
    Document::from_json(
        r#"{
          "version": 1,
          "definitions": {
            "source": {
              "kind": "built_in", "operation": "constant", "inputs": [], "outputs": ["y"],
              "parameters": {"value": 0}, "initial_state": {}
            },
            "command": {
              "kind": "built_in", "operation": "step", "inputs": [], "outputs": ["y"],
              "parameters": {"time": 1, "before": 0, "after": 1}, "initial_state": {}
            },
            "error": {
              "kind": "built_in", "operation": "signed_sum", "inputs": ["r", "q"], "outputs": ["y"],
              "parameters": {"r": 1, "q": -1}, "initial_state": {}
            },
            "scale": {
              "kind": "built_in", "operation": "gain", "inputs": ["u"], "outputs": ["y"],
              "parameters": {"gain": 2}, "initial_state": {}
            },
            "accumulate": {
              "kind": "built_in", "operation": "integrator", "inputs": ["u"], "outputs": ["y"],
              "parameters": {}, "initial_state": {"x": 0}
            },
            "rate": {
              "kind": "built_in", "operation": "differentiator", "inputs": ["u"], "outputs": ["y"],
              "parameters": {}, "initial_state": {}
            },
            "future": {
              "kind": "built_in", "operation": "future_op", "inputs": [], "outputs": ["y"],
              "parameters": {}, "initial_state": {}
            },
            "bad_gain": {
              "kind": "built_in", "operation": "gain", "inputs": ["u"], "outputs": ["y"],
              "parameters": {"factor": 2}, "initial_state": {}
            }
          },
          "root": {
            "instances": {
              "zero": {"definition": "source", "parameters": {}, "initial_state": {}},
              "one": {"definition": "source", "parameters": {"value": 1}, "initial_state": {}},
              "step": {"definition": "command", "parameters": {}, "initial_state": {}},
              "sum": {"definition": "error", "parameters": {}, "initial_state": {}},
              "gain": {"definition": "scale", "parameters": {"gain": 3}, "initial_state": {}},
              "integrator": {"definition": "accumulate", "parameters": {}, "initial_state": {"x": 4}},
              "diff_a": {"definition": "rate", "parameters": {}, "initial_state": {}},
              "diff_b": {"definition": "rate", "parameters": {}, "initial_state": {}},
              "future": {"definition": "future", "parameters": {}, "initial_state": {}},
              "bad_gain": {"definition": "bad_gain", "parameters": {}, "initial_state": {}},
              "bad_sum": {"definition": "error", "parameters": {"q": 0}, "initial_state": {}}
            },
            "connections": []
          }
        }"#,
    )
    .unwrap()
}

fn resolve(document: &Document, id: &str) -> BuiltIn {
    BuiltIn::resolve(document, &document.root.instances[id]).unwrap()
}

fn values(entries: &[(&str, f64)]) -> Values {
    entries
        .iter()
        .map(|(name, value)| ((*name).into(), *value))
        .collect()
}

fn output(block: &impl BlockEvaluator, time: f64, inputs: &Values) -> f64 {
    block
        .output(
            "y",
            &Evaluation {
                time,
                inputs,
                state: &Values::new(),
            },
        )
        .unwrap()
}

fn accept(block: &mut BuiltIn, time: f64, input: f64) {
    block
        .accept_sample(&Evaluation {
            time,
            inputs: &values(&[("u", input)]),
            state: &Values::new(),
        })
        .unwrap();
}

#[test]
fn execute_sources_signs_and_gain_from_json() {
    let diagram = diagram();
    let zero = resolve(&diagram, "zero");
    let one = resolve(&diagram, "one");
    let step = resolve(&diagram, "step");
    let sum = resolve(&diagram, "sum");
    let gain = resolve(&diagram, "gain");
    let empty = Values::new();
    for time in [0., 1., 10.] {
        assert_eq!(output(&zero, time, &empty), 0.);
        assert_eq!(output(&one, time, &empty), 1.);
    }
    assert!(step.output_inputs("y").unwrap().is_empty());
    assert_eq!(output(&step, 0.999, &empty), 0.);
    assert_eq!(output(&step, 1., &empty), 1.);
    assert_eq!(output(&step, 1.001, &empty), 1.);
    assert_eq!(
        sum.output_inputs("y")
            .unwrap()
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["q", "r"]
    );
    assert_eq!(output(&sum, 1., &values(&[("r", 4.), ("q", 6.)])), -2.);
    assert_eq!(
        gain.output_inputs("y")
            .unwrap()
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["u"]
    );
    assert_eq!(output(&gain, 1., &values(&[("u", -2.)])), -6.);
}

#[test]
fn integrator_reads_caller_state_before_resolving_the_input() {
    let block = resolve(&diagram(), "integrator");
    assert!(block.output_inputs("y").unwrap().is_empty());
    let empty = Values::new();
    let initial = Evaluation {
        time: 0.,
        inputs: &empty,
        state: block.initial_state(),
    };
    assert_eq!(block.output("y", &initial).unwrap(), 4.);
    assert!(block
        .derivative("x", &initial)
        .unwrap_err()
        .to_string()
        .contains("missing input"));
    let input = values(&[("u", 2.)]);
    let with_input = Evaluation {
        inputs: &input,
        ..initial
    };
    assert_eq!(block.derivative("x", &with_input).unwrap(), 2.);
    let advanced_state = values(&[("x", 5.)]);
    let advanced = Evaluation {
        time: 0.5,
        state: &advanced_state,
        ..with_input
    };
    assert_eq!(block.output("y", &advanced).unwrap(), 5.);
    assert!(block.derivative("y", &advanced).is_err());
    assert!(block
        .output(
            "y",
            &Evaluation {
                state: &empty,
                ..advanced
            }
        )
        .is_err());
}

#[test]
fn differentiate_ramp_and_step_with_independent_histories() {
    let diagram = diagram();
    let mut ramp = resolve(&diagram, "diff_a");
    let mut sampled_step = resolve(&diagram, "diff_b");
    let step = resolve(&diagram, "step");
    let empty = Values::new();
    assert!(ramp.output_inputs("y").unwrap().contains("u"));

    for (time, expected_ramp, expected_step) in
        [(0., 0., 0.), (0.5, 3., 0.), (1., 3., 2.), (1.5, 3., 0.)]
    {
        let ramp_input = 3. * time;
        let step_input = output(&step, time, &empty);
        assert_eq!(
            output(&ramp, time, &values(&[("u", ramp_input)])),
            expected_ramp
        );
        assert_eq!(
            output(&sampled_step, time, &values(&[("u", step_input)])),
            expected_step
        );
        accept(&mut ramp, time, ramp_input);
        accept(&mut sampled_step, time, step_input);
        assert_eq!(output(&ramp, time, &empty), expected_ramp);
        assert_eq!(output(&sampled_step, time, &empty), expected_step);
    }
}

#[test]
fn freeze_accepted_output_across_pause_edit_and_reseed_on_restart() {
    let diagram = diagram();
    let mut block = resolve(&diagram, "diff_a");
    let zero = resolve(&diagram, "zero");
    let one = resolve(&diagram, "one");
    let empty = Values::new();
    accept(&mut block, 0.75, output(&zero, 0.75, &empty));
    accept(&mut block, 1., output(&zero, 1., &empty));
    let edited = values(&[("u", output(&one, 1., &empty))]);
    assert_eq!(output(&block, 1., &edited), 0.);
    accept(&mut block, 1., edited["u"]);
    assert_eq!(output(&block, 1., &edited), 0.);

    // An unaccepted future trial must leave the prior input and output untouched.
    assert_eq!(output(&block, 1.25, &values(&[("u", 2.)])), 8.);
    assert_eq!(output(&block, 1., &empty), 0.);
    assert_eq!(output(&block, 1.25, &edited), 4.);
    accept(&mut block, 1.25, edited["u"]);
    assert_eq!(output(&block, 1.25, &edited), 4.);
    assert_eq!(output(&block, 1.25, &empty), 4.);
    assert_eq!(output(&block, 1.50, &edited), 0.);
    accept(&mut block, 1.50, edited["u"]);

    block
        .restart(&Evaluation {
            time: 0.,
            inputs: &edited,
            state: &empty,
        })
        .unwrap();
    assert_eq!(output(&block, 0., &empty), 0.);
    assert_eq!(output(&block, 0.25, &edited), 0.);
}

#[test]
fn report_invalid_executable_definitions_after_checked_load() {
    let document = diagram();
    let round_tripped = Document::from_json(&document.to_json().unwrap()).unwrap();
    assert_eq!(round_tripped, document);

    for (id, expected) in [
        ("future", "unsupported built-in operation \"future_op\""),
        ("bad_gain", "requires parameters [\"gain\"]"),
        ("bad_sum", "sign for input \"q\" must be -1 or 1"),
    ] {
        let error = BuiltIn::resolve(&document, &document.root.instances[id]).unwrap_err();
        assert!(error.to_string().contains(expected), "{error}");
    }
}

#[test]
fn reject_invalid_differentiator_samples_without_committing_them() {
    let mut block = resolve(&diagram(), "diff_a");
    accept(&mut block, 1., 2.);
    let empty = Values::new();
    let good_input = values(&[("u", 4.)]);
    let bad_input = values(&[("u", f64::NAN)]);
    for (time, inputs, expected) in [
        (0.5, &good_input, "precedes accepted time"),
        (1.5, &empty, "missing input"),
        (1.5, &bad_input, "non-finite input"),
        (f64::INFINITY, &good_input, "non-finite evaluation time"),
    ] {
        let candidate = Evaluation {
            time,
            inputs,
            state: &empty,
        };
        let error = block.accept_sample(&candidate).unwrap_err();
        assert!(error.to_string().contains(expected), "{error}");
    }
    assert_eq!(output(&block, 1., &empty), 0.);
    assert_eq!(output(&block, 1.5, &good_input), 4.);
}

#[test]
fn scope_is_an_optional_sink_with_no_executable_values() {
    let valid = serde_json::json!({
        "kind": "built_in", "operation": "scope", "inputs": ["measured"], "outputs": [],
        "parameters": {}, "initial_state": {}
    });
    let document = |definition| {
        Document::from_json(
            &serde_json::json!({
                "version": 1, "definitions": {"screen": definition},
                "root": {"connections": [], "instances": {
                    "screen": {"definition": "screen", "parameters": {}, "initial_state": {}}
                }}
            })
            .to_string(),
        )
        .unwrap()
    };
    let doc = document(valid.clone());
    let block = BuiltIn::resolve(&doc, &doc.root.instances["screen"]).unwrap();
    assert!(block.initial_state().is_empty());
    assert!(block.output_inputs("y").is_err());
    let mut compiled = rt_sym::diagram::CompiledDiagram::compile(&doc).unwrap();
    assert!(compiled.restart(0.0, &[]).unwrap().signals.is_empty());
    for (key, value) in [
        ("inputs", serde_json::json!([])),
        ("outputs", serde_json::json!(["y"])),
        ("parameters", serde_json::json!({"gain": 1})),
        ("initial_state", serde_json::json!({"x": 0})),
    ] {
        let mut invalid = valid.clone();
        invalid[key] = value;
        let doc = document(invalid);
        assert!(
            BuiltIn::resolve(&doc, &doc.root.instances["screen"]).is_err(),
            "{key}"
        );
    }
}
