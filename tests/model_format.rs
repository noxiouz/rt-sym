use rt_sym::{DefinitionKind, Document, ModelError, FORMAT_VERSION};
use serde_json::{json, Value};

fn leaf_definition() -> Value {
    json!({
        "kind": "equation",
        "source": "q' = u\ny = q",
        "inputs": ["spare", "u"],
        "outputs": ["y"],
        "parameters": { "gain": 1.0 },
        "initial_state": { "q": 2.0 }
    })
}

fn instance(definition: &str) -> Value {
    json!({ "definition": definition, "parameters": {}, "initial_state": {} })
}

fn endpoint(instance: &str, port: &str) -> Value {
    json!({ "instance": instance, "port": port })
}

fn connection(source: Value, destination: Value) -> Value {
    json!({ "source": source, "destination": destination })
}

fn graph() -> Value {
    json!({
        "instances": { "a": instance("leaf"), "b": instance("leaf") },
        "connections": [
            connection(endpoint("a", "y"), endpoint("b", "u")),
            connection(endpoint("a", "y"), endpoint("b", "spare")),
            connection(endpoint("b", "y"), endpoint("a", "u"))
        ]
    })
}

fn leaf_document() -> Value {
    json!({
        "version": FORMAT_VERSION,
        "definitions": { "leaf": leaf_definition() },
        "root": graph()
    })
}

fn subsystem_document() -> Value {
    let mut document = leaf_document();
    document["definitions"]["inner"] = json!({
        "kind": "subsystem",
        "inputs": ["in"],
        "outputs": ["out"],
        "parameters": {},
        "initial_state": {},
        "graph": graph(),
        "bindings": {
            "inputs": { "in": [endpoint("a", "spare")] },
            "outputs": { "out": endpoint("a", "y") }
        }
    });
    document["definitions"]["outer"] = json!({
        "kind": "subsystem",
        "inputs": ["command"],
        "outputs": ["measurement"],
        "parameters": {},
        "initial_state": {},
        "graph": { "instances": { "a": instance("inner") }, "connections": [] },
        "bindings": {
            "inputs": { "command": [endpoint("a", "in")] },
            "outputs": { "measurement": endpoint("a", "out") }
        }
    });
    document["root"] = json!({
        "instances": { "a": instance("outer"), "b": instance("outer") },
        "connections": []
    });
    document
}

fn load_round_trip(json: Value) -> Document {
    let document = Document::from_json(&json.to_string()).unwrap();
    let serialized = document.to_json().unwrap();
    assert_eq!(serde_json::from_str::<Value>(&serialized).unwrap(), json);
    assert_eq!(Document::from_json(&serialized).unwrap(), document);
    document
}

fn assert_invalid(json: &Value, expected: &[&str]) {
    let error = Document::from_json(&json.to_string()).unwrap_err();
    let ModelError::InvalidModel(message) = error else {
        panic!("expected invalid model, got {error}");
    };
    for part in expected {
        assert!(message.contains(part), "{message:?} lacks {part:?}");
    }
}

#[test]
fn typed_round_trip_preserves_the_executable_graph_of_a_layout_document() {
    let fixture = include_str!("fixtures/native_pilot.json");
    let baseline = Document::from_json(fixture).unwrap();
    let mut arranged: Value = serde_json::from_str(fixture).unwrap();
    arranged["layout"] = json!({
        "root": {"plant": {"x": 256.5, "y": 164}},
        "subsystems": {"pi": {"integral": {"x": 52, "y": 63}}}
    });
    let document = Document::from_json(&arranged.to_string()).unwrap();
    assert_eq!(document.to_json().unwrap(), baseline.to_json().unwrap());
}

