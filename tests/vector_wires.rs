use rt_sym::blocks::{DiagramDiagnostic, PortSide};
use rt_sym::diagram::{CompiledDiagram, QualifiedName, Snapshot};
use rt_sym::run::Run;
use rt_sym::solver::{ForwardEuler, RungeKutta4, Stepper};
use rt_sym::{Definition, Document};
use serde_json::{json, Value};

const FEEDBACK: &str = include_str!("fixtures/vector_feedback.json");

fn name(path: &[&str], member: &str) -> QualifiedName {
    QualifiedName {
        instance: path.iter().map(|part| (*part).into()).collect(),
        member: member.into(),
    }
}

fn instance(definition: &str) -> Value {
    json!({"definition":definition,"parameters":{},"initial_state":{}})
}

fn wire(source: (&str, &str), destination: (&str, &str)) -> Value {
    json!({
        "source":{"instance":source.0,"port":source.1},
        "destination":{"instance":destination.0,"port":destination.1}
    })
}

fn simple(operation: &str, inputs: &[&str], outputs: &[&str]) -> Value {
    json!({"kind":"built_in","operation":operation,"inputs":inputs,"outputs":outputs,"parameters":{},"initial_state":{}})
}

fn checked(json: &Value) -> Document {
    Document::from_json(&json.to_string()).unwrap()
}

fn compile(json: &Value) -> Result<CompiledDiagram, String> {
    CompiledDiagram::compile(&checked(json)).map_err(|error| error.to_string())
}

fn feedback(stepper: impl Stepper, document: &Document) {
    let mut run = Run::new(CompiledDiagram::compile(document).unwrap(), stepper, 0.25).unwrap();
    let x_slot = run.state_slot(&name(&["integral"], "x")).unwrap();
    let check = |snapshot: &Snapshot, x, d| {
        for path in [&["link"][..], &["link", "pack"][..]] {
            assert_eq!(snapshot.signals[&name(path, "bus[1]")], x);
            assert_eq!(snapshot.signals[&name(path, "bus[2]")], d);
        }
        assert_eq!(
            snapshot.signals[&name(&["link", "pack", "join"], "y[1]")],
            x
        );
        assert_eq!(
            snapshot.signals[&name(&["link", "pack", "join"], "y[2]")],
            d
        );
        for side in ["left", "right"] {
            assert_eq!(snapshot.signals[&name(&[side, "lanes"], "y1")], x);
            assert_eq!(snapshot.signals[&name(&[side, "lanes"], "y2")], d);
        }
        assert_eq!(snapshot.signals[&name(&["previous"], "y")], d);
    };
    let values = [
        (3.0, -2.0),
        (2.5, 3.0),
        (3.25, 2.5),
        (3.875, 3.25),
        (4.6875, 3.875),
    ];
    for (index, (x, d)) in values.into_iter().enumerate() {
        assert_eq!(run.time(), index as f64 * 0.25);
        assert_eq!(run.state()[x_slot], x);
        check(run.observation(), x, d);
        if index < 4 {
            run.step().unwrap();
        }
    }
    run.restart().unwrap();
    check(run.observation(), 3.0, -2.0);
    assert_eq!(run.trace_generation(), 1);
    check(&run.step().unwrap().snapshot, 2.5, 3.0);
}

