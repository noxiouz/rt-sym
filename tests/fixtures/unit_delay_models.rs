use rt_sym::Document;
use serde_json::{json, Value};

pub const FEEDBACK: &str = include_str!("unit_delay_feedback.json");
pub const DECAY: &str = include_str!("unit_delay_decay.json");

pub fn guarded_feedback() -> Document {
    let mut data: Value = serde_json::from_str(FEEDBACK).unwrap();
    data["definitions"]["guard"] = json!({
        "kind": "equation", "source": "v = 1 / (x + y - 3)",
        "inputs": ["x", "y"], "outputs": ["v"], "parameters": {}, "initial_state": {}
    });
    data["root"]["instances"]["guard"] = instance("guard");
    let wires = data["root"]["connections"].as_array_mut().unwrap();
    wires.push(wire(("plant", "y"), ("guard", "x")));
    wires.push(wire(("memory", "y"), ("guard", "y")));
    Document::from_json(&data.to_string()).unwrap()
}

pub fn mixed_feedback() -> Document {
    let mut data: Value = serde_json::from_str(FEEDBACK).unwrap();
    data["definitions"]["transport"] = json!({
        "kind": "built_in", "operation": "transport_delay", "inputs": ["u"], "outputs": ["y"],
        "parameters": {"delay": 1, "initial": -2}, "initial_state": {}
    });
    data["definitions"]["rate"] = json!({
        "kind": "built_in", "operation": "differentiator", "inputs": ["u"], "outputs": ["y"],
        "parameters": {}, "initial_state": {}
    });
    for id in ["transport", "rate"] {
        data["root"]["instances"][id] = instance(id);
        data["root"]["connections"]
            .as_array_mut()
            .unwrap()
            .push(wire(("memory", "y"), (id, "u")));
    }
    Document::from_json(&data.to_string()).unwrap()
}

pub fn instance(definition: &str) -> Value {
    json!({"definition": definition, "parameters": {}, "initial_state": {}})
}

pub fn wire(source: (&str, &str), destination: (&str, &str)) -> Value {
    json!({
        "source": {"instance": source.0, "port": source.1},
        "destination": {"instance": destination.0, "port": destination.1}
    })
}