#[test]
fn round_trip_shared_definition_overrides_fan_out_and_feedback() {
    let mut json = leaf_document();
    json["definitions"]["leaf"]["kind"] = json!("built_in");
    json["definitions"]["leaf"]["operation"] = json!("integrate");
    json["definitions"]["leaf"]
        .as_object_mut()
        .unwrap()
        .remove("source");
    json["root"]["instances"]["a"]["parameters"]["gain"] = json!(3.25);
    json["root"]["instances"]["b"]["initial_state"]["q"] = json!(0.30000000000000004);

    let document = load_round_trip(json);
    assert_eq!(document.root.instances["a"].definition, "leaf");
    assert_eq!(document.root.instances["b"].definition, "leaf");
    assert_eq!(document.root.instances["a"].parameters["gain"], 3.25);
    assert_eq!(
        document.root.instances["b"].initial_state["q"],
        0.30000000000000004
    );
    assert_eq!(document.definitions["leaf"].initial_state["q"], 2.0);
    assert_eq!(
        document.root.connections[0].source,
        document.root.connections[1].source
    );
    assert_eq!(document.root.connections[2].destination.instance, "a");
}

#[test]
fn round_trip_nested_subsystems_and_embedded_equation() {
    let mut json = subsystem_document();
    json["definitions"]["inner"]["graph"]["connections"] = json!([]);
    json["definitions"]["inner"]["bindings"]["inputs"]["in"] =
        json!([endpoint("a", "spare"), endpoint("b", "u")]);

    let document = load_round_trip(json);
    assert_eq!(document.root.instances["a"].definition, "outer");
    assert_eq!(document.root.instances["b"].definition, "outer");
    let DefinitionKind::Subsystem { graph, bindings } = &document.definitions["inner"].kind else {
        panic!("expected subsystem");
    };
    assert_eq!(graph.instances["a"].definition, "leaf");
    assert_eq!(bindings.inputs["in"].len(), 2);
    assert_eq!(bindings.outputs["out"].port, "y");
    assert_eq!(
        document.definitions["leaf"].kind,
        DefinitionKind::Equation {
            source: "q' = u\ny = q".into()
        }
    );
}

#[test]
fn reject_invalid_connections_in_root_and_nested_graphs() {
    let cases = [
        (endpoint("a", "missing"), endpoint("b", "u"), "unknown port"),
        (endpoint("a", "y"), endpoint("b", "missing"), "unknown port"),
        (endpoint("a", "u"), endpoint("b", "u"), "expected an output"),
        (endpoint("a", "y"), endpoint("b", "y"), "expected an input"),
        (
            endpoint("a", "y"),
            endpoint("b", "u"),
            "already has a driver",
        ),
        (
            endpoint("missing", "y"),
            endpoint("b", "u"),
            "unknown instance",
        ),
    ];
    for nested in [false, true] {
        for (source, destination, reason) in &cases {
            let (mut json, pointer, context) = if nested {
                (
                    subsystem_document(),
                    "/definitions/inner/graph",
                    "subsystem \"inner\" graph",
                )
            } else {
                (leaf_document(), "/root", "root graph")
            };
            json.pointer_mut(pointer).unwrap()["connections"]
                .as_array_mut()
                .unwrap()
                .push(connection(source.clone(), destination.clone()));
            assert_invalid(
                &json,
                &[
                    context,
                    "connection 3",
                    reason,
                    source["port"].as_str().unwrap(),
                    destination["port"].as_str().unwrap(),
                ],
            );
        }
    }
}