#[test]
fn nested_vector_aliases_fan_out_into_two_instances_in_sampled_feedback() {
    let document = Document::from_json(FEEDBACK).unwrap();
    let saved = Document::from_json(&document.to_json().unwrap()).unwrap();
    assert_eq!(saved, document);
    feedback(ForwardEuler, &saved);
    feedback(RungeKutta4, &saved);
    let mut invalid: Value = serde_json::from_str(FEEDBACK).unwrap();
    invalid["definitions"]["split3"] = invalid["definitions"]["split"].clone();
    invalid["definitions"]["demux3"] = simple("demux", &["u"], &["y1", "y2", "y3"]);
    invalid["definitions"]["split3"]["graph"]["instances"]["lanes"]["definition"] = json!("demux3");
    invalid["root"]["instances"]["right"]["definition"] = json!("split3");
    let error = compile(&invalid).unwrap_err();
    assert!(
        error.contains(r#"["link"]."bus" (vector width 2)"#),
        "{error}"
    );
    assert!(
        error.contains(r#"["right"]."bus" (vector width 3)"#),
        "{error}"
    );
}

#[test]
fn shuffled_declarations_use_numeric_order_and_keep_repeated_sources_in_distinct_lanes() {
    let mut model = json!({"version":1,"definitions":{},"root":{"instances":{},"connections":[]}});
    let inputs = (1..=12)
        .rev()
        .map(|index| format!("u{index}"))
        .collect::<Vec<_>>();
    let mut outputs = (1..=12)
        .map(|index| format!("y{index}"))
        .collect::<Vec<_>>();
    outputs.rotate_left(8);
    model["definitions"]["mux"] = simple("mux", &[], &["y"]);
    model["definitions"]["mux"]["inputs"] = json!(inputs);
    model["definitions"]["demux"] = simple("demux", &["u"], &[]);
    model["definitions"]["demux"]["outputs"] = json!(outputs);
    model["root"]["instances"]["mux"] = instance("mux");
    model["root"]["instances"]["demux"] = instance("demux");
    for lane in (1..=12).rev() {
        let source = format!("source{}", if lane == 6 { 2 } else { lane });
        model["definitions"][&source] = simple("constant", &[], &["y"]);
        model["definitions"][&source]["parameters"] =
            json!({"value":if lane == 6 { 2 } else { lane }});
        model["root"]["instances"][&source] = instance(&source);
        model["root"]["connections"]
            .as_array_mut()
            .unwrap()
            .push(wire((&source, "y"), ("mux", &format!("u{lane}"))));
    }
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .insert(3, wire(("mux", "y"), ("demux", "u")));
    let diagram = compile(&model).unwrap();
    let sample = diagram.evaluate(0.0, &[]).unwrap();
    for lane in 1..=12 {
        let expected = if lane == 6 { 2.0 } else { lane as f64 };
        assert_eq!(
            sample.signals[&name(&["mux"], &format!("y[{lane}]"))],
            expected
        );
        assert_eq!(
            sample.signals[&name(&["demux"], &format!("y{lane}"))],
            expected
        );
    }
}

fn stateless_feedback() -> Value {
    json!({
        "version":1,
        "definitions":{
            "source":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],"parameters":{"value":3},"initial_state":{}},
            "gain":{"kind":"built_in","operation":"gain","inputs":["u"],"outputs":["y"],"parameters":{"gain":-2},"initial_state":{}},
            "mux": simple("mux", &["u1","u2"], &["y"]),
            "demux": simple("demux", &["u"], &["y1","y2"])
        },
        "root":{
            "instances":{"source":instance("source"),"gain":instance("gain"),"pack":instance("mux"),"split":instance("demux")},
            "connections":[wire(("source","y"),("pack","u1")),wire(("pack","y"),("split","u")),
                           wire(("split","y1"),("gain","u")),wire(("gain","y"),("pack","u2"))]
        }
    })
}