#[test]
fn reject_invalid_subsystem_bindings_and_driver_conflicts() {
    let mut json = subsystem_document();
    json["definitions"]["inner"]["graph"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(connection(endpoint("b", "y"), endpoint("a", "spare")));
    assert_invalid(
        &json,
        &[
            "subsystem \"inner\" graph",
            "connection 3",
            "already has a driver",
        ],
    );

    let mut json = subsystem_document();
    json["definitions"]["inner"]["bindings"]["inputs"]["in"] =
        json!([endpoint("a", "u"), endpoint("a", "u")]);
    assert_invalid(
        &json,
        &[
            "subsystem \"inner\" graph",
            "exposed input \"in\"",
            "already has a driver",
        ],
    );

    let mut json = subsystem_document();
    json["definitions"]["inner"]["bindings"]["inputs"]["in"] = json!([endpoint("a", "y")]);
    assert_invalid(
        &json,
        &[
            "subsystem \"inner\" graph",
            "exposed input \"in\"",
            "expected an input",
        ],
    );

    let mut json = subsystem_document();
    json["definitions"]["inner"]["bindings"]["inputs"]["unknown"] = json!([]);
    assert_invalid(
        &json,
        &["subsystem \"inner\" graph", "undeclared exposed input"],
    );

    let mut json = subsystem_document();
    json["definitions"]["inner"]["bindings"]["outputs"]["out"] = endpoint("a", "spare");
    assert_invalid(
        &json,
        &[
            "subsystem \"inner\" graph",
            "exposed output \"out\"",
            "expected an output",
        ],
    );

    let mut json = subsystem_document();
    json["definitions"]["inner"]["bindings"]["outputs"] = json!({});
    assert_invalid(
        &json,
        &[
            "subsystem \"inner\" graph",
            "exposed output \"out\" has no binding",
        ],
    );

    let mut json = subsystem_document();
    json["definitions"]["inner"]["bindings"]["outputs"]["unknown"] = endpoint("a", "y");
    assert_invalid(
        &json,
        &["subsystem \"inner\" graph", "undeclared exposed output"],
    );
}

#[test]
fn reject_unsupported_version_before_reading_the_graph() {
    let version = FORMAT_VERSION + 2;
    let json = json!({ "version": version });
    assert!(matches!(
        Document::from_json(&json.to_string()),
        Err(ModelError::UnsupportedVersion(reported)) if reported == version
    ));
}

#[test]
fn reject_unknown_definitions_and_overrides_in_each_scope() {
    for (json, pointer, context) in [
        (leaf_document(), "/root/instances/a", "root graph"),
        (
            subsystem_document(),
            "/definitions/inner/graph/instances/a",
            "subsystem \"inner\" graph",
        ),
    ] {
        let mut unknown_definition = json.clone();
        unknown_definition.pointer_mut(pointer).unwrap()["definition"] = json!("missing");
        assert_invalid(
            &unknown_definition,
            &[context, "instance \"a\"", "unknown definition \"missing\""],
        );

        let mut unknown_parameter = json.clone();
        unknown_parameter.pointer_mut(pointer).unwrap()["parameters"]["missing"] = json!(1.0);
        assert_invalid(
            &unknown_parameter,
            &[context, "instance \"a\"", "undeclared parameter"],
        );

        let mut unknown_state = json;
        unknown_state.pointer_mut(pointer).unwrap()["initial_state"]["missing"] = json!(1.0);
        assert_invalid(
            &unknown_state,
            &[context, "instance \"a\"", "undeclared initial state"],
        );
    }
}

#[test]
fn reject_non_finite_values_when_saving() {
    let mut document = Document::from_json(&leaf_document().to_string()).unwrap();
    document
        .root
        .instances
        .get_mut("a")
        .unwrap()
        .parameters
        .insert("gain".into(), f64::NAN);
    assert!(matches!(
        document.to_json(),
        Err(ModelError::InvalidModel(message)) if message.contains("non-finite parameter")
    ));
}

#[test]
fn reject_unsupported_version_and_invalid_graph_when_saving() {
    let mut document = Document::from_json(&leaf_document().to_string()).unwrap();
    document.version = FORMAT_VERSION + 2;
    assert!(matches!(
        document.to_json(),
        Err(ModelError::UnsupportedVersion(version)) if version == FORMAT_VERSION + 2
    ));

    document.version = FORMAT_VERSION;
    document.root.connections[0].source.port = "missing".into();
    assert!(matches!(
        document.to_json(),
        Err(ModelError::InvalidModel(message))
            if message.contains("root graph, connection 0") && message.contains("unknown port")
    ));
}

#[test]
fn block_disable_header_follows_actual_placements_in_all_saved_graphs() {
    let mut model = subsystem_document();
    model["definitions"]["inner"]["graph"]["instances"]["a"]["disabled"] = json!("zero");
    model["version"] = json!(2);
    model["required_features"] = json!(["block_disable"]);
    let parsed = Document::from_json(&model.to_string()).unwrap();
    let saved: Value = serde_json::from_str(&parsed.to_json().unwrap()).unwrap();
    assert_eq!(saved["version"], 2);
    assert_eq!(saved["required_features"], json!(["block_disable"]));

    for tags in [
        json!(null),
        json!([]),
        json!(["block_disable", "block_disable"]),
        json!(["unknown"]),
        json!("block_disable"),
    ] {
        let mut malformed = model.clone();
        malformed["required_features"] = tags;
        assert!(Document::from_json(&malformed.to_string()).is_err());
    }
    for mode in [
        json!(null),
        json!(true),
        json!({"zero":null}),
        json!(["zero"]),
        json!("Zero"),
    ] {
        let mut malformed = model.clone();
        malformed["definitions"]["inner"]["graph"]["instances"]["a"]["disabled"] = mode;
        assert!(Document::from_json(&malformed.to_string()).is_err());
    }
    let mut malformed = model.clone();
    malformed["definitions"]["inner"]["graph"]["instances"]["a"] = json!(["gain", {}, {}, "zero"]);
    assert!(Document::from_json(&malformed.to_string())
        .unwrap_err()
        .to_string()
        .contains("named instance fields"));

    let mut malformed = model.clone();
    let inner = &mut malformed["definitions"]["inner"]["graph"];
    *inner = json!([inner["instances"], inner["connections"]]);
    malformed["version"] = json!(1);
    malformed
        .as_object_mut()
        .unwrap()
        .remove("required_features");
    assert!(Document::from_json(&malformed.to_string()).is_err());
    model["version"] = json!(1);
    model.as_object_mut().unwrap().remove("required_features");
    assert!(Document::from_json(&model.to_string()).is_err());

    let mut parsed = parsed;
    if let DefinitionKind::Subsystem { graph, .. } =
        &mut parsed.definitions.get_mut("inner").unwrap().kind
    {
        graph.instances.get_mut("a").unwrap().disabled = None;
    }
    let saved: Value = serde_json::from_str(&parsed.to_json().unwrap()).unwrap();
    assert_eq!(saved["version"], 1);
    assert!(saved.get("required_features").is_none());
}

#[test]
fn project_variable_features_match_actual_declarations_and_references() {
    let mut model: Value =
        serde_json::from_str(include_str!("fixtures/project_variables.json")).unwrap();
    let parsed = Document::from_json(&model.to_string()).unwrap();
    assert_eq!(parsed.project_variables["__proto__"], 11.0);
    model["root"]["instances"]["proto"]["disabled"] = json!("zero");
    model["required_features"] = json!(["block_disable", "project_variables"]);
    let parsed = Document::from_json(&model.to_string()).unwrap();
    let round_trip: Value = serde_json::from_str(&parsed.to_json().unwrap()).unwrap();
    assert_eq!(round_trip["required_features"], model["required_features"]);

    for features in [
        json!(["project_variables", "block_disable"]),
        json!(["project_variables"]),
        json!(["block_disable", "project_variables", "project_variables"]),
    ] {
        let mut bad = model.clone();
        bad["required_features"] = features;
        assert!(Document::from_json(&bad.to_string())
            .unwrap_err()
            .to_string()
            .contains("required_features"));
    }
    for refs in [
        json!(null),
        json!([]),
        json!({"gain":42}),
        json!({"gain":""}),
        json!({"gain":"unknown"}),
        json!({"missing":"gain/β[1]"}),
    ] {
        let mut bad = model.clone();
        bad["definitions"]["Shared"]["graph"]["instances"]["scale / β[1]"]["parameter_refs"] = refs;
        assert!(Document::from_json(&bad.to_string()).is_err());
    }
    let mut dual = model.clone();
    dual["definitions"]["Shared"]["graph"]["instances"]["scale / β[1]"]["parameters"]["gain"] =
        json!(2);
    dual["root"] = json!({"instances":{},"connections":[]});
    dual["required_features"] = json!(["project_variables"]);
    assert!(Document::from_json(&dual.to_string())
        .unwrap_err()
        .to_string()
        .contains("literal override and a reference"));
    let mut legacy = leaf_document();
    legacy["project_variables"] = json!({});
    legacy["root"]["instances"]["a"]["parameter_refs"] = json!({});
    let saved: Value = serde_json::from_str(
        &Document::from_json(&legacy.to_string())
            .unwrap()
            .to_json()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(saved["version"], 1);
    assert!(saved.get("project_variables").is_none());
    assert!(saved["root"]["instances"]["a"]
        .get("parameter_refs")
        .is_none());
}