#[test]
fn scheduler_reports_only_the_lanes_in_actual_instantaneous_cycles() {
    let mut model = stateless_feedback();
    let snapshot = compile(&model).unwrap().evaluate(0.0, &[]).unwrap();
    assert_eq!(snapshot.signals[&name(&["split"], "y1")], 3.0);
    assert_eq!(snapshot.signals[&name(&["split"], "y2")], -6.0);
    model["root"]["connections"][2]["source"]["port"] = json!("y2");
    let error = compile(&model).unwrap_err();
    for member in [r#"["gain"]."y""#, r#"["pack"]."y[2]""#, r#"["split"]."y2""#] {
        assert!(error.contains(member), "{error}");
    }
    assert!(
        !error.contains("y[1]") && !error.contains(r#""y1""#),
        "{error}"
    );
    model["root"]["connections"][3]["source"] = json!({"instance":"split","port":"y2"});
    let error = compile(&model).unwrap_err();
    assert!(
        error.contains("instantaneous") && error.contains("y[2]") && error.contains(r#""y2""#),
        "{error}"
    );
    assert!(
        !error.contains("gain") && !error.contains("y[1]"),
        "{error}"
    );
}

#[test]
fn diagram_diagnostics_identify_physical_vector_ports_without_parsing_error_labels() {
    let mut model = stateless_feedback();
    model["root"]["connections"][2]["source"]["port"] = json!("y2");
    model["definitions"]["inner"] = json!({
        "kind":"subsystem","inputs":[],"outputs":[],"parameters":{},"initial_state":{},
        "graph":model["root"],"bindings":{"inputs":{},"outputs":{}}
    });
    let outer = "axis / A.17";
    model["root"] = json!({"instances":{outer:instance("inner")},"connections":[]});
    let error =
        CompiledDiagram::compile(&Document::from_json(&model.to_string()).unwrap()).unwrap_err();
    let Some(DiagramDiagnostic::InstantaneousCycle { targets }) = error.diagnostic() else {
        panic!("expected loop ports");
    };
    assert_eq!(targets.len(), 3);
    for (instance, port, lane) in [
        ("pack", "y", Some(2)),
        ("split", "y2", None),
        ("gain", "y", None),
    ] {
        let target = targets
            .iter()
            .find(|target| target.path == [outer, instance])
            .unwrap();
        assert_eq!(target.port, port);
        assert_eq!(target.side, PortSide::Outputs);
        assert_eq!(target.lane.map(|lane| lane.get()), lane);
    }
    model["definitions"]["inner"]["graph"] =
        json!({"instances":{"split [A]":instance("demux")},"connections":[]});
    let error =
        CompiledDiagram::compile(&Document::from_json(&model.to_string()).unwrap()).unwrap_err();
    let Some(DiagramDiagnostic::MissingInput { target }) = error.diagnostic() else {
        panic!("expected a missing physical input");
    };
    assert_eq!(target.path, [outer, "split [A]"]);
    assert_eq!(target.port, "u");
    assert_eq!(target.side, PortSide::Inputs);
    assert_eq!(target.lane.unwrap().get(), 1);
    assert_eq!(
        error.to_string(),
        r#"unconnected required input ["axis / A.17", "split [A]"]."u[1]""#
    );
}

#[test]
fn only_routing_definitions_reject_duplicate_ports_at_import() {
    for (operation, field, port, diagnostic) in [
        ("mux", "inputs", "u1", "input"),
        ("mux", "outputs", "y", "output"),
        ("demux", "inputs", "u", "input"),
        ("demux", "outputs", "y2", "output"),
    ] {
        let mut duplicate = stateless_feedback();
        duplicate["definitions"][operation][field]
            .as_array_mut()
            .unwrap()
            .push(json!(port));
        let expected = format!("{operation} repeats {diagnostic} port {port:?}");
        let error = Document::from_json(&duplicate.to_string())
            .unwrap_err()
            .to_string();
        assert!(error.contains(&expected), "{error}");
        let definition = &duplicate["definitions"][operation];
        assert!(serde_json::from_value::<Definition>(definition.clone())
            .unwrap_err()
            .to_string()
            .contains(&expected));
    }
    let mut legacy = stateless_feedback();
    legacy["definitions"]["gain"]["inputs"] = json!(["u", "u"]);
    legacy["definitions"]["gain"]["outputs"] = json!(["y", "y"]);
    assert_eq!(
        compile(&legacy)
            .unwrap()
            .evaluate(0.0, &[])
            .unwrap()
            .signals[&name(&["gain"], "y")],
        -6.0
    );
}

#[test]
fn routing_validates_declarations_required_lanes_directions_and_width_one() {
    let model = stateless_feedback();
    for inputs in [json!([]), json!(["u1", "u3"]), json!(["u1", "u2", "width"])] {
        let mut invalid = model.clone();
        invalid["definitions"]["mux"]["inputs"] = inputs;
        invalid["root"]["connections"] = json!([]);
        assert!(compile(&invalid).unwrap_err().contains("mux requires"));
    }
    let mut unwired = model.clone();
    unwired["root"]["connections"].as_array_mut().unwrap().pop();
    assert!(compile(&unwired)
        .unwrap_err()
        .contains(r#"unconnected required input ["pack"]."u2""#));
    let mut wrong = model.clone();
    wrong["root"]["connections"][0]["destination"] = json!({"instance":"pack","port":"y"});
    assert!(Document::from_json(&wrong.to_string())
        .unwrap_err()
        .to_string()
        .contains("expected an input"));

    let mut one = model;
    one["definitions"]["mux"]["inputs"] = json!(["u1"]);
    one["definitions"]["demux"]["outputs"] = json!(["y1"]);
    one["root"]["connections"].as_array_mut().unwrap().pop();
    let sample = compile(&one).unwrap().evaluate(0.0, &[]).unwrap();
    assert_eq!(sample.signals[&name(&["pack"], "y[1]")], 3.0);
    assert_eq!(sample.signals[&name(&["split"], "y1")], 3.0);
    one["root"]["connections"][2]["source"] = json!({"instance":"pack","port":"y"});
    let error = compile(&one).unwrap_err();
    assert!(
        error.contains(r#"["pack"]."y" (vector width 1)"#)
            && error.contains(r#"["gain"]."u" (scalar)"#),
        "{error}"
    );
}

#[test]
fn exposed_fanout_unifies_concrete_shapes_and_unbound_or_scope_targets_stay_flexible() {
    let mut model: Value = serde_json::from_str(FEEDBACK).unwrap();
    model["definitions"]["scope"] = simple("scope", &["in1"], &[]);
    model["definitions"]["split"]["graph"]["instances"]["scope"] = instance("scope");
    model["definitions"]["split"]["bindings"]["inputs"]["bus"]
        .as_array_mut()
        .unwrap()
        .push(json!({"instance":"scope","port":"in1"}));
    model["definitions"]["sink"] = json!({
        "kind":"subsystem","inputs":["unused","scope"],"outputs":[],"parameters":{},"initial_state":{},
        "graph":{"instances":{"scope":instance("scope")},"connections":[]},
        "bindings":{"inputs":{"unused":[],"scope":[{"instance":"scope","port":"in1"}]},"outputs":{}}
    });
    model["root"]["instances"]["sink"] = instance("sink");
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .extend([
            wire(("link", "bus"), ("sink", "unused")),
            wire(("link", "bus"), ("sink", "scope")),
        ]);
    compile(&model).unwrap();
    model["definitions"]["split"]["graph"]["instances"]["scalar"] = instance("integrator");
    model["definitions"]["split"]["bindings"]["inputs"]["bus"]
        .as_array_mut()
        .unwrap()
        .push(json!({"instance":"scalar","port":"u"}));
    let error = compile(&model).unwrap_err();
    assert!(
        error.contains("conflicting binding targets")
            && error.contains(r#"["left", "lanes"]."u" (vector width 2)"#)
            && error.contains(r#"["left", "scalar"]."u" (scalar)"#),
        "{error}"
    );
}

#[test]
fn a_vector_lane_and_literal_output_cannot_alias_the_same_qualified_name() {
    let mut model: Value = serde_json::from_str(FEEDBACK).unwrap();
    model["definitions"]["split"]["outputs"]
        .as_array_mut()
        .unwrap()
        .push(json!("bus[1]"));
    model["definitions"]["split"]["bindings"]["outputs"]["bus[1]"] =
        json!({"instance":"lanes","port":"y1"});
    let diagram = compile(&model).unwrap();
    assert_eq!(
        diagram
            .evaluate(0.0, diagram.initial_state())
            .unwrap()
            .signals[&name(&["left"], "bus[1]")],
        3.0
    );

    model["definitions"]["link"]["outputs"]
        .as_array_mut()
        .unwrap()
        .push(json!("bus[1]"));
    model["definitions"]["link"]["graph"]["instances"]["value"] = instance("integrator");
    model["definitions"]["link"]["bindings"]["outputs"]["bus[1]"] =
        json!({"instance":"value","port":"y"});
    let error = compile(&model).unwrap_err();
    assert!(
        error.contains(r#"output name collision at ["link"]."bus[1]""#),
        "{error}"
    );
}
