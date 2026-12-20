use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
#[cfg(unix)]
use std::{
    fs,
    os::unix::fs::{symlink, DirBuilderExt, FileTypeExt, MetadataExt},
    os::unix::net::{UnixListener, UnixStream},
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};

const TIMEOUT: Duration = Duration::from_secs(15);

struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

enum Endpoint {
    Tcp(SocketAddr),
    #[cfg(unix)]
    Unix(PathBuf),
}

struct Server {
    _process: Process,
    endpoint: Endpoint,
}

struct Credentials {
    path: String,
    controller: String,
    observer: String,
}

impl Server {
    fn launch() -> Self {
        let (process, lines) = launch_at(&["--listen", "127.0.0.1:0"], 1);
        Self {
            _process: process,
            endpoint: Endpoint::Tcp(tcp_endpoint(&lines[0])),
        }
    }

    fn request(
        &self,
        method: &str,
        path: &str,
        credential: Option<&str>,
        body: Option<Value>,
    ) -> (u16, Value) {
        self.request_json_text(
            method,
            path,
            credential,
            body.map(|value| value.to_string()).as_deref(),
        )
    }

    fn request_json_text(
        &self,
        method: &str,
        path: &str,
        credential: Option<&str>,
        body: Option<&str>,
    ) -> (u16, Value) {
        match &self.endpoint {
            Endpoint::Tcp(address) => {
                let stream = TcpStream::connect_timeout(address, TIMEOUT).unwrap();
                stream.set_read_timeout(Some(TIMEOUT)).unwrap();
                stream.set_write_timeout(Some(TIMEOUT)).unwrap();
                request(stream, &address.to_string(), method, path, credential, body)
            }
            #[cfg(unix)]
            Endpoint::Unix(pathname) => {
                let stream = UnixStream::connect(pathname).unwrap();
                stream.set_read_timeout(Some(TIMEOUT)).unwrap();
                stream.set_write_timeout(Some(TIMEOUT)).unwrap();
                request(stream, "localhost", method, path, credential, body)
            }
        }
    }

    fn create(&self, model: Value, step_size: f64) -> Credentials {
        self.create_request(json!({"model": model, "step_size": step_size}))
    }

    fn create_request(&self, request: Value) -> Credentials {
        let (status, body) = self.request("POST", "/v1/runs", None, Some(request));
        assert_eq!(status, 201);
        Self::credentials(&body)
    }

    fn credentials(body: &Value) -> Credentials {
        let controller = body["controller"].as_str().unwrap().to_owned();
        let observer = body["observer"].as_str().unwrap().to_owned();
        assert!(controller != observer);
        Credentials {
            path: format!("/v1/runs/{}", body["run_id"].as_u64().unwrap()),
            controller,
            observer,
        }
    }

    fn read(&self, credentials: &Credentials, resource: &str) -> Value {
        let (status, body) = self.request(
            "GET",
            &format!("{}/{}", credentials.path, resource),
            Some(&credentials.observer),
            None,
        );
        assert_eq!(status, 200, "{body}");
        body
    }

    fn control(
        &self,
        credentials: &Credentials,
        command: &str,
        body: Option<Value>,
        expected: u16,
    ) -> Value {
        let (status, body) = self.request(
            "POST",
            &format!("{}/{}", credentials.path, command),
            Some(&credentials.controller),
            body,
        );
        assert_eq!(status, expected, "{body}");
        body
    }

    fn wait_snapshot(&self, credentials: &Credentials, done: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let snapshot = self.read(credentials, "snapshot");
            if done(&snapshot) {
                return snapshot;
            }
            assert!(Instant::now() < deadline, "condition never met: {snapshot}");
            thread::sleep(Duration::from_millis(2));
        }
    }
}

fn launch_at(args: &[&str], count: usize) -> (Process, Vec<String>) {
    let mut process = spawn(args);
    let stdout = process.0.stdout.take().unwrap();
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let result = BufReader::new(stdout)
            .lines()
            .take(count)
            .collect::<Result<Vec<_>, _>>();
        let _ = send.send(result);
    });
    let endpoints = receive.recv_timeout(TIMEOUT).unwrap().unwrap();
    assert_eq!(
        endpoints.len(),
        count,
        "server did not print its bound endpoint(s)"
    );
    (process, endpoints)
}

fn spawn(args: &[&str]) -> Process {
    Process(
        Command::new(env!("CARGO_BIN_EXE_rt-sym-server"))
            .args(args)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    )
}

fn tcp_endpoint(endpoint: &str) -> SocketAddr {
    let address: SocketAddr = endpoint.strip_prefix("http://").unwrap().parse().unwrap();
    assert!(address.ip().is_loopback() && address.port() != 0);
    address
}

fn request(
    mut stream: impl Read + Write,
    host: &str,
    method: &str,
    path: &str,
    credential: Option<&str>,
    body: Option<&str>,
) -> (u16, Value) {
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n"
    )
    .unwrap();
    if let Some(credential) = credential {
        write!(stream, "Authorization: Bearer {credential}\r\n").unwrap();
    }
    if let Some(body) = body {
        write!(
            stream,
            "Content-Type: application/json\r\nContent-Length: {}\r\n",
            body.len()
        )
        .unwrap();
    }
    stream.write_all(b"\r\n").unwrap();
    if let Some(body) = body {
        stream.write_all(body.as_bytes()).unwrap();
    }
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (headers, body) = response.split_once("\r\n\r\n").unwrap();
    let status = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
    assert!(headers
        .to_ascii_lowercase()
        .contains("cache-control: no-store"));
    (
        status,
        serde_json::from_str(body)
            .unwrap_or_else(|_| panic!("expected JSON response, HTTP {status}")),
    )
}

fn integrator_model() -> Value {
    json!({
        "version": 1,
        "definitions": {
            "source": {
                "kind": "built_in", "operation": "constant", "inputs": [], "outputs": ["y"],
                "parameters": {"value": 2}, "initial_state": {}
            },
            "integrator": {
                "kind": "built_in", "operation": "integrator", "inputs": ["u"], "outputs": ["y"],
                "parameters": {}, "initial_state": {"x": 0}
            }
        },
        "root": {
            "instances": {
                "source.with.dot": {"definition": "source", "parameters": {}, "initial_state": {}},
                "integral": {"definition": "integrator", "parameters": {}, "initial_state": {}}
            },
            "connections": [{
                "source": {"instance": "source.with.dot", "port": "y"},
                "destination": {"instance": "integral", "port": "u"}
            }]
        }
    })
}

fn signal(snapshot: &Value, instance: &str) -> f64 {
    snapshot["signals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|signal| signal["instance"] == json!([instance]) && signal["member"] == "y")
        .unwrap()["value"]
        .as_f64()
        .unwrap()
}

#[test]
fn editor_serves_the_checked_in_dc_motor_model() {
    let server = Server::launch();
    let (status, model) = server.request("GET", "/editor/examples/dc-motor.json", None, None);
    assert_eq!(status, 200);
    let checked_in: Value =
        serde_json::from_str(include_str!("../examples/dc_motor.json")).unwrap();
    assert_eq!(model, checked_in);
}

#[test]
fn editor_phase_example_produces_the_oscillator_reference() {
    let server = Server::launch();
    let (status, model) = server.request("GET", "/editor/examples/phase-portrait.json", None, None);
    assert_eq!(status, 200);
    let checked_in: Value =
        serde_json::from_str(include_str!("../examples/phase_portrait.json")).unwrap();
    assert_eq!(model, checked_in);
    let run = server.create_request(json!({"model": model, "step_size": 0.03125, "solver": "rk4"}));
    server.control(&run, "start", Some(json!({"steps": 512})), 202);
    server.wait_snapshot(&run, |snapshot| snapshot["mode"] == "paused");
    let page = server.read(&run, "samples?index=32&limit=1");
    let sample = &page["samples"][0];
    assert_eq!(sample["index"], 32);
    assert_eq!(sample["time"], 1.0);
    let member = |name: &str| {
        sample["signals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|signal| signal["instance"] == json!(["Oscillator"]) && signal["member"] == name)
            .unwrap()["value"]
            .as_f64()
            .unwrap()
    };
    assert!((member("q") - 0.5757089567).abs() < 5e-8);
    assert!((member("v") + 0.7446736186).abs() < 5e-8);
}

#[test]
fn equation_functions_match_all_solvers_and_reject_paused_edits_atomically() {
    let server = Server::launch();
    let model: Value =
        serde_json::from_str(include_str!("fixtures/equation_functions.json")).unwrap();
    for solver in ["euler", "rk4", "dopri5"] {
        let mut request = json!({"model": model, "step_size": 0.5, "solver": solver});
        if solver == "dopri5" {
            request["adaptive"] = json!({"min_step":0.5,"max_step":0.5});
        }
        let run = server.create_request(request);
        let initial = server.read(&run, "snapshot");
        let trace = server.read(&run, "samples");
        let reading = |snapshot: &Value, instance: &str, member: &str| {
            snapshot["signals"]
                .as_array()
                .unwrap()
                .iter()
                .find(|signal| {
                    signal["instance"] == json!([instance]) && signal["member"] == member
                })
                .unwrap()["value"]
                .as_f64()
                .unwrap()
        };
        for id in ["left / β", "right #2"] {
            assert_eq!(reading(&initial, id, "y"), -4.0);
            assert!((reading(&initial, id, "peak") - 1.0).abs() < 1e-12);
        }
        for (member, value, diagnostic) in [
            ("radicand", -1, "sqrt: expected a nonnegative argument"),
            ("exponent", 1000, "exp: non-finite result"),
        ] {
            let result = server.control(
                &run,
                "parameter",
                Some(json!({"instance":["left / β"],"member":member,"value":value})),
                422,
            );
            let error = result["error"].as_str().unwrap();
            assert!(
                error.contains("left / β")
                    && error.contains("Real functions Ω")
                    && error.ends_with(diagnostic),
                "{error}"
            );
            assert_eq!(server.read(&run, "snapshot"), initial);
            assert_eq!(server.read(&run, "samples"), trace);
        }
        server.control(&run, "start", Some(json!({"steps":1})), 202);
        let accepted = server.wait_snapshot(&run, |snapshot| snapshot["mode"] == "paused");
        assert_eq!(accepted["time"], 0.5);
        assert_eq!(accepted["sample_count"], 2);
        for id in ["left / β", "right #2"] {
            assert!((reading(&accepted, id, "y") + 3.0).abs() < 1e-12);
            assert_eq!(reading(&accepted, id, "root"), 2.0);
        }
        assert!((reading(&accepted, "left / β", "growth") - std::f64::consts::E).abs() < 1e-12);
        assert_eq!(reading(&accepted, "right #2", "growth"), 1.0);
    }
}

#[test]
fn switch_trace_matches_all_server_solvers_and_comparison_relation_is_fixed() {
    let server = Server::launch();
    let model: Value = serde_json::from_str(include_str!("fixtures/logic_switch.json")).unwrap();
    for solver in ["euler", "rk4", "dopri5"] {
        let mut request = json!({"model":model,"step_size":0.25,"solver":solver});
        if solver == "dopri5" {
            request["adaptive"] = json!({"min_step":0.25,"max_step":0.25});
        }
        let run = server.create_request(request);
        let edit = json!({"instance":["Compare"],"member":"relation","value":5,"generation":0});
        let failure = server.control(&run, "parameter", Some(edit), 422);
        assert!(failure["error"]
            .as_str()
            .unwrap()
            .contains("fixed for this run"));
        server.control(&run, "start", Some(json!({"steps":3})), 202);
        let last = server.wait_snapshot(&run, |snapshot| snapshot["mode"] == "paused");
        assert_eq!(last["sample_count"], 4);
        let page = server.read(&run, "samples");
        for (row, (time, value)) in page["samples"].as_array().unwrap().iter().zip([
            (0.0, -3.0),
            (0.25, -3.0),
            (0.5, 7.0),
            (0.75, 7.0),
        ]) {
            assert_eq!(row["time"], time);
            assert_eq!(signal(row, "Choose"), value);
        }
    }
}

#[test]
fn direct_project_and_exposed_comparison_binding_values_are_frozen_at_compile_time() {
    let server = Server::launch();
    let mut model: Value =
        serde_json::from_str(include_str!("fixtures/logic_switch.json")).unwrap();
    model["version"] = json!(2);
    model["required_features"] = json!(["project_variables"]);
    model["project_variables"] = json!({"Mode / Ω":0});
    model["root"]["instances"]["Compare"]["parameter_refs"] = json!({"relation":"Mode / Ω"});
    let run = server.create(model.clone(), 0.25);
    let prior = server.read(&run, "snapshot");
    assert_eq!(signal(&prior, "Compare"), 1.0);
    let failure = server.control(
        &run,
        "project-variable",
        Some(json!({"name":"Mode / Ω","value":4,"generation":0})),
        422,
    );
    assert!(failure["error"]
        .as_str()
        .unwrap()
        .contains("compile-fixed parameter"));
    assert_eq!(server.read(&run, "snapshot"), prior);

    model.as_object_mut().unwrap().remove("project_variables");
    model["required_features"] = json!(["subsystem_parameters"]);
    model["definitions"]["bounded comparator"] = json!({
        "kind":"subsystem","inputs":["a","b"],"outputs":["y"],
        "parameters":{"mode":0},"initial_state":{},
        "graph":{"instances":{"inner / β":{"definition":"comparison","parameters":{},"initial_state":{}}},"connections":[]},
        "bindings":{"inputs":{"a":[{"instance":"inner / β","port":"a"}],"b":[{"instance":"inner / β","port":"b"}]},
            "outputs":{"y":{"instance":"inner / β","port":"y"}},
            "parameters":{"mode":[{"instance":"inner / β","member":"relation"}]}}
    });
    model["root"]["instances"]["Compare"] =
        json!({"definition":"bounded comparator","parameters":{},"initial_state":{}});
    let run = server.create(model, 0.25);
    let prior = server.read(&run, "snapshot");
    let failure = server.control(
        &run,
        "parameter",
        Some(json!({"instance":["Compare"],"member":"mode","value":4,"generation":0})),
        422,
    );
    assert!(failure["error"]
        .as_str()
        .unwrap()
        .contains("compile-fixed parameter"));
    assert_eq!(server.read(&run, "snapshot"), prior);
}

#[test]
fn function_error_at_a_fixed_trial_or_endpoint_keeps_the_last_simulation_sample() {
    let server = Server::launch();
    let model: Value =
        serde_json::from_str(include_str!("fixtures/equation_function_rollback.json")).unwrap();
    for (solver, expected_z) in [("euler", 0.125), ("rk4", (0.5 + 2.0_f64.sqrt()) / 24.0)] {
        let failed = server.create_request(json!({"model":model,"step_size":1.0,"solver":solver}));
        let trace = server.read(&failed, "samples");
        let before = server.read(&failed, "snapshot");
        server.control(&failed, "start", Some(json!({"steps":1})), 202);
        let after = server.wait_snapshot(&failed, |snapshot| snapshot["mode"] == "paused");
        let error = after["failure"].as_str().unwrap();
        assert!(
            error.contains("plant / β") && error.ends_with("sqrt: expected a nonnegative argument"),
            "{error}"
        );
        for field in ["time", "state", "signals", "sample_count"] {
            assert_eq!(after[field], before[field]);
        }
        assert_eq!(server.read(&failed, "samples"), trace);
        let short = server.create_request(json!({"model":model,"step_size":0.25,"solver":solver}));
        server.control(&short, "start", Some(json!({"steps":1})), 202);
        let accepted = server.wait_snapshot(&short, |snapshot| snapshot["mode"] == "paused");
        assert_eq!(accepted["time"], 0.25);
        assert_eq!(signal(&accepted, "plant / β"), 0.0);
        let state = accepted["state"].as_array().unwrap();
        assert_eq!(state[0]["member"], "x");
        assert_eq!(state[0]["value"], 0.25);
        assert_eq!(state[1]["member"], "z");
        assert!((state[1]["value"].as_f64().unwrap() - expected_z).abs() < 1e-12);
    }
}

#[test]
fn uploaded_layout_round_trips_without_affecting_accepted_samples() {
    let server = Server::launch();
    let model = integrator_model();
    let mut arranged = model.clone();
    arranged["layout"] = json!({"root": {"source.with.dot": {"x": 256.5, "y": 164}}});
    let with_layout = server.create(arranged.clone(), 0.01);
    let without_layout = server.create(model, 0.01);
    assert_eq!(server.read(&with_layout, "model"), arranged);
    for run in [&with_layout, &without_layout] {
        server.control(run, "start", Some(json!({"steps": 10})), 202);
        let finished = server.wait_snapshot(run, |snapshot| snapshot["mode"] == "paused");
        assert_eq!(finished["sample_count"], 11);
    }
    assert_eq!(
        server.read(&with_layout, "samples"),
        server.read(&without_layout, "samples")
    );
}

#[test]
fn check_diagram_compiles_without_startup_or_allocating_a_run() {
    let server = Server::launch();
    let path = "/v1/diagrams/check";
    let check = |model: &Value| server.request("POST", path, None, Some(json!({"model": model})));
    let mut pilot: Value =
        serde_json::from_str(include_str!("fixtures/native_pilot.json")).unwrap();
    pilot["definitions"]["scope"] = json!({
        "kind":"built_in","operation":"scope","inputs":["in1"],"outputs":[],"parameters":{},"initial_state":{}
    });
    pilot["root"]["instances"]["unwired scope"] =
        json!({"definition":"scope","parameters":{},"initial_state":{}});
    assert_eq!(check(&pilot), (200, json!({"valid": true})));
    let mut overflow = integrator_model();
    overflow["definitions"]["source"]["parameters"]["value"] = json!(1e308);
    overflow["definitions"]["integrator"] = json!({
        "kind":"built_in","operation":"gain","inputs":["u"],"outputs":["y"],
        "parameters":{"gain":2},"initial_state":{}
    });
    assert_eq!(check(&overflow), (200, json!({"valid": true})));
    let startup = server.request(
        "POST",
        "/v1/runs",
        None,
        Some(json!({"model":overflow,"step_size":0.001})),
    );
    assert_eq!(startup.0, 422);
    assert!(startup.1["error"].as_str().unwrap().contains("non-finite"));
    let first = server.create(pilot.clone(), 0.001);
    assert_eq!(first.path, "/v1/runs/1");
    let before = server.read(&first, "samples");
    assert_eq!(check(&pilot), (200, json!({"valid": true})));
    assert_eq!(server.read(&first, "samples"), before);
    let second = server.create(pilot, 0.001);
    assert_eq!(second.path, "/v1/runs/2");
}

#[test]
fn check_diagram_returns_existing_error_text_and_optional_port_diagnostic() {
    let server = Server::launch();
    let path = "/v1/diagrams/check";
    let check = |model: &Value| server.request("POST", path, None, Some(json!({"model": model})));
    let create_error = |model: &Value| {
        let (status, body) = server.request(
            "POST",
            "/v1/runs",
            None,
            Some(json!({"model":model,"step_size":0.001})),
        );
        assert_eq!(status, 422);
        body
    };
    let mut model = integrator_model();
    model["definitions"]["integrator"] = json!({
        "kind":"built_in","operation":"signed_sum","inputs":["u[1]"],"outputs":["y"],
        "parameters":{"u[1]":1},"initial_state":{}
    });
    model["root"]["connections"] = json!([]);
    let (status, body) = check(&model);
    assert_eq!(status, 422);
    let message = r#"unconnected required input ["integral"]."u[1]""#;
    assert_eq!(
        body,
        json!({
            "error":message,"diagnostic":{"kind":"missing_input",
                "target":{"path":["integral"],"side":"inputs","port":"u[1]"}}
        })
    );
    assert_eq!(create_error(&model), json!({"error":message}));
    model["root"]["connections"] = json!([{
        "source":{"instance":"integral","port":"y"},
        "destination":{"instance":"integral","port":"u[1]"}
    }]);
    let (status, body) = check(&model);
    assert_eq!(status, 422);
    assert_eq!(
        body["diagnostic"],
        json!({"kind":"instantaneous_cycle",
        "targets":[{"path":["integral"],"side":"outputs","port":"y"}]})
    );
    assert_eq!(create_error(&model), json!({"error":body["error"]}));
    model["root"]["connections"][0]["destination"]["port"] = json!("unknown");
    let invalid = check(&model);
    assert_eq!(invalid, (422, create_error(&model)));
    for request in [
        json!([model]),
        json!({"draft": model}),
        json!({"model": model, "step_size":1}),
    ] {
        assert_eq!(server.request("POST", path, None, Some(request)).0, 422);
    }
    assert_eq!(server.request("POST", path, None, None).0, 415);
    assert_eq!(server.request("GET", path, None, None).0, 405);
    assert_eq!(
        server
            .request_json_text("POST", path, None, Some(r#"{"model":"#))
            .0,
        400
    );
}

#[test]
fn validate_transfer_function_defaults_and_unexpanded_overrides_in_an_unfinished_draft() {
    let server = Server::launch();
    let path = "/v1/transfer-functions/validate";
    let validate = |model: &Value, definition| {
        server.request(
            "POST",
            path,
            None,
            Some(json!({"model": model, "definition": definition})),
        )
    };
    let mut model: Value =
        serde_json::from_str(include_str!("fixtures/transfer_function.json")).unwrap();
    model["root"] = json!({"instances": {}, "connections": []});
    assert_eq!(validate(&model, "filter"), (200, json!({"valid": true})));
    assert_eq!(validate(&model, "source").0, 422);
    assert_eq!(validate(&model, "missing").0, 422);
    model["definitions"]["branch"]["graph"]["instances"]["filter"]["parameters"] = json!({"a2": 0});
    let (status, error) = validate(&model, "filter");
    assert_eq!(status, 422);
    let message = error["error"].as_str().unwrap();
    assert!(message.contains(r#"subsystem "branch", instance "filter": effective"#));
    assert!(message.contains("leading denominator coefficient a2"));
    model["definitions"]["branch"]["graph"]["instances"]["filter"]["parameters"] = json!({"a2": 3});
    model["definitions"]["filter"]["parameters"]["a2"] = json!(0);
    let (status, error) = validate(&model, "filter");
    assert_eq!(status, 422);
    assert!(error["error"]
        .as_str()
        .unwrap()
        .contains("default transfer_function coefficients"));
    model["definitions"]["filter"]["parameters"]["a2"] = json!(2);
    assert_eq!(validate(&model, "filter"), (200, json!({"valid": true})));
    for body in [
        json!([model, "filter"]),
        json!({"model": model, "definition": 1}),
    ] {
        assert_eq!(server.request("POST", path, None, Some(body)).0, 422);
    }
}

#[test]
fn validate_equations_in_an_unfinished_draft_with_rust_diagnostics() {
    let server = Server::launch();
    let path = "/v1/equations/validate";
    let mut model = integrator_model();
    let id = "plant.with.dot";
    let definition = json!({
        "kind": "equation", "source": "q'=F\nq=q",
        "inputs": ["F"], "outputs": ["q"],
        "parameters": {"m": 1}, "initial_state": {"q": 0}
    });
    model["definitions"][id] = definition.clone();
    let validate = |model: &Value, name: &str| {
        server.request(
            "POST",
            path,
            None,
            Some(json!({"model": model, "definition": name})),
        )
    };
    assert_eq!(validate(&model, id), (200, json!({"valid": true})));
    model["root"]["instances"]["unwired"] =
        json!({"definition": id, "parameters": {}, "initial_state": {}});
    assert_eq!(validate(&model, id), (200, json!({"valid": true})));
    assert_eq!(
        server
            .request(
                "POST",
                "/v1/runs",
                None,
                Some(json!({"model": model, "step_size": 0.001}))
            )
            .0,
        422
    );
    let unknown = validate(&model, "missing");
    assert_eq!(unknown.0, 422);
    assert!(unknown.1["error"]
        .as_str()
        .unwrap()
        .contains("unknown definition \"missing\""));
    let non_equation = validate(&model, "source");
    assert_eq!(non_equation.0, 422);
    assert!(non_equation.1["error"]
        .as_str()
        .unwrap()
        .contains("is not an equation"));
    for body in [
        json!([]),
        json!({"model": model}),
        json!({"model": model, "definition": 5}),
    ] {
        let response = server.request("POST", path, None, Some(body));
        assert_eq!(response.0, 422);
        assert!(response.1["error"].is_string());
    }

    for (source, message) in [
        ("q'=F\nq=(", "line 2: column"),
        ("q'=F\nq=unknown", "unknown operand \"unknown\""),
        ("q'=F", "missing assignment for output \"q\""),
    ] {
        model["definitions"][id]["source"] = json!(source);
        let error = validate(&model, id);
        assert_eq!(error.0, 422);
        let output = error.1["error"].as_str().unwrap();
        assert!(
            output.contains("equation definition \"plant.with.dot\""),
            "{output}"
        );
        assert!(output.contains(message), "{output}");
    }
    model["definitions"][id] = definition;
    model["root"]["instances"]["unwired"]["parameters"] = json!({"m": 2});
    model["definitions"][id]["parameters"] = json!({});
    let override_error = validate(&model, id);
    assert_eq!(override_error.0, 422);
    let output = override_error.1["error"].as_str().unwrap();
    assert!(
        output.contains("root graph, instance \"unwired\""),
        "{output}"
    );
    assert!(output.contains("undeclared parameter \"m\""), "{output}");

    let first_run = server.create(integrator_model(), 0.001);
    assert_eq!(first_run.path, "/v1/runs/1");
}

#[test]
fn create_with_a_fixed_solver_and_report_it_in_observations() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["source"]["operation"] = json!("step");
    model["definitions"]["source"]["parameters"] = json!({"before": 0, "after": 1, "time": 0.5});
    for invalid in [
        json!(null),
        json!(0),
        json!(true),
        json!("RK4"),
        json!("other"),
        json!([]),
        json!({}),
        json!({"rk4": null}),
        json!({"euler": null}),
    ] {
        let (status, response) = server.request(
            "POST",
            "/v1/runs",
            None,
            Some(json!({
                "model": model, "step_size": 0.5, "solver": invalid
            })),
        );
        assert_eq!(status, 422, "{invalid}: {response}");
        assert!(response["error"].is_string());
    }

    let legacy = server.create(model.clone(), 0.5);
    let euler = server.create_request(json!({"model": model, "step_size": 0.5, "solver": "euler"}));
    let rk4 = server.create_request(json!({"model": model, "step_size": 0.5, "solver": "rk4"}));
    assert_eq!(server.read(&rk4, "model"), model);
    for (credentials, solver, expected) in [
        (&legacy, "euler", 0.),
        (&euler, "euler", 0.),
        (&rk4, "rk4", 1. / 12.),
    ] {
        let started = server.control(credentials, "start", Some(json!({"steps": 1})), 202);
        assert_eq!(started["solver"], solver);
        let finished = server.wait_snapshot(credentials, |snapshot| snapshot["mode"] == "paused");
        assert_eq!(finished["solver"], solver);
        assert_eq!(finished["sample_count"], 2);
        assert_eq!(finished["time"], 0.5);
        assert_eq!(signal(&finished, "source.with.dot"), 1.);
        let receipt = server.read(
            credentials,
            &format!(
                "batches/{}?run_scope={}",
                started["batch_id"],
                started["run_scope"].as_str().unwrap()
            ),
        );
        assert_eq!(receipt["status"], "completed");
        assert_eq!(receipt["endpoint"], finished);
        let (status, page) = server.request(
            "POST",
            &format!("{}/samples/query", credentials.path),
            Some(&credentials.observer),
            Some(json!({
                "signals": [{"instance": ["integral"], "member": "y"}],
            })),
        );
        assert_eq!(status, 200);
        assert_eq!(page["samples"][0]["time"], 0.);
        assert_eq!(page["samples"][1]["time"], 0.5);
        assert!((signal(&page["samples"][1], "integral") - expected).abs() < 1e-12);
    }
    assert_eq!(
        server.read(&legacy, "samples"),
        server.read(&euler, "samples")
    );
    assert_eq!(server.control(&rk4, "restart", None, 200)["solver"], "rk4");
}

#[test]
fn rk4_batch_failure_preserves_the_accepted_sample_until_retry() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["source"]["operation"] = json!("step");
    model["definitions"]["source"]["parameters"] = json!({"before": 0, "after": 6, "time": 1});
    model["definitions"]["integrator"] = json!({
        "kind": "equation", "source": "x'=u\ny=1/(x-1)", "inputs": ["u"], "outputs": ["y"],
        "parameters": {}, "initial_state": {"x": 0}
    });
    model["definitions"]["rate"] = json!({
        "kind": "built_in", "operation": "differentiator", "inputs": ["u"],
        "outputs": ["y"], "parameters": {}, "initial_state": {}
    });
    model["root"]["instances"]["a_rate"] =
        json!({"definition": "rate", "parameters": {}, "initial_state": {}});
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source": {"instance": "source.with.dot", "port": "y"},
            "destination": {"instance": "a_rate", "port": "u"}
        }));
    let run = server.create_request(json!({"model": model, "step_size": 1, "solver": "rk4"}));
    let initial = server.read(&run, "snapshot");
    let original_page = server.read(&run, "samples");
    let started = server.control(&run, "start", Some(json!({"steps": 1})), 202);
    let receipt = format!(
        "batches/{}?run_scope={}",
        started["batch_id"],
        started["run_scope"].as_str().unwrap()
    );
    let mut rejected = server.wait_snapshot(&run, |snapshot| snapshot["mode"] == "paused");
    assert!(rejected["failure"]
        .as_str()
        .unwrap()
        .contains("division by zero"));
    let failed_receipt = server.read(&run, &receipt);
    assert_eq!(failed_receipt["status"], "failed");
    assert_eq!(failed_receipt["failure"], rejected["failure"]);
    assert!(failed_receipt["endpoint"].is_null());
    rejected["failure"] = Value::Null;
    assert_eq!(rejected, initial);
    assert_eq!(server.read(&run, "samples"), original_page);

    server.control(
        &run,
        "parameter",
        Some(json!({
            "instance": ["source.with.dot"], "member": "after", "value": 3
        })),
        200,
    );
    server.control(&run, "start", Some(json!({"steps": 1})), 202);
    let recovered = server.wait_snapshot(&run, |snapshot| snapshot["mode"] == "paused");
    assert!(recovered["failure"].is_null());
    assert_eq!(recovered["solver"], "rk4");
    assert_eq!(recovered["generation"], 0);
    assert_eq!(recovered["time"], 1.);
    assert_eq!(signal(&recovered, "a_rate"), 3.);
    assert_eq!(signal(&recovered, "integral"), -2.);
    let page = server.read(&run, "samples");
    assert_eq!(page["samples"][0], original_page["samples"][0]);
    assert_eq!(page["samples"][1]["time"], 1.);
}

#[test]
fn query_samples_projects_exact_names_in_full_page_order() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["inner"] = json!({
        "kind": "subsystem", "inputs": ["input"], "outputs": ["position"],
        "parameters": {}, "initial_state": {},
        "graph": {
            "instances": {
                "integral": {"definition": "integrator", "parameters": {}, "initial_state": {}}
            },
            "connections": []
        },
        "bindings": {
            "inputs": {"input": [{"instance": "integral", "port": "u"}]},
            "outputs": {"position": {"instance": "integral", "port": "y"}}
        }
    });
    model["definitions"]["outer"] = json!({
        "kind": "subsystem", "inputs": ["input"], "outputs": ["result"],
        "parameters": {}, "initial_state": {},
        "graph": {
            "instances": {
                "inner.part": {"definition": "inner", "parameters": {}, "initial_state": {}}
            },
            "connections": []
        },
        "bindings": {
            "inputs": {"input": [{"instance": "inner.part", "port": "input"}]},
            "outputs": {"result": {"instance": "inner.part", "port": "position"}}
        }
    });
    model["root"] = json!({
        "instances": {
            "source.with.dot": {"definition": "source", "parameters": {}, "initial_state": {}},
            "second": {"definition": "source", "parameters": {"value": 3}, "initial_state": {}},
            "left/axis": {"definition": "outer", "parameters": {}, "initial_state": {}},
            "right": {"definition": "outer", "parameters": {}, "initial_state": {}}
        },
        "connections": [
            {"source": {"instance": "source.with.dot", "port": "y"},
             "destination": {"instance": "left/axis", "port": "input"}},
            {"source": {"instance": "second", "port": "y"},
             "destination": {"instance": "right", "port": "input"}}
        ]
    });
    let credentials = server.create(model, 0.125);
    let path = format!("{}/samples/query", credentials.path);
    server.control(&credentials, "start", Some(json!({"steps": 6})), 202);
    let endpoint = server.wait_snapshot(&credentials, |snapshot| snapshot["mode"] == "paused");
    assert_eq!(endpoint["sample_count"], 7);
    let leaf = json!({"instance": ["left/axis", "inner.part", "integral"], "member": "y"});
    let signals = [
        json!({"instance": ["right", "inner.part", "integral"], "member": "y"}),
        leaf.clone(),
        json!({"instance": ["left/axis", "inner.part"], "member": "position"}),
        json!({"instance": ["source.with.dot"], "member": "y"}),
        leaf,
    ];
    for (index, limit) in [(0, 3), (3, 3), (6, 3), (7, 3)] {
        let full = server.read(
            &credentials,
            &format!("samples?generation=0&index={index}&limit={limit}"),
        );
        for selection in [&signals[..], &[][..]] {
            let mut expected = full.clone();
            for sample in expected["samples"].as_array_mut().unwrap() {
                let values = sample["signals"].as_array_mut().unwrap();
                values.retain(|value| {
                    selection.iter().any(|signal| {
                        signal["instance"] == value["instance"]
                            && signal["member"] == value["member"]
                    })
                });
                assert_eq!(values.len(), if selection.is_empty() { 0 } else { 4 });
            }
            let body =
                json!({"generation": 0, "index": index, "limit": limit, "signals": selection});
            for token in [&credentials.controller, &credentials.observer] {
                let response = server.request("POST", &path, Some(token), Some(body.clone()));
                assert_eq!(response, (200, expected.clone()));
            }
        }
    }

    let unknown = json!({
        "index": 7, "signals": [{"instance": ["source", "with", "dot"], "member": "y"}]
    });
    for (body, status) in [
        (unknown.clone(), 400),
        (json!({"index": 8, "signals": []}), 400),
        (json!({"limit": 0, "signals": []}), 400),
        (json!({"limit": 513, "signals": []}), 400),
        (json!({"limit": 1}), 422),
        (json!([0, 0, 1, []]), 422),
        (json!({"signals": [[["source.with.dot"], "y"]]}), 422),
        (
            json!({"signals": [{"instance": "source.with.dot", "member": "y"}]}),
            422,
        ),
    ] {
        let response = server.request("POST", &path, Some(&credentials.observer), Some(body));
        assert_eq!(response.0, status);
        assert!(response.1["error"].is_string());
    }
    let unauthorized = server.request("POST", &path, Some("invalid"), Some(unknown));
    assert_eq!(unauthorized.0, 401);
    assert!(unauthorized.1["error"].is_string());
    assert_eq!(
        server
            .request(
                "POST",
                &format!("{}/pause", credentials.path),
                Some(&credentials.observer),
                None
            )
            .0,
        403
    );
}

#[test]
fn observer_joins_an_advancing_run_and_reads_the_paused_boundary() {
    let server = Server::launch();
    let model = integrator_model();
    let credentials = server.create(model.clone(), 0.001);
    assert_eq!(server.read(&credentials, "model"), model);
    let start = server.control(&credentials, "start", Some(json!({"steps": 10000})), 202);
    assert_eq!(start["mode"], "running");
    assert_eq!(start["time"], 0.);

    let attached = server.wait_snapshot(&credentials, |snapshot| {
        snapshot["time"].as_f64().unwrap() > 0.
    });
    assert_eq!(attached["mode"], "running");
    let index = attached["sample_count"].as_u64().unwrap();
    let later = server.wait_snapshot(&credentials, |snapshot| {
        snapshot["sample_count"].as_u64().unwrap() > index
    });
    assert_eq!(later["mode"], "running");
    let page = server.read(
        &credentials,
        &format!("samples?generation=0&index={index}&limit=1"),
    );
    assert_eq!(page["samples"][0]["index"], index);
    assert!(page["samples"][0]["time"].as_f64().unwrap() > attached["time"].as_f64().unwrap());

    let denied = server.request(
        "POST",
        &format!("{}/pause", credentials.path),
        Some(&credentials.observer),
        None,
    );
    assert_eq!(denied.0, 403);
    assert_eq!(server.read(&credentials, "snapshot")["mode"], "running");
    let paused = server.control(&credentials, "pause", None, 200);
    assert_eq!(paused["mode"], "paused");
    assert_eq!(paused["remaining_steps"], 0);
    assert_eq!(server.read(&credentials, "snapshot"), paused);

    let edited = server.control(
        &credentials,
        "parameter",
        Some(json!({"instance": ["source.with.dot"], "member": "value", "value": 4})),
        200,
    );
    assert_eq!(edited["time"], paused["time"]);
    assert_eq!(edited["state"], paused["state"]);
    assert_eq!(signal(&edited, "source.with.dot"), 4.);
    let paused_index = paused["sample_count"].as_u64().unwrap() - 1;
    let stored = server.read(
        &credentials,
        &format!("samples?generation=0&index={paused_index}&limit=1"),
    );
    assert_eq!(signal(&stored["samples"][0], "source.with.dot"), 2.);
    assert_eq!(server.read(&credentials, "model"), model);

    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    let continued = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    assert_eq!(
        continued["sample_count"].as_u64().unwrap(),
        paused_index + 2
    );
    assert!(continued["time"].as_f64().unwrap() > paused["time"].as_f64().unwrap());
    let actual_delta = continued["time"].as_f64().unwrap() - paused["time"].as_f64().unwrap();
    assert!(
        (signal(&continued, "integral") - signal(&paused, "integral") - 4. * actual_delta).abs()
            < 1e-12
    );
    let restart = server.control(&credentials, "restart", None, 200);
    assert_eq!(restart["time"], 0.);
    assert_eq!(restart["generation"], 1);
    assert_eq!(restart["mode"], "paused");
    assert_eq!(signal(&restart, "source.with.dot"), 4.);
    let reset = server.read(
        &credentials,
        &format!("samples?generation=0&index={}&limit=1", paused_index + 2),
    );
    assert_eq!(reset["generation"], 1);
    assert_eq!(reset["reset"], true);
    assert_eq!(reset["next_index"], 1);
    assert_eq!(reset["samples"][0]["index"], 0);
    assert_eq!(reset["samples"][0]["time"], 0.);
}

#[test]
fn retrieve_the_exact_3000th_step_after_server_driven_completion() {
    let server = Server::launch();
    let credentials = server.create(integrator_model(), 0.001);
    server.control(&credentials, "start", Some(json!({"steps": 3000})), 202);
    let last = server.wait_snapshot(&credentials, |snapshot| snapshot["mode"] == "paused");
    assert_eq!(last["sample_count"], 3001);
    assert!(last["failure"].is_null());
    let page = server.read(&credentials, "samples?generation=0&index=2999&limit=2");
    assert_eq!(page["reset"], false);
    assert_eq!(page["next_index"], 3001);
    let sample = &page["samples"][1];
    assert_eq!(sample["index"], 3000);
    assert!((sample["time"].as_f64().unwrap() - 3.).abs() < 1e-12);
    assert!((signal(sample, "integral") - 6.).abs() < 1e-6);
    assert_eq!(sample["time"], last["time"]);
    let empty = server.read(&credentials, "samples?generation=0&index=3001");
    assert_eq!(empty["next_index"], 3001);
    assert_eq!(empty["samples"], json!([]));
}

#[test]
fn reject_cross_run_credentials_and_invalid_commands() {
    let server = Server::launch();
    let mut unsupported = integrator_model();
    unsupported["version"] = json!(3);
    let rejected = server.request(
        "POST",
        "/v1/runs",
        None,
        Some(json!({"model": unsupported, "step_size": 0.001})),
    );
    assert_eq!(rejected.0, 422);
    assert!(rejected.1["error"]
        .as_str()
        .unwrap()
        .contains("unsupported model format version 3"));
    let first = server.create(integrator_model(), 0.001);
    let second = server.create(integrator_model(), 0.001);
    let path = format!("{}/snapshot", first.path);
    assert_eq!(server.request("GET", &path, None, None).0, 401);
    assert_eq!(
        server
            .request("GET", &path, Some(&second.controller), None)
            .0,
        401
    );
    assert_eq!(
        server.request("GET", &path, Some(&second.observer), None).0,
        401
    );

    let initial = server.read(&first, "snapshot");
    for (command, body) in [
        ("start", Some(json!({"steps": 1}))),
        (
            "parameter",
            Some(json!({"instance": ["source.with.dot"], "member": "value", "value": 4})),
        ),
        ("restart", None),
    ] {
        let denied = server.request(
            "POST",
            &format!("{}/{command}", first.path),
            Some(&first.observer),
            body,
        );
        assert_eq!(denied.0, 403);
    }
    server.control(&first, "start", Some(json!({"steps": 0})), 400);
    server.control(&first, "start", Some(json!({"steps": 10001})), 400);
    server.control(
        &first,
        "parameter",
        Some(json!({"instance": ["source.with.dot"], "member": "missing", "value": 4})),
        422,
    );
    assert_eq!(server.read(&first, "snapshot"), initial);
}

#[test]
fn expose_step_failure_and_preserve_the_last_accepted_boundary() {
    let server = Server::launch();
    let model = json!({
        "version": 1,
        "definitions": {
            "guard": {
                "kind": "equation", "source": "x' = rate/x\ny = 1/(x-offset)",
                "inputs": [], "outputs": ["y"], "parameters": {"rate": -1, "offset": 0}, "initial_state": {"x": 1}
            },
            "step": {
                "kind": "built_in", "operation": "step", "inputs": [], "outputs": ["y"],
                "parameters": {"before": 0, "after": 1, "time": 1}, "initial_state": {}
            },
            "differentiate": {
                "kind": "built_in", "operation": "differentiator", "inputs": ["u"], "outputs": ["y"],
                "parameters": {}, "initial_state": {}
            }
        },
        "root": {
            "instances": {
                "guard": {"definition": "guard", "parameters": {}, "initial_state": {}},
                "a_rate": {"definition": "differentiate", "parameters": {}, "initial_state": {}},
                "a_step": {"definition": "step", "parameters": {}, "initial_state": {}}
            },
            "connections": [{
                "source": {"instance": "a_step", "port": "y"},
                "destination": {"instance": "a_rate", "port": "u"}
            }]
        }
    });
    let credentials = server.create(model, 1.);
    server.control(&credentials, "start", Some(json!({"steps": 2})), 202);
    let failed = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    assert_eq!(failed["sample_count"], 1);
    assert_eq!(failed["time"], 0.);
    assert_eq!(
        failed["state"],
        json!([{"instance":["guard"],"member":"x","value":1.}])
    );
    assert_eq!(failed["remaining_steps"], 0);
    assert_eq!(signal(&failed, "a_rate"), 0.);
    assert!(failed["failure"]
        .as_str()
        .unwrap()
        .contains("output [\"guard\"].\"y\": equation definition \"guard\", line 2, output \"y\": division by zero"));
    server.control(
        &credentials,
        "parameter",
        Some(json!({"instance": ["guard"], "member": "rate", "value": 1})),
        200,
    );
    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    let recovered = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    assert_eq!(recovered["time"], 1.);
    assert_eq!(recovered["sample_count"], 2);
    assert!(recovered["failure"].is_null());
    assert_eq!(signal(&recovered, "a_rate"), 1.);
    let page = server.read(&credentials, "samples?generation=0");
    assert_eq!(signal(&page["samples"][0], "a_rate"), 0.);
    assert_eq!(signal(&page["samples"][1], "a_rate"), 1.);

    for (offset, status) in [(2, 422), (1, 200)] {
        server.control(
            &credentials,
            "parameter",
            Some(json!({"instance": ["guard"], "member": "offset", "value": offset})),
            status,
        );
        let live = server.read(&credentials, "snapshot");
        assert_eq!(signal(&live, "guard"), if status == 422 { 0.5 } else { 1. });
        assert_eq!(signal(&live, "a_rate"), 1.);
    }
    let before_restart = server.read(&credentials, "snapshot");
    server.control(&credentials, "restart", None, 422);
    assert_eq!(server.read(&credentials, "snapshot"), before_restart);
    assert_eq!(server.read(&credentials, "samples?generation=0"), page);
    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    let continued = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    assert_eq!(continued["generation"], 0);
    assert_eq!(continued["sample_count"], 3);
    assert_eq!(signal(&continued, "a_rate"), 0.);

    server.control(
        &credentials,
        "parameter",
        Some(json!({"instance": ["guard"], "member": "offset", "value": 0})),
        200,
    );
    let restarted = server.control(&credentials, "restart", None, 200);
    assert_eq!(restarted["generation"], 1);
    assert_eq!(signal(&restarted, "a_rate"), 0.);
    let reset = server.read(&credentials, "samples?generation=0&index=3");
    assert_eq!(reset["reset"], true);
    assert_eq!(reset["samples"][0]["time"], 0.);
    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    let continued = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    assert_eq!(continued["generation"], 1);
    assert_eq!(signal(&continued, "a_rate"), 1.);
}

#[test]
fn restart_fences_an_active_worker_and_resets_the_observer_cursor() {
    let server = Server::launch();
    let credentials = server.create(integrator_model(), 0.001);
    server.control(&credentials, "start", Some(json!({"steps": 10000})), 202);
    let active = server.wait_snapshot(&credentials, |snapshot| {
        snapshot["time"].as_f64().unwrap() > 0.
    });
    assert_eq!(active["mode"], "running");
    let old_index = active["sample_count"].as_u64().unwrap();

    let restarted = server.control(&credentials, "restart", None, 200);
    assert_eq!(restarted["generation"], 1);
    assert_eq!(restarted["time"], 0.);
    assert_eq!(restarted["mode"], "paused");
    assert_eq!(restarted["remaining_steps"], 0);
    assert_eq!(restarted["sample_count"], 1);

    let reset = server.read(
        &credentials,
        &format!("samples?generation=0&index={old_index}"),
    );
    assert_eq!(reset["generation"], 1);
    assert_eq!(reset["reset"], true);
    assert_eq!(reset["next_index"], 1);
    assert_eq!(reset["samples"].as_array().unwrap().len(), 1);
    assert_eq!(reset["samples"][0]["index"], 0);
    assert_eq!(reset["samples"][0]["time"], 0.);
    thread::sleep(Duration::from_millis(20));
    assert_eq!(server.read(&credentials, "snapshot"), restarted);

    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    let resumed = server.wait_snapshot(&credentials, |snapshot| snapshot["mode"] == "paused");
    assert_eq!(resumed["generation"], 1);
    assert_eq!(resumed["time"], 0.001);
    assert_eq!(resumed["sample_count"], 2);
}

#[test]
fn expose_qualified_states_for_independent_nested_instances_and_hidden_equations() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["hidden"] = json!({
        "kind": "equation", "source": "z'=2",
        "inputs": [], "outputs": [], "initial_state": {"z": 7}, "parameters": {}
    });
    model["definitions"]["wrapper"] = json!({
        "kind": "subsystem", "inputs": ["u"], "outputs": ["y"],
        "initial_state": {}, "parameters": {},
        "graph": {
            "instances": {
                "nested.integral": {"definition":"integrator","parameters":{},"initial_state":{"x":3}},
                "hidden": {"definition":"hidden","parameters":{},"initial_state":{}}
            },
            "connections": []
        },
        "bindings": {
            "inputs": {"u": [{"instance":"nested.integral","port":"u"}]},
            "outputs": {"y": {"instance":"nested.integral","port":"y"}}
        }
    });
    model["root"] = json!({
        "instances": {
            "left": {"definition": "wrapper", "parameters": {}, "initial_state": {}},
            "right": {"definition": "wrapper", "parameters": {}, "initial_state": {}},
            "one": {"definition": "source", "parameters": {"value":1}, "initial_state": {}},
            "two": {"definition": "source", "parameters": {}, "initial_state": {}}
        },
        "connections": [
            {"source":{"instance":"one","port":"y"},"destination":{"instance":"left","port":"u"}},
            {"source":{"instance":"two","port":"y"},"destination":{"instance":"right","port":"u"}}
        ]
    });
    let credentials = server.create(model, 0.5);
    let initial = server.read(&credentials, "snapshot");
    assert_eq!(
        initial["state"],
        json!([
            {"instance":["left","hidden"],"member":"z","value":7.},
            {"instance":["left","nested.integral"],"member":"x","value":3.},
            {"instance":["right","hidden"],"member":"z","value":7.},
            {"instance":["right","nested.integral"],"member":"x","value":3.}
        ])
    );
    assert!(!initial["signals"]
        .as_array()
        .unwrap()
        .iter()
        .any(|signal| signal["instance"] == json!(["left", "hidden"])));
    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    let stepped = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    assert_eq!(
        stepped["state"],
        json!([
            {"instance":["left","hidden"],"member":"z","value":8.},
            {"instance":["left","nested.integral"],"member":"x","value":3.5},
            {"instance":["right","hidden"],"member":"z","value":8.},
            {"instance":["right","nested.integral"],"member":"x","value":4.}
        ])
    );
}

#[test]
fn failed_http_restart_leaves_the_active_batch_and_generation_intact() {
    let server = Server::launch();
    let model = json!({
        "version": 1,
        "definitions": {
            "guard": {
                "kind": "equation", "source": "x'=1\ny=1/(x-offset)",
                "inputs": [], "outputs": ["y"], "parameters": {"offset": 0}, "initial_state": {"x": 1}
            }
        },
        "root": {
            "instances": {"guard": {"definition": "guard", "parameters": {}, "initial_state": {}}},
            "connections": []
        }
    });
    let credentials = server.create(model, 1.);
    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    server.control(
        &credentials,
        "parameter",
        Some(json!({"instance": ["guard"], "member": "offset", "value": 1})),
        200,
    );
    let started = server.control(&credentials, "start", Some(json!({"steps": 10000})), 202);
    let scope = started["run_scope"].as_str().unwrap();
    let batch = format!("batches/{}?run_scope={scope}", started["batch_id"]);
    let active = server.wait_snapshot(&credentials, |snapshot| {
        snapshot["time"].as_f64().unwrap() > 1.
    });
    assert_eq!(active["mode"], "running");
    let failure = server.control(&credentials, "restart", None, 422);
    assert!(failure["error"]
        .as_str()
        .unwrap()
        .contains("division by zero"));
    let continued = server.wait_snapshot(&credentials, |snapshot| {
        snapshot["time"].as_f64().unwrap() > active["time"].as_f64().unwrap()
    });
    assert_eq!(continued["mode"], "running");
    assert_eq!(continued["generation"], 0);
    assert_eq!(server.read(&credentials, &batch)["status"], "active");
    let first_sample = server.read(&credentials, "samples?generation=0&index=0&limit=1");
    assert_eq!(first_sample["samples"][0]["time"], 0.);
    server.control(&credentials, "pause", None, 200);
    assert_eq!(server.read(&credentials, &batch)["status"], "interrupted");
}

#[test]
fn completed_batch_receipt_keeps_accepted_values_and_is_superseded_by_restart() {
    let server = Server::launch();
    let credentials = server.create(integrator_model(), 0.5);
    let started = server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    let id = started["batch_id"].as_u64().unwrap();
    let scope = started["run_scope"].as_str().unwrap();
    assert!(scope != credentials.controller && scope != credentials.observer);
    let batch = format!("batches/{id}?run_scope={scope}");
    let completed = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
    let wrong_run = server.request(
        "GET",
        &format!("{}/batches/{id}?run_scope=wrong", credentials.path),
        Some(&credentials.observer),
        None,
    );
    assert_eq!(wrong_run.0, 409);
    let no_scope = server.request(
        "GET",
        &format!("{}/batches/{id}", credentials.path),
        Some(&credentials.observer),
        None,
    );
    assert_eq!(no_scope.0, 400);
    let receipt = server.read(&credentials, &batch);
    assert_eq!(receipt["status"], "completed");
    assert_eq!(receipt["endpoint"], completed);
    assert_eq!(
        server
            .request("GET", &format!("{}/{batch}", credentials.path), None, None)
            .0,
        401
    );
    let live = server.control(
        &credentials,
        "parameter",
        Some(json!({"instance": ["source.with.dot"], "member": "value", "value": 4})),
        200,
    );
    assert_eq!(signal(&live, "source.with.dot"), 4.);
    assert_eq!(signal(&receipt["endpoint"], "source.with.dot"), 2.);
    assert_eq!(server.read(&credentials, &batch), receipt);
    server.control(&credentials, "restart", None, 200);
    let now = server.read(&credentials, &batch);
    assert_eq!(now["status"], "superseded");
    assert!(now["endpoint"].is_null());
    let started = server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    assert_eq!(started["batch_id"], id + 1);
}

#[cfg(unix)]
mod unix_transport {
    use super::*;

    struct SocketDirectory(PathBuf);

    impl SocketDirectory {
        fn new() -> Self {
            static NEXT_DIRECTORY: AtomicUsize = AtomicUsize::new(0);
            loop {
                let count = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
                let path =
                    std::env::temp_dir().join(format!("rt-sym-{}-{count}", std::process::id()));
                match fs::DirBuilder::new().mode(0o700).create(&path) {
                    Ok(()) => return Self(path),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(error) => panic!("could not create socket test directory: {error}"),
                }
            }
        }

        fn socket(&self) -> PathBuf {
            self.0.join("server.sock")
        }
    }

    impl Drop for SocketDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn wait_for_exit(process: &mut Process) -> std::process::ExitStatus {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            if let Some(status) = process.0.try_wait().unwrap() {
                return status;
            }
            assert!(Instant::now() < deadline, "server did not exit");
            thread::sleep(Duration::from_millis(2));
        }
    }

    fn signal_shutdown(process: &mut Process, signal: &str) {
        assert!(Command::new("kill")
            .args([signal, &process.0.id().to_string()])
            .status()
            .unwrap()
            .success());
        assert!(wait_for_exit(process).success());
    }

    fn assert_failed_start(args: &[&str]) {
        let mut process = spawn(args);
        assert!(!wait_for_exit(&mut process).success());
        let mut stdout = String::new();
        process
            .0
            .stdout
            .take()
            .unwrap()
            .read_to_string(&mut stdout)
            .unwrap();
        assert!(
            stdout.is_empty(),
            "published readiness before all listeners bound"
        );
    }

    #[test]
    fn unix_only_serves_http_and_removes_its_socket_after_sigterm() {
        let directory = SocketDirectory::new();
        let socket = directory.socket();
        let pathname = socket.to_str().unwrap();
        let (process, endpoints) = launch_at(&["--unix-socket", pathname], 1);
        assert_eq!(endpoints, [format!("unix:{pathname}")]);
        let mut server = Server {
            _process: process,
            endpoint: Endpoint::Unix(socket.clone()),
        };

        let credentials = server.create(integrator_model(), 0.5);
        server.control(&credentials, "start", Some(json!({"steps": 2})), 202);
        let ended = server.wait_snapshot(&credentials, |snapshot| snapshot["mode"] == "paused");
        assert_eq!(ended["time"], 1.);
        assert_eq!(signal(&ended, "integral"), 2.);
        let page = server.read(&credentials, "samples?generation=0&index=2&limit=1");
        assert_eq!(signal(&page["samples"][0], "integral"), 2.);

        signal_shutdown(&mut server._process, "-TERM");
        assert!(fs::symlink_metadata(&socket).is_err());
    }

    #[test]
    fn dual_listeners_share_models_runs_and_permissions() {
        let directory = SocketDirectory::new();
        let socket = directory.socket();
        let pathname = socket.to_str().unwrap();
        let (process, endpoints) =
            launch_at(&["--unix-socket", pathname, "--listen", "127.0.0.1:0"], 2);
        assert_eq!(endpoints[1], format!("unix:{pathname}"));
        let mut server = Server {
            _process: process,
            endpoint: Endpoint::Unix(socket.clone()),
        };
        let model = integrator_model();
        let credentials = server.create(model.clone(), 0.25);
        server.control(&credentials, "start", Some(json!({"steps": 2})), 202);

        server.endpoint = Endpoint::Tcp(tcp_endpoint(&endpoints[0]));
        assert_eq!(server.read(&credentials, "model"), model);
        let snapshot = server.wait_snapshot(&credentials, |value| value["mode"] == "paused");
        assert_eq!(snapshot["time"], 0.5);
        assert_eq!(signal(&snapshot, "integral"), 1.);
        assert_eq!(
            server
                .request(
                    "POST",
                    &format!("{}/restart", credentials.path),
                    Some(&credentials.observer),
                    None
                )
                .0,
            403
        );
        assert_eq!(server.read(&credentials, "snapshot"), snapshot);
        signal_shutdown(&mut server._process, "-INT");
        assert!(fs::symlink_metadata(&socket).is_err());
    }

    #[test]
    fn refuse_files_symlinks_and_active_or_stale_sockets() {
        let directory = SocketDirectory::new();
        let socket = directory.socket();
        let pathname = socket.to_str().unwrap();
        let args = ["--unix-socket", pathname];
        fs::write(&socket, "keep me").unwrap();
        assert_failed_start(&args);
        assert_eq!(fs::read_to_string(&socket).unwrap(), "keep me");
        fs::remove_file(&socket).unwrap();

        let target = directory.0.join("missing");
        symlink(&target, &socket).unwrap();
        assert_failed_start(&args);
        assert_eq!(fs::read_link(&socket).unwrap(), target);
        fs::remove_file(&socket).unwrap();

        let listener = UnixListener::bind(&socket).unwrap();
        let original = fs::symlink_metadata(&socket).unwrap();
        assert_failed_start(&args);
        assert_eq!(fs::symlink_metadata(&socket).unwrap().ino(), original.ino());
        UnixStream::connect(&socket).unwrap();
        drop(listener);
        assert_failed_start(&args);
        let stale = fs::symlink_metadata(&socket).unwrap();
        assert!(stale.file_type().is_socket());
        assert_eq!(stale.ino(), original.ino());
    }

    #[test]
    fn clean_up_partial_startup_and_leave_a_replacement_socket_intact() {
        let directory = SocketDirectory::new();
        let socket = directory.socket();
        let pathname = socket.to_str().unwrap();
        let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        assert_failed_start(&[
            "--unix-socket",
            pathname,
            "--listen",
            &tcp.local_addr().unwrap().to_string(),
        ]);
        assert!(fs::symlink_metadata(&socket).is_err());

        let (mut process, endpoints) = launch_at(&["--unix-socket", pathname], 1);
        assert_eq!(endpoints, [format!("unix:{pathname}")]);
        fs::rename(&socket, directory.0.join("original.sock")).unwrap();
        let _replacement = UnixListener::bind(&socket).unwrap();
        let inode = fs::symlink_metadata(&socket).unwrap().ino();
        signal_shutdown(&mut process, "-TERM");
        let entry = fs::symlink_metadata(&socket).unwrap();
        assert!(entry.file_type().is_socket());
        assert_eq!(entry.ino(), inode);
    }
}

#[test]
fn owner_freezes_during_a_batch_and_acknowledges_the_exact_accepted_boundary() {
    let server = Server::launch();
    let run = server.create_request(json!({
        "model": integrator_model(), "solver": "rk4", "step_size": 0.25
    }));
    let freeze = |path, frozen, generation| {
        json!({
            "instance": [path], "frozen": frozen, "generation": generation
        })
    };
    let hold = freeze("integral", true, 0);
    let (status, _) = server.request(
        "POST",
        &format!("{}/freeze", run.path),
        Some(&run.observer),
        Some(hold.clone()),
    );
    assert_eq!(status, 403);
    assert!(
        server.control(&run, "freeze", Some(freeze("source", true, 0)), 422)["error"]
            .as_str()
            .unwrap()
            .contains("no executable block")
    );
    assert!(
        server.control(&run, "freeze", Some(freeze("integral", true, 1)), 409)["error"]
            .as_str()
            .unwrap()
            .contains("generation changed")
    );
    for malformed in [
        json!([["integral"], true, 0]),
        json!({"instance":"integral","frozen":true,"generation":0}),
        json!({"instance":["integral"],"frozen":1,"generation":0}),
    ] {
        server.control(&run, "freeze", Some(malformed), 422);
    }

    let started = server.control(&run, "start", Some(json!({"steps":10000})), 202);
    let held = server.control(&run, "freeze", Some(hold), 200);
    assert_eq!(held["mode"], "running");
    assert_eq!(held["generation"], 0);
    assert_eq!(held["frozen_paths"], json!([["integral"]]));
    let count = held["sample_count"].as_u64().unwrap();
    assert_eq!(held["remaining_steps"].as_u64().unwrap() + count, 10001);
    let observed = server.read(&run, "snapshot");
    assert_eq!(observed["frozen_paths"], held["frozen_paths"]);
    let finished = server.wait_snapshot(&run, |snapshot| snapshot["mode"] == "paused");
    assert_eq!(finished["sample_count"], 10001);
    assert_eq!(signal(&finished, "integral"), signal(&held, "integral"));
    let receipt = server.read(
        &run,
        &format!(
            "batches/{}?run_scope={}",
            started["batch_id"],
            started["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(receipt["status"], "completed");
    assert_eq!(receipt["endpoint"], finished);

    let (status,page) = server.request("POST",&format!("{}/samples/query",run.path),Some(&run.observer),
        Some(json!({"index":count-1,"limit":2,"generation":0,"signals":[{"instance":["integral"],"member":"y"}]})));
    assert_eq!(status, 200);
    assert_eq!(page["samples"][0]["time"], held["time"]);
    assert_eq!(
        signal(&page["samples"][0], "integral"),
        signal(&held, "integral")
    );
    assert_eq!(
        signal(&page["samples"][1], "integral"),
        signal(&held, "integral")
    );

    assert_eq!(
        server.control(&run, "freeze", Some(freeze("integral", true, 0)), 200),
        finished
    );
    let thawed = server.control(&run, "freeze", Some(freeze("integral", false, 0)), 200);
    assert_eq!(thawed["sample_count"], finished["sample_count"]);
    assert_eq!(thawed["frozen_paths"], json!([]));
    assert_eq!(finished["time"], thawed["time"]);
    assert_eq!(
        server.read(
            &run,
            &format!(
                "batches/{}?run_scope={}",
                started["batch_id"],
                started["run_scope"].as_str().unwrap()
            )
        ),
        receipt
    );
    server.control(
        &run,
        "freeze",
        Some(freeze("source.with.dot", true, 0)),
        200,
    );
    let rejected = server.control(
        &run,
        "parameter",
        Some(json!({
            "instance":["source.with.dot"],"member":"value","value":3
        })),
        422,
    );
    assert!(rejected["error"].as_str().unwrap().contains("unfreeze"));
    let restarted = server.control(&run, "restart", None, 200);
    assert_eq!(restarted["frozen_paths"], json!([]));
    assert_eq!(restarted["generation"], 1);
    server.control(
        &run,
        "freeze",
        Some(freeze("source.with.dot", true, 0)),
        409,
    );
}

#[test]
fn disabled_paths_are_read_only_in_observations_and_batch_receipts() {
    let server = Server::launch();
    let model: Value = serde_json::from_str(include_str!("fixtures/disabled_branch.json")).unwrap();
    let run = server.create_request(json!({"model": model, "step_size":0.25, "solver":"rk4"}));
    let disabled = json!([
        {"path":["Shell","Bypass"],"mode":"bypass"},
        {"path":["Shell","Delay"],"mode":"zero"}
    ]);
    let before = server.read(&run, "snapshot");
    assert_eq!(before["disabled_paths"], disabled);
    let refusal = server.control(
        &run,
        "freeze",
        Some(json!({"instance":["Shell","Bypass"],"frozen":true,"generation":0})),
        422,
    );
    assert!(refusal["error"].as_str().unwrap().contains("disabled"));
    let refusal = server.control(
        &run,
        "parameter",
        Some(json!({"instance":["Shell","Delay"],"member":"initial","value":9})),
        422,
    );
    assert!(refusal["error"].as_str().unwrap().contains("disabled"));
    assert_eq!(server.read(&run, "snapshot"), before);

    let start = server.control(&run, "start", Some(json!({"steps":2})), 202);
    let end = server.wait_snapshot(&run, |snapshot| snapshot["sample_count"] == 3);
    assert_eq!(end["time"], 0.5);
    assert_eq!(end["disabled_paths"], disabled);
    let receipt = server.read(
        &run,
        &format!(
            "batches/{}?run_scope={}",
            start["batch_id"],
            start["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(receipt["endpoint"]["disabled_paths"], disabled);
}

#[test]
fn project_variable_requests_preserve_accepted_rows_and_saved_configuration() {
    let server = Server::launch();
    let model: Value =
        serde_json::from_str(include_str!("fixtures/project_variables.json")).unwrap();
    let run = server.create_request(json!({"model": model, "step_size":0.25, "solver":"rk4"}));
    let write =
        |value, generation| json!({"name":"gain/β[1]", "value":value, "generation":generation});
    let refusal = server.request(
        "POST",
        &format!("{}/project-variable", run.path),
        Some(&run.observer),
        Some(write(5, 0)),
    );
    assert_eq!(refusal.0, 403);
    server.control(&run, "project-variable", Some(write(5, 1)), 409);
    server.control(
        &run,
        "project-variable",
        Some(json!(["gain/β[1]", 5, 0])),
        422,
    );
    server.control(&run, "start", Some(json!({"steps":10000})), 202);
    server.control(&run, "project-variable", Some(write(5, 0)), 409);
    server.control(&run, "pause", None, 200);
    let accepted = server.read(&run, "samples?generation=0&index=0&limit=1");

    let updated = server.control(&run, "project-variable", Some(write(5, 0)), 200);
    assert_eq!(
        updated["project_variables"]["gain/β[1]"].as_f64(),
        Some(5.0)
    );
    assert_eq!(updated["project_variable_blockers"], json!({}));
    assert_eq!(server.read(&run, "snapshot"), updated);
    assert_eq!(
        server.read(&run, "samples?generation=0&index=0&limit=1"),
        accepted
    );
    assert_eq!(
        server.read(&run, "model")["project_variables"]["gain/β[1]"],
        2
    );
    let restarted = server.control(&run, "restart", None, 200);
    assert_eq!(restarted["generation"], 1);
    assert_eq!(
        restarted["project_variables"]["gain/β[1]"].as_f64(),
        Some(5.0)
    );
    assert_eq!(signal(&restarted, "lit"), 21.0);
    let batch = server.control(&run, "start", Some(json!({"steps":1})), 202);
    server.wait_snapshot(&run, |snapshot| snapshot["sample_count"] == 2);
    server.control(&run, "project-variable", Some(write(6, 1)), 200);
    let endpoint = server.read(
        &run,
        &format!(
            "batches/{}?run_scope={}",
            batch["batch_id"],
            batch["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(
        endpoint["endpoint"]["project_variables"]["gain/β[1]"].as_f64(),
        Some(5.0)
    );
}

#[test]
fn exposed_parameter_edits_require_generation_and_keep_completed_readings() {
    let server = Server::launch();
    let model: Value =
        serde_json::from_str(include_str!("fixtures/subsystem_parameters.json")).unwrap();
    let run = server.create_request(json!({"model":model,"step_size":0.25,"solver":"rk4"}));
    let name = "P / exposed Ω[2]";
    let arm = json!(["arm"]);
    let write = |value, generation| json!({"instance":arm,"member":name,"value":value,"generation":generation});
    let initial = server.read(&run, "snapshot");
    let mut missing = write(6, 0);
    missing.as_object_mut().unwrap().remove("generation");
    assert!(
        server.control(&run, "parameter", Some(missing), 422)["error"]
            .as_str()
            .unwrap()
            .contains("generation is required")
    );
    assert_eq!(
        server
            .request(
                "POST",
                &format!("{}/parameter", run.path),
                Some(&run.observer),
                Some(write(6, 0))
            )
            .0,
        403
    );
    server.control(&run, "parameter", Some(write(6, 1)), 409);
    let before = server.read(&run, "samples?generation=0&index=0&limit=1");
    let started = server.control(&run, "start", Some(json!({"steps":1})), 202);
    let mut complete = server.wait_snapshot(&run, |snapshot| snapshot["mode"] == "paused");
    let read = |snapshot: &Value| {
        snapshot["parameters"]
            .as_array()
            .unwrap()
            .iter()
            .find(|reading| reading["instance"] == arm && reading["member"] == name)
            .unwrap()
            .clone()
    };
    assert_eq!(read(&initial)["value"].as_f64(), Some(5.0));
    let updated = server.control(&run, "parameter", Some(write(6, 0)), 200);
    assert_eq!(read(&updated)["value"].as_f64(), Some(6.0));
    assert_eq!(
        read(&updated)["owner"],
        json!({"kind":"subsystem_parameter","instance":["arm"],"member":name})
    );
    assert_eq!(
        server.read(&run, "samples?generation=0&index=0&limit=1"),
        before
    );
    assert_eq!(
        server.read(&run, "model")["root"]["instances"]["arm"]["parameters"][name],
        5
    );
    let receipt = server.read(
        &run,
        &format!(
            "batches/{}?run_scope={}",
            started["batch_id"],
            started["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(read(&receipt["endpoint"])["value"].as_f64(), Some(5.0));
    assert_eq!(receipt["endpoint"]["parameters"], complete["parameters"]);
    complete = server.control(&run, "restart", None, 200);
    assert_eq!(read(&complete)["value"].as_f64(), Some(6.0));
    server.control(&run, "parameter", Some(write(7, 0)), 409);
}

fn saved_operator_panel() -> Value {
    serde_json::from_str(include_str!("../examples/operator_panel.json")).unwrap()
}

fn panel_write(
    card_id: &str,
    generation: u64,
    revision: u64,
    request_id: &str,
    setting: Value,
) -> Value {
    json!({"card_id":card_id, "generation":generation, "expected_revision":revision, "request_id":request_id, "setting":setting})
}

fn panel_read_owner(server: &Server, run: &Credentials) -> Value {
    let (status, body) = server.request(
        "GET",
        &format!("{}/panel/controls", run.path),
        Some(&run.controller),
        None,
    );
    assert_eq!(status, 200, "{body}");
    body
}

#[test]
fn saved_panel_controls_change_an_active_batch_at_the_acknowledged_boundary() {
    let server = Server::launch();
    let (status, example) =
        server.request("GET", "/editor/examples/operator-panel.json", None, None);
    assert_eq!(status, 200);
    assert_eq!(example, saved_operator_panel());
    let run = server.create_request(json!({"model":example,"step_size":0.125,"solver":"rk4"}));
    let query = "panel/controls";
    let request = panel_write("command-switch", 0, 0, "drive-1", json!({"position":"on"}));
    let unauthorized = server.request(
        "POST",
        &format!("{}/{query}", run.path),
        Some(&run.observer),
        Some(request.clone()),
    );
    assert_eq!(unauthorized.0, 403);
    assert_eq!(server.read(&run, query)["revision"], 0);
    let started = server.control(&run, "start", Some(json!({"steps":4096})), 202);
    let receipt = server.control(&run, query, Some(request.clone()), 200);
    let index = receipt["index"].as_u64().unwrap();
    assert!(index < 4096);
    assert_eq!(receipt["time"].as_f64(), Some(index as f64 * 0.125));
    assert_eq!(receipt["value"].as_f64(), Some(2.0));
    assert_eq!(receipt["revision"], 1);
    assert_eq!(
        server.control(&run, query, Some(request.clone()), 200),
        receipt
    );
    let mut conflicting = request.clone();
    conflicting["setting"]["position"] = "off".into();
    server.control(&run, query, Some(conflicting), 409);
    assert_eq!(panel_read_owner(&server, &run)["receipt"], receipt);
    assert!(server.read(&run, query).get("receipt").is_none());

    let invalid = panel_write("gain-dial", 0, 1, "gain-outside", json!({"tick":3}));
    let bad = server.control(&run, query, Some(invalid.clone()), 422);
    assert_eq!(bad["revision"], 2);
    assert_eq!(bad["value"].as_f64(), Some(1.0));
    assert_eq!(server.control(&run, query, Some(invalid), 422), bad);
    server.control(&run, query, Some(request.clone()), 409);
    let final_snapshot = server.wait_snapshot(&run, |snap| snap["mode"] == "paused");
    assert_eq!(final_snapshot["sample_count"], 4097);
    let batch = server.read(
        &run,
        &format!(
            "batches/{}?run_scope={}",
            started["batch_id"],
            started["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(batch["status"], "completed");
    let page = server.read(&run, &format!("samples?index={index}&limit=2"));
    for (number, expected) in [0.0, 2.0].into_iter().enumerate() {
        let row = &page["samples"][number];
        let signal = row["signals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["instance"] == json!(["Amplifier"]) && item["member"] == "out")
            .unwrap();
        assert_eq!(signal["value"].as_f64(), Some(expected));
    }
    server.control(
        &run,
        "parameter",
        Some(json!({"instance":["Amplifier"],"member":"Gain","value":2.5,"generation":0})),
        200,
    );
    let off_grid = panel_read_owner(&server, &run);
    assert_eq!(off_grid["revision"], 3);
    assert_eq!(off_grid["controls"][1]["value"].as_f64(), Some(2.5));
    server.control(&run, "restart", None, 200);
    let restarted = panel_read_owner(&server, &run);
    assert_eq!(restarted["generation"], 1);
    assert_eq!(restarted["revision"], 0);
    assert!(restarted.get("receipt").is_none());
    server.control(&run, query, Some(request), 409);
}

#[test]
fn optional_panel_metadata_and_blocked_owners_keep_execution_intact() {
    let server = Server::launch();
    let query = "panel/controls";
    let mut model = saved_operator_panel();
    model["operator_panel"]["cards"][0]["on"]["value"] = json!(f64::MAX);
    model["root"]["instances"]["Amplifier"]["parameters"]["Gain"] = 2.into();
    let extra = json!({
        "definition":"Gain","parameters":{"gain":4.0},"initial_state":{}
    });
    model["root"]["instances"]["solo"] = extra.clone();
    model["root"]["instances"]["disabled"] = extra;
    model["root"]["instances"]["disabled"]["disabled"] = "zero".into();
    model["required_features"] =
        json!(["block_disable", "project_variables", "subsystem_parameters"]);
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source":{"instance":"Command","port":"y"},"destination":{"instance":"solo","port":"u"}
        }));
    let cards = model["operator_panel"]["cards"].as_array_mut().unwrap();
    let bound = |id, path, member| {
        json!({
            "id":id, "kind":"knob", "label":id, "minimum":0, "increment":1, "increments":12,
            "target":{"kind":"parameter","path":path,"member":member}
        })
    };
    cards.extend([
        bound("ordinary", json!(["solo"]), "gain"),
        bound("inactive", json!(["disabled"]), "gain"),
        bound("forwarded-child", json!(["Amplifier","gain"]), "gain"),
        json!({"id":"bad-array", "kind":"switch", "label":"Invalid", "target":{"kind":"project_variable","name":"Command"},
               "off":["Off",0],"on":{"label":"On","value":3}}),
        json!({"id":"bad-units", "kind":"knob", "label":"Invalid","units":true,"target":{"kind":"project_variable","name":"Command"},"minimum":0,"increment":1,"increments":2}),
        json!({"id":"duplicate", "kind":"future"}),
        bound("duplicate", json!(["solo"]), "gain"),
    ]);
    let run = server.create(model, 0.125);
    let settings = server.read(&run, query);
    let ids: Vec<_> = settings["controls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["card_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["command-switch", "gain-dial", "ordinary", "inactive"]);
    assert!(settings["controls"][3]["blocker"]
        .as_str()
        .unwrap()
        .contains("disabled"));
    let before = server.read(&run, "snapshot");
    let history = server.read(&run, "samples");
    let overflow = panel_write("command-switch", 0, 0, "overflow", json!({"position":"on"}));
    let refused = server.control(&run, query, Some(overflow.clone()), 422);
    assert_eq!(refused["revision"], 1);
    assert_eq!(refused["value"].as_f64(), Some(0.0));
    assert_eq!(server.control(&run, query, Some(overflow), 422), refused);
    assert_eq!(server.read(&run, "snapshot"), before);
    assert_eq!(server.read(&run, "samples"), history);
    let edit = panel_write("ordinary", 0, 1, "ordinary", json!({"tick":7}));
    server.control(&run, query, Some(edit), 200);
    let dormant = panel_write("inactive", 0, 2, "dormant", json!({"tick":7}));
    let blocked = server.control(&run, query, Some(dormant), 422);
    assert_eq!(blocked["value"].as_f64(), Some(4.0));
    server.control(
        &run,
        "freeze",
        Some(json!({"instance":["solo"], "frozen":true, "generation":0})),
        200,
    );
    let frozen = server.read(&run, query);
    assert_eq!(frozen["revision"], 4);
    assert!(frozen["controls"][2]["blocker"]
        .as_str()
        .unwrap()
        .contains("frozen placement"));
    let mut bad_panel = saved_operator_panel();
    bad_panel["operator_panel"] = json!([bad_panel["operator_panel"]["cards"]]);
    let run = server.create(bad_panel, 0.125);
    assert_eq!(server.read(&run, query)["controls"], json!([]));
}

#[test]
fn adaptive_configuration_is_named_and_completed_receipts_keep_adaptive_status() {
    let server = Server::launch();
    let model = json!({"version":1,"definitions":{},"root":{"instances":{},"connections":[]}});
    for adaptive in [
        json!(null),
        json!([]),
        json!({"min_step":"0.01"}),
        json!({"rel_tol":-1}),
        json!({"abs_tol":0}),
        json!({"min_step":0}),
        json!({"missing":1}),
        json!({"max_step":0.01}),
    ] {
        let (status, error) = server.request(
            "POST",
            "/v1/runs",
            None,
            Some(json!({
                "model":model, "step_size":0.02, "solver":"dopri5", "adaptive":adaptive,
            })),
        );
        assert_eq!(status, 422, "{adaptive}: {error}");
    }
    for message in [
        json!([model, 0.02, "dopri5"]),
        json!([model, 0.02, "dopri5", {}]),
        json!({"model":model,"step_size":0.02,"solver":"rk4","adaptive":{}}),
    ] {
        assert_eq!(
            server.request("POST", "/v1/runs", None, Some(message)).0,
            422
        );
    }
    // The existing fixed request shape still takes the legacy positional solver.
    let fixed = server.create_request(json!([model, 0.02, "rk4"]));
    assert!(server.read(&fixed, "snapshot").get("adaptive").is_none());

    let run = server.create_request(
        json!({"model":model,"step_size":0.02,"solver":"dopri5","adaptive":{"rel_tol":0}}),
    );
    let initial = server.read(&run, "snapshot");
    assert_eq!(initial["solver"], "dopri5");
    assert_eq!(
        initial["adaptive"],
        json!({
            "initial_step":0.02,"min_step":1e-6,"max_step":0.1,"abs_tol":1e-6,"rel_tol":0.0,
            "last_step":null,"rejected_steps":0
        })
    );
    let start = server.control(&run, "start", Some(json!({"steps":3})), 202);
    let snapshot = server.wait_snapshot(&run, |snap| snap["mode"] == "paused");
    assert_eq!(snapshot["sample_count"], 4);
    let receipt = server.read(
        &run,
        &format!(
            "batches/{}?run_scope={}",
            start["batch_id"],
            start["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(receipt["endpoint"], snapshot);
    let samples = server.read(&run, "samples");
    let times: Vec<_> = samples["samples"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["time"].as_f64().unwrap())
        .collect();
    assert_eq!(times[0], 0.0);
    assert_eq!(times[1], 0.02);
    assert!((times[2] - 0.12).abs() < 1e-15);
    assert_eq!(
        snapshot["adaptive"]["last_step"].as_f64().unwrap(),
        times[3] - times[2]
    );
    let restarted = server.control(&run, "restart", None, 200);
    assert_eq!(restarted["generation"], 1);
    assert_eq!(restarted["adaptive"], initial["adaptive"]);

    let decay = json!({"version":1,"definitions":{"decay":{"kind":"equation","source":"x' = -x\ny = x",
        "inputs":[],"outputs":["y"],"parameters":{},"initial_state":{"x":1}}},
        "root":{"instances":{"decay":{"definition":"decay","parameters":{},"initial_state":{}}},"connections":[]}});
    let failed = server.create_request(json!({"model":decay,"step_size":1,"solver":"dopri5",
        "adaptive":{"min_step":1,"max_step":1,"abs_tol":1e-6,"rel_tol":0}}));
    let start = server.control(&failed, "start", Some(json!({"steps":1})), 202);
    let failed_snapshot = server.wait_snapshot(&failed, |snap| snap["failure"].is_string());
    assert_eq!(failed_snapshot["sample_count"], 1);
    assert_eq!(failed_snapshot["adaptive"]["rejected_steps"], 1);
    let receipt = server.read(
        &failed,
        &format!(
            "batches/{}?run_scope={}",
            start["batch_id"],
            start["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(receipt["status"], "failed");
    assert!(receipt["endpoint"].is_null());
    assert_eq!(receipt["failure"], failed_snapshot["failure"]);
}

#[test]
fn event_configuration_is_named_opt_in_and_stays_with_receipts_and_restart() {
    let server = Server::launch();
    let model = json!({
        "version":1,"definitions":{"jump":{"kind":"built_in","operation":"step",
            "inputs":[],"outputs":["y"],"parameters":{"time":0.375,"before":0,"after":2},"initial_state":{}}},
        "root":{"instances":{"jump":{"definition":"jump","parameters":{},"initial_state":{}}},"connections":[]}
    });
    for events in [json!(null), json!(1), json!("true"), json!({}), json!([])] {
        let request = json!({"model":model,"step_size":1,"events":events});
        assert_eq!(
            server.request("POST", "/v1/runs", None, Some(request)).0,
            422
        );
    }
    for events in [true, false] {
        let request = json!([model, 1, "rk4", {}, events]);
        assert_eq!(
            server.request("POST", "/v1/runs", None, Some(request)).0,
            422
        );
    }
    for request in [
        json!([model, 1, "rk4"]),
        json!({"model":model,"step_size":1,"events":false}),
    ] {
        let run = server.create_request(request);
        assert!(server.read(&run, "snapshot").get("events").is_none());
        server.control(&run, "start", Some(json!({"steps":1})), 202);
        let latest = server.wait_snapshot(&run, |snap| snap["sample_count"] == 2);
        assert_eq!(latest["time"], 1.);
    }
    let run = server.create_request(json!({"model":model,"step_size":1,"events":true}));
    assert_eq!(server.read(&run, "snapshot")["events"], true);
    assert_eq!(server.read(&run, "model"), model);
    let start = server.control(&run, "start", Some(json!({"steps":1})), 202);
    let latest = server.wait_snapshot(&run, |snap| {
        snap["sample_count"] == 2 && snap["mode"] == "paused"
    });
    assert_eq!(latest["time"], 0.375);
    assert_eq!(latest["signals"][0]["value"], 2.);
    let receipt = server.read(
        &run,
        &format!(
            "batches/{}?run_scope={}",
            start["batch_id"],
            start["run_scope"].as_str().unwrap()
        ),
    );
    assert_eq!(receipt["endpoint"], latest);
    let restarted = server.control(&run, "restart", None, 200);
    assert_eq!(restarted["events"], true);
    assert_eq!(restarted["generation"], 1);
    assert_eq!(restarted["sample_count"], 1);
    assert_eq!(restarted["signals"][0]["value"], 0.);
}

fn wait_for_receipt(server: &Server, run: &Credentials, ack: &Value) -> Value {
    let resource = format!(
        "batches/{}?run_scope={}",
        ack["batch_id"],
        ack["run_scope"].as_str().unwrap()
    );
    let deadline = Instant::now() + TIMEOUT;
    loop {
        let receipt = server.read(run, &resource);
        if receipt["status"] != "active" {
            return receipt;
        }
        assert!(Instant::now() < deadline, "batch did not finish");
        thread::sleep(Duration::from_millis(2));
    }
}

fn begin_until(server: &Server, run: &Credentials, steps: usize, until: Value) -> Value {
    let ack = server.control(
        run,
        "start",
        Some(json!({"steps":steps,"generation":0,"until":until})),
        202,
    );
    wait_for_receipt(server, run, &ack)
}

fn condition(instance: &[&str], relation: &str, threshold: f64, locate: bool) -> Value {
    json!({"condition":{"signal":{"instance":instance,"member":"y"},"relation":relation,
            "threshold":threshold,"locate":locate}})
}

fn sample_times(server: &Server, run: &Credentials) -> Vec<f64> {
    server.read(run, "samples")["samples"]
        .as_array()
        .unwrap()
        .iter()
        .map(|sample| sample["time"].as_f64().unwrap())
        .collect()
}

#[test]
fn run_until_time_keeps_exact_caps_nominal_continuation_and_adaptive_checks() {
    let server = Server::launch();
    let model = integrator_model();
    for solver in ["euler", "rk4", "dopri5"] {
        let mut settings = json!({"model":model,"step_size":0.25,"solver":solver});
        if solver == "dopri5" {
            settings["adaptive"] = json!({"max_step":0.25});
        }
        let run = server.create_request(settings);
        let stop = begin_until(&server, &run, 3, json!({"time":0.625}));
        assert_eq!(
            stop["stop_reason"],
            json!({"kind":"time_reached","basis":"accepted"})
        );
        assert_eq!(stop["endpoint"]["time"], 0.625);
        assert!((stop["endpoint"]["state"][0]["value"].as_f64().unwrap() - 1.25).abs() < 1e-12);
        assert_eq!(sample_times(&server, &run), [0., 0.25, 0.5, 0.625]);
        if solver != "dopri5" {
            let ack = server.control(&run, "start", Some(json!({"steps":1})), 202);
            let stop = wait_for_receipt(&server, &run, &ack);
            assert_eq!(stop["endpoint"]["time"], 0.875);
            assert!(stop.get("stop_reason").is_none());
        }

        let mut settings = json!({"model":model,"step_size":0.04,"solver":solver});
        if solver == "dopri5" {
            settings["adaptive"] = json!({"max_step":0.125});
        }
        let run = server.create_request(settings);
        let start = server.control(&run, "start", Some(json!({"steps":1})), 202);
        wait_for_receipt(&server, &run, &start);
        let stop = begin_until(&server, &run, 10, json!({"time":0.11}));
        assert_eq!(stop["endpoint"]["time"], 0.11);
        assert_eq!(sample_times(&server, &run).last().copied(), Some(0.11));
    }

    let decay = json!({"version":1,"definitions":{"decay":{"kind":"equation","inputs":[],
        "outputs":["y"],"parameters":{},"initial_state":{"x":1},"source":"x' = -x\ny = x"}},
        "root":{"instances":{"decay":{"definition":"decay","parameters":{},"initial_state":{}}},"connections":[]}});
    for tolerance in [1e-6, 1e-7] {
        let run = server.create_request(json!({"model":decay,"step_size":1,"solver":"dopri5",
            "adaptive":{"min_step":1,"max_step":1,"rel_tol":0,"abs_tol":tolerance}}));
        let stop = begin_until(&server, &run, 1, json!({"time":0.25}));
        if tolerance == 1e-6 {
            assert_eq!(stop["endpoint"]["time"], 0.25);
            let x = stop["endpoint"]["state"][0]["value"].as_f64().unwrap();
            assert!((x - 1913981. / 2457600.).abs() < 1e-12);
        } else {
            assert_eq!(stop["status"], "failed");
            assert!(stop["endpoint"].is_null());
            assert!(stop.get("stop_reason").is_none());
            assert_eq!(sample_times(&server, &run), [0.]);
        }
    }
}

#[test]
fn run_until_only_confirms_settled_conditions_and_keeps_live_receipts_immutable() {
    let server = Server::launch();
    let model = integrator_model();
    for locate in [false, true] {
        let run = server
            .create_request(json!({"model":model,"step_size":0.25,"solver":"rk4","events":true}));
        let stop = begin_until(
            &server,
            &run,
            2,
            condition(&["integral"], "ge", 0.75, locate),
        );
        let end = stop["endpoint"]["time"].as_f64().unwrap();
        assert!((end - if locate { 0.375 } else { 0.5 }).abs() <= 1e-9);
        assert_eq!(
            stop["stop_reason"],
            json!({"kind":"condition_met","basis":"accepted"})
        );
        assert_eq!(stop["endpoint"]["sample_count"], 3);
    }

    let run = server.create_request(json!({"model":model,"step_size":0.25,"events":true}));
    server.control(
        &run,
        "parameter",
        Some(json!({"instance":["source.with.dot"],"member":"value","value":3})),
        200,
    );
    let until = condition(&["source.with.dot"], "ge", 3., false);
    let start = server.control(
        &run,
        "start",
        Some(json!({"steps":1,"generation":0,"until":until})),
        202,
    );
    assert_eq!(start["mode"], "paused");
    let first = wait_for_receipt(&server, &run, &start);
    assert_eq!(
        first["stop_reason"],
        json!({"kind":"condition_met","basis":"live"})
    );
    assert_eq!(first["endpoint"]["sample_count"], 1);
    assert_eq!(sample_times(&server, &run), [0.]);
    server.control(
        &run,
        "parameter",
        Some(json!({"instance":["source.with.dot"],"member":"value","value":4})),
        200,
    );
    assert_eq!(wait_for_receipt(&server, &run, &start), first);

    let mut mixed = model;
    mixed["definitions"]["delay"] = json!({"kind":"built_in","operation":"unit_delay","inputs":["u"],
        "outputs":["y"],"parameters":{"initial":0},"initial_state":{}});
    mixed["definitions"]["reported"] = json!({"kind":"equation","source":"y = a - 10*b","inputs":["a","b"],
        "outputs":["y"],"parameters":{},"initial_state":{}});
    for id in ["delay", "reported"] {
        mixed["root"]["instances"][id] =
            json!({"definition":id,"parameters":{},"initial_state":{}});
    }
    let wires = mixed["root"]["connections"].as_array_mut().unwrap();
    for (source, target, port) in [
        ("source.with.dot", "delay", "u"),
        ("delay", "reported", "b"),
        ("integral", "reported", "a"),
    ] {
        wires.push(json!({"source":{"instance":source,"port":"y"},"destination":{"instance":target,"port":port}}));
    }
    let run =
        server.create_request(json!({"model":mixed,"step_size":0.5,"solver":"rk4","events":true}));
    let stop = begin_until(&server, &run, 1, condition(&["reported"], "ge", 0.75, true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"step_limit","basis":"accepted"})
    );
    assert_eq!(sample_times(&server, &run), [0., 0.5]);
    let value = stop["endpoint"]["signals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|signal| signal["instance"] == json!(["reported"]))
        .unwrap()["value"]
        .as_f64()
        .unwrap();
    assert_eq!(value, -19.);
}

#[test]
fn run_until_rejects_ambiguous_stale_and_read_only_requests_without_changing_receipts() {
    let server = Server::launch();
    let run = server.create(integrator_model(), 0.25);
    let start = server.control(
        &run,
        "start",
        Some(json!({"steps":1,"generation":0,"until":{"time":0}})),
        202,
    );
    let receipt = wait_for_receipt(&server, &run, &start);
    assert_eq!(
        receipt["stop_reason"],
        json!({"kind":"time_reached","basis":"live"})
    );
    for request in [
        json!({"steps":1,"until":{"time":1}}),
        json!({"steps":1,"generation":0,"until":null}),
        json!({"steps":1,"generation":0,"until":{"time":1,"condition":{}}}),
        json!({"steps":1,"generation":0,"until":condition(&["missing"],"ge",1.,false)}),
        json!({"steps":1,"generation":0,"until":condition(&["integral"],"ge",1.,true)}),
        json!({"steps":1,"generation":0,"until":{"time":-1}}),
        json!([1,0,{"time":1}]),
    ] {
        server.control(&run, "start", Some(request), 422);
    }
    let body = json!({"steps":1,"generation":1,"until":{"time":1}});
    server.control(&run, "start", Some(body.clone()), 409);
    assert_eq!(
        server
            .request(
                "POST",
                &format!("{}/start", run.path),
                Some(&run.observer),
                Some(body)
            )
            .0,
        403
    );
    assert_eq!(wait_for_receipt(&server, &run, &start), receipt);
    server.control(&run, "restart", None, 200);
    assert_eq!(
        wait_for_receipt(&server, &run, &start)["status"],
        "superseded"
    );
}

#[test]
fn run_until_preserves_jump_sides_and_detects_only_the_settled_timer() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["source"] = json!({"kind":"built_in","operation":"step",
        "inputs":[],"outputs":["y"],"parameters":{"time":0.25,"before":0,"after":2},"initial_state":{}});
    for events in [false, true] {
        let run = server
            .create_request(json!({"model":model,"step_size":1,"solver":"rk4","events":events}));
        let stop = begin_until(&server, &run, 1, json!({"time":0.25}));
        assert_eq!(stop["endpoint"]["time"], 0.25);
        let x = stop["endpoint"]["state"][0]["value"].as_f64().unwrap();
        assert!((x - if events { 0. } else { 1. / 12. }).abs() <= 1e-12);
    }

    model["definitions"]["source"]["parameters"] = json!({"time":0.5,"before":0,"after":1});
    model["definitions"]["timer"] = json!({"kind":"built_in","operation":"on_delay_timer",
        "inputs":["u"],"outputs":["y"],"parameters":{"duration":0.5},"initial_state":{}});
    model["root"]["instances"]["timer"] =
        json!({"definition":"timer","parameters":{},"initial_state":{}});
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "source":{"instance":"source.with.dot","port":"y"},
            "destination":{"instance":"timer","port":"u"}
        }));
    for target in [json!({"time":1}), condition(&["timer"], "ge", 1., true)] {
        let run = server
            .create_request(json!({"model":model,"step_size":1,"solver":"rk4","events":true}));
        let stop = begin_until(&server, &run, 2, target);
        assert_eq!(stop["endpoint"]["time"], 1.);
        assert_eq!(signal(&stop["endpoint"], "timer"), 1.);
        assert_eq!(sample_times(&server, &run), [0., 0.5, 1.]);
    }

    model["definitions"]["source"]["parameters"] = json!({"time":0.5,"before":1,"after":0});
    let run =
        server.create_request(json!({"model":model,"step_size":1,"solver":"rk4","events":true}));
    let stop = begin_until(&server, &run, 2, condition(&["timer"], "ge", 1., true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"step_limit","basis":"accepted"})
    );
    assert_eq!(signal(&stop["endpoint"], "timer"), 0.);
    assert_eq!(sample_times(&server, &run), [0., 0.5, 1.5]);
}

#[test]
fn run_until_shares_localization_trials_with_relay_and_recovers_its_cached_bracket() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["relay"] = json!({"kind":"built_in","operation":"hysteresis_relay",
        "inputs":["u"],"outputs":["y"],"parameters":{"initial":0,"lower":-1,"upper":4.5},"initial_state":{}});
    model["root"]["instances"]["relay"] =
        json!({"definition":"relay","parameters":{},"initial_state":{}});
    model["root"]["connections"].as_array_mut().unwrap().push(json!({
        "source":{"instance":"integral","port":"y"},"destination":{"instance":"relay","port":"u"}
    }));
    let create = |model| {
        server.create_request(json!({"model":model,"step_size":2.5,"solver":"rk4","events":true}))
    };
    let run = create(model.clone());
    let stop = begin_until(&server, &run, 1, condition(&["integral"], "ge", 3., true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"condition_met","basis":"accepted"})
    );
    let end = stop["endpoint"]["time"].as_f64().unwrap();
    assert!((1.5..=1.500000001).contains(&end));
    assert_eq!(signal(&stop["endpoint"], "relay"), 0.);

    let run = create(model.clone());
    let stop = begin_until(&server, &run, 1, condition(&["integral"], "ge", 4.5, true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"condition_met","basis":"accepted"})
    );
    assert_eq!(signal(&stop["endpoint"], "relay"), 1.);

    model["definitions"]["delay"] = json!({"kind":"built_in","operation":"unit_delay","inputs":["u"],
        "outputs":["y"],"parameters":{"initial":0},"initial_state":{}});
    model["definitions"]["reported"] = json!({"kind":"equation","source":"y = a - 10*b","inputs":["a","b"],
        "outputs":["y"],"parameters":{},"initial_state":{}});
    for id in ["delay", "reported"] {
        model["root"]["instances"][id] =
            json!({"definition":id,"parameters":{},"initial_state":{}});
    }
    let wires = model["root"]["connections"].as_array_mut().unwrap();
    for (source, target, port) in [
        ("source.with.dot", "delay", "u"),
        ("delay", "reported", "b"),
        ("integral", "reported", "a"),
    ] {
        wires.push(json!({"source":{"instance":source,"port":"y"},"destination":{"instance":target,"port":port}}));
    }
    let run = create(model.clone());
    let stop = begin_until(&server, &run, 1, condition(&["reported"], "ge", 3., true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"step_limit","basis":"accepted"})
    );
    let end = stop["endpoint"]["time"].as_f64().unwrap();
    assert!((2.25..=2.250000001).contains(&end));
    assert_eq!(signal(&stop["endpoint"], "relay"), 1.);
    assert_eq!(sample_times(&server, &run), [0., end]);

    model["definitions"]["relay"]["parameters"]["upper"] = json!(6.5);
    let run =
        server.create_request(json!({"model":model,"step_size":3.5,"solver":"rk4","events":true}));
    let stop = begin_until(&server, &run, 1, condition(&["reported"], "ge", 2., true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"step_limit","basis":"accepted"})
    );
    let end = stop["endpoint"]["time"].as_f64().unwrap();
    assert!((3.25..=3.250000001).contains(&end));
    assert_eq!(signal(&stop["endpoint"], "relay"), 1.);
}

#[test]
fn run_until_can_use_existing_relay_midpoints_that_bracket_an_excursion() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["source"]["parameters"]["value"] = json!(1);
    model["definitions"]["pulse"] = json!({"kind":"equation","source":"y = 4*u*(1-u)",
        "inputs":["u"],"outputs":["y"],"parameters":{},"initial_state":{}});
    model["root"]["instances"]["pulse"] =
        json!({"definition":"pulse","parameters":{},"initial_state":{}});
    model["root"]["connections"]
        .as_array_mut()
        .unwrap()
        .push(json!({
           "source":{"instance":"integral","port":"y"},"destination":{"instance":"pulse","port":"u"}
        }));
    let create = |model: &Value| {
        server.create_request(json!({"model":model,"step_size":1,"solver":"rk4","events":true}))
    };
    let run = create(&model);
    let stop = begin_until(&server, &run, 1, condition(&["pulse"], "ge", 0.75, true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"step_limit","basis":"accepted"})
    );
    assert_eq!(stop["endpoint"]["time"], 1.);

    model["definitions"]["relay"] = json!({"kind":"built_in","operation":"hysteresis_relay",
        "inputs":["u"],"outputs":["y"],"parameters":{"initial":0,"lower":-1,"upper":0.5},"initial_state":{}});
    model["root"]["instances"]["relay"] =
        json!({"definition":"relay","parameters":{},"initial_state":{}});
    model["root"]["connections"].as_array_mut().unwrap().push(json!({
        "source":{"instance":"integral","port":"y"},"destination":{"instance":"relay","port":"u"}
    }));
    let run = create(&model);
    let stop = begin_until(&server, &run, 1, condition(&["pulse"], "ge", 0.75, true));
    assert_eq!(
        stop["stop_reason"],
        json!({"kind":"condition_met","basis":"accepted"})
    );
    assert_eq!(stop["endpoint"]["time"], 0.25);
    assert_eq!(signal(&stop["endpoint"], "relay"), 0.);
    assert_eq!(sample_times(&server, &run), [0., 0.25]);
}

fn experiment_plan(writes: Value) -> Value {
    json!({"kind":"rt-sym-experiment", "version":1, "writes":writes})
}

fn scheduled_parameter(time: f64, path: &[&str], member: &str, value: f64) -> Value {
    json!({"time":time, "target":{"kind":"parameter", "path":path, "member":member}, "value":value})
}

#[test]
fn experiment_caps_all_solvers_and_replays_from_uploaded_owner_values() {
    let server = Server::launch();
    for solver in ["euler", "rk4", "dopri5"] {
        let mut model = integrator_model();
        model["root"]["instances"]["unscheduled"] =
            json!({"definition":"source","parameters":{"value":7},"initial_state":{}});
        let plan = experiment_plan(json!([
            scheduled_parameter(0.75, &["source.with.dot"], "value", 2.),
            scheduled_parameter(0.375, &["source.with.dot"], "value", 0.),
        ]));
        let mut request =
            json!({"model":model,"experiment":plan,"events":true,"solver":solver,"step_size":1});
        if solver == "dopri5" {
            request["adaptive"] = json!({"min_step":1,"max_step":1,"abs_tol":1e-6,"rel_tol":0});
        }
        let run = server.create_request(request);
        assert_eq!(server.read(&run, "model"), model);
        let complete = begin_until(&server, &run, 3, json!({"time":1}));
        assert_eq!(complete["stop_reason"]["kind"], "time_reached");
        assert_eq!(complete["endpoint"]["experiment"]["applied_groups"], 2);
        let stamp = &complete["endpoint"]["experiment"]["latest"];
        assert_eq!(stamp["time"], 0.75);
        assert_eq!(stamp["group_index"], 1);
        assert_eq!(stamp["index"], 2);
        assert_eq!(stamp["writes"][0]["previous"], 0.);
        assert_eq!(stamp["writes"][0]["value"], 2.);
        assert_eq!(sample_times(&server, &run), [0., 0.375, 0.75, 1.]);
        let rows = server.read(&run, "samples");
        for (index, (expected, rate)) in
            [(0.75, 0.), (0.75, 2.), (1.25, 2.)].into_iter().enumerate()
        {
            let row = &rows["samples"][index + 1];
            assert!((signal(row, "integral") - expected).abs() < 1e-12);
            assert_eq!(signal(row, "source.with.dot"), rate);
        }
        for (instance, value) in [("source.with.dot", 11), ("unscheduled", 13)] {
            server.control(
                &run,
                "parameter",
                Some(json!({"instance":[instance],"member":"value","value":value})),
                200,
            );
        }
        let restart = server.control(&run, "restart", None, 200);
        assert_eq!(signal(&restart, "source.with.dot"), 2.);
        assert_eq!(signal(&restart, "unscheduled"), 13.);
        assert_eq!(restart["experiment"]["applied_groups"], 0);
        assert_eq!(restart["experiment"]["next_time"], 0.375);
        assert!(restart["experiment"]["latest"].is_null());
    }
}

#[test]
fn experiment_applies_coupled_settings_on_exact_time_and_keeps_pending_group_through_freeze() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["source"]["parameters"]["value"] = json!(0);
    model["definitions"]["limit"] = json!({"kind":"built_in","operation":"saturation",
        "inputs":["u"],"outputs":["y"],"parameters":{"lower":-1,"upper":1},"initial_state":{}});
    model["root"]["instances"]["limit"] =
        json!({"definition":"limit","parameters":{},"initial_state":{}});
    model["root"]["connections"].as_array_mut().unwrap().push(json!({
        "source":{"instance":"source.with.dot","port":"y"},"destination":{"instance":"limit","port":"u"}
    }));
    let plan = experiment_plan(json!([
        scheduled_parameter(0.11, &["limit"], "lower", 2.),
        scheduled_parameter(0.11, &["limit"], "upper", 3.),
    ]));
    let run = server.create_request(
        json!({"model":model,"experiment":plan,"events":true,"solver":"rk4","step_size":0.5}),
    );
    begin_until(&server, &run, 1, json!({"time":0.04}));
    let history = server.read(&run, "samples");
    server.control(
        &run,
        "freeze",
        Some(json!({"instance":["limit"],"frozen":true,"generation":0})),
        200,
    );
    let rejected = begin_until(&server, &run, 1, json!({"time":0.11}));
    assert_eq!(rejected["status"], "failed");
    let failure = rejected["failure"].as_str().unwrap();
    assert!(
        failure.contains("0.11") && failure.contains("limit") && failure.contains("frozen"),
        "{failure}"
    );
    assert_eq!(server.read(&run, "samples"), history);
    let snapshot = server.read(&run, "snapshot");
    assert_eq!(snapshot["experiment"]["applied_writes"], 0);
    assert_eq!(snapshot["experiment"]["next_time"], 0.11);
    server.control(
        &run,
        "freeze",
        Some(json!({"instance":["limit"],"frozen":false,"generation":0})),
        200,
    );
    let completed = begin_until(&server, &run, 1, json!({"time":0.11}));
    let endpoint = &completed["endpoint"];
    assert_eq!(endpoint["time"], 0.11);
    assert_eq!(signal(endpoint, "limit"), 2.);
    assert_eq!(sample_times(&server, &run), [0., 0.04, 0.11]);
    let progress = &endpoint["experiment"];
    assert_eq!(progress["applied_groups"], 1);
    assert_eq!(progress["applied_writes"], 2);
    assert_eq!(progress["latest"]["writes"][0]["previous"], -1.);
    assert_eq!(progress["latest"]["writes"][1]["previous"], 1.);
}

#[test]
fn experiment_right_side_cancels_due_timer_and_zero_time_runs_before_seeding() {
    let server = Server::launch();
    let model = json!({"version":2,"required_features":["project_variables"],"project_variables":{"available":0},
        "definitions":{
            "const":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],"parameters":{"value":0},"initial_state":{}},
            "not":{"kind":"built_in","operation":"logic_not","inputs":["u"],"outputs":["y"],"parameters":{},"initial_state":{}},
            "timer":{"kind":"built_in","operation":"on_delay_timer","inputs":["u"],"outputs":["y"],"parameters":{"duration":0.5},"initial_state":{}},
            "latch":{"kind":"built_in","operation":"sr_latch","inputs":["set","reset"],"outputs":["y"],"parameters":{"initial":0},"initial_state":{}}
        },
        "root":{"instances":{
            "primary":{"definition":"const","parameters":{},"initial_state":{},"parameter_refs":{"value":"available"}},
            "reset":{"definition":"const","parameters":{},"initial_state":{}},
            "not":{"definition":"not","parameters":{},"initial_state":{}},
            "timer":{"definition":"timer","parameters":{},"initial_state":{}},
            "standby":{"definition":"latch","parameters":{},"initial_state":{}}
        },"connections":([
            ("primary","not","u"),("not","timer","u"),("timer","standby","set"),("reset","standby","reset")
        ].map(|(source,destination,input)| json!({"source":{"instance":source,"port":"y"},
            "destination":{"instance":destination,"port":input}})))}
    });
    let plan = experiment_plan(
        json!([{"time":0.5,"target":{"kind":"project_variable","name":"available"},"value":1,"label":"Primary restored"}]),
    );
    let run = server.create_request(
        json!({"model":model,"experiment":plan,"events":true,"step_size":1,"solver":"rk4"}),
    );
    let completed = begin_until(&server, &run, 1, json!({"time":0.5}));
    assert_eq!(completed["endpoint"]["time"], 0.5);
    assert_eq!(signal(&completed["endpoint"], "timer"), 0.);
    assert_eq!(signal(&completed["endpoint"], "standby"), 0.);
    assert_eq!(
        completed["endpoint"]["experiment"]["latest"]["writes"][0]["label"],
        "Primary restored"
    );
    let at_zero = experiment_plan(
        json!([{"time":0,"target":{"kind":"project_variable","name":"available"},"value":1}]),
    );
    let run = server
        .create_request(json!({"model":model,"experiment":at_zero,"events":true,"step_size":1}));
    let snapshot = server.read(&run, "snapshot");
    assert_eq!(signal(&snapshot, "primary"), 1.);
    assert_eq!(snapshot["experiment"]["latest"]["index"], 0);
    assert_eq!(
        snapshot["experiment"]["latest"]["writes"][0]["previous"],
        0.
    );
    let restart = server.control(&run, "restart", None, 200);
    assert_eq!(restart["experiment"]["latest"]["generation"], 1);
    assert_eq!(restart["experiment"]["latest"]["writes"][0]["previous"], 0.);
}

#[test]
fn experiment_rejects_alternate_shapes_and_keeps_panel_receipts_after_a_scheduled_write() {
    let server = Server::launch();
    let model = saved_operator_panel();
    let plan = experiment_plan(json!([scheduled_parameter(
        0.125,
        &["Amplifier"],
        "Gain",
        3.
    )]));
    for target in [
        json!(["parameter", ["Amplifier"], "Gain"]),
        json!(["project_variable", "command"]),
        json!({"kind":"parameter","path":[],"member":"Gain"}),
    ] {
        let invalid = experiment_plan(json!([{"time":0,"target":target,"value":2}]));
        let request = json!({"model":model,"experiment":invalid,"events":true,"step_size":0.125});
        assert_eq!(
            server.request("POST", "/v1/runs", None, Some(request)).0,
            422
        );
    }
    for events in [json!(false), json!(null)] {
        let request = json!({"model":model,"experiment":plan,"events":events,"step_size":0.125});
        assert_eq!(
            server.request("POST", "/v1/runs", None, Some(request)).0,
            422
        );
    }
    let run = server
        .create_request(json!({"model":model,"experiment":plan,"events":true,"step_size":0.125}));
    let control = panel_write(
        "command-switch",
        0,
        0,
        "pre-schedule",
        json!({"position":"on"}),
    );
    let old = server.control(&run, "panel/controls", Some(control.clone()), 200);
    let complete = begin_until(&server, &run, 1, json!({"time":0.125}));
    assert_eq!(
        complete["endpoint"]["experiment"]["latest"]["writes"][0]["value"],
        3.
    );
    assert_eq!(panel_read_owner(&server, &run)["revision"], 2);
    assert_eq!(
        server.control(&run, "panel/controls", Some(control), 200),
        old
    );
    assert_eq!(panel_read_owner(&server, &run)["receipt"], old);
    let stale = panel_write(
        "command-switch",
        0,
        1,
        "stale-after-schedule",
        json!({"position":"off"}),
    );
    server.control(&run, "panel/controls", Some(stale), 409);
}

#[test]
fn experiment_numerical_rejection_keeps_all_settings_and_can_retry_after_a_live_edit() {
    let server = Server::launch();
    let mut model = integrator_model();
    model["definitions"]["reciprocal"] = json!({"kind":"equation","inputs":["u"],"outputs":["y"],
        "source":"y = 1/(u + bias)","parameters":{"bias":0},"initial_state":{}});
    model["root"]["instances"]["guard"] =
        json!({"definition":"reciprocal","parameters":{},"initial_state":{}});
    model["root"]["instances"]["other"] =
        json!({"definition":"source","parameters":{},"initial_state":{}});
    model["root"]["connections"].as_array_mut().unwrap().push(json!({
        "source":{"instance":"source.with.dot","port":"y"},"destination":{"instance":"guard","port":"u"}
    }));
    let plan = experiment_plan(json!([
        scheduled_parameter(0.375, &["other"], "value", 7.),
        scheduled_parameter(0.375, &["source.with.dot"], "value", 0.),
    ]));
    let run = server.create_request(
        json!({"model":model,"experiment":plan,"events":true,"solver":"dopri5","adaptive":{
        "min_step":0.5,"max_step":0.5
    },"step_size":0.5}),
    );
    let before = server.read(&run, "samples");
    let failed = begin_until(&server, &run, 1, json!({"time":0.375}));
    assert_eq!(failed["status"], "failed");
    let text = failed["failure"].as_str().unwrap();
    assert!(
        text.contains("0.375") && text.contains("division by zero") && text.contains("guard"),
        "{text}"
    );
    assert_eq!(server.read(&run, "samples"), before);
    let live = server.read(&run, "snapshot");
    assert_eq!(signal(&live, "other"), 2.);
    assert_eq!(signal(&live, "source.with.dot"), 2.);
    assert_eq!(live["experiment"]["applied_groups"], 0);
    assert_eq!(live["experiment"]["next_time"], 0.375);
    server.control(
        &run,
        "parameter",
        Some(json!({"instance":["guard"],"member":"bias","value":1})),
        200,
    );
    let done = begin_until(&server, &run, 1, json!({"time":0.375}));
    let live = &done["endpoint"];
    assert_eq!(signal(live, "other"), 7.);
    assert_eq!(signal(live, "source.with.dot"), 0.);
    assert_eq!(live["experiment"]["applied_groups"], 1);
    assert_eq!(sample_times(&server, &run), [0., 0.375]);
}

#[test]
fn experiment_canonicalizes_scheduled_zero_but_preserves_signed_previous_values() {
    let server = Server::launch();
    let model = json!({"version":1,"definitions":{"source":{
        "kind":"equation","inputs":[],"outputs":["y"],"parameters":{"rate":-0.0},
        "initial_state":{},"source":"y = sqrt(rate)"
    }},"root":{"instances":{
        "at_zero":{"definition":"source","parameters":{},"initial_state":{}},
        "later":{"definition":"source","parameters":{},"initial_state":{}}
    },"connections":[]}});
    let plan = experiment_plan(json!([
        scheduled_parameter(-0.0, &["at_zero"], "rate", -0.0),
        scheduled_parameter(0.375, &["later"], "rate", -0.0),
    ]));
    let run =
        server.create_request(json!({"model":model,"experiment":plan,"events":true,"step_size":1}));
    let initial = server.read(&run, "snapshot");
    assert_eq!(signal(&initial, "at_zero").to_bits(), 0.0_f64.to_bits());
    assert_eq!(signal(&initial, "later").to_bits(), (-0.0_f64).to_bits());
    let first = &initial["experiment"]["latest"];
    assert_eq!(first["time"].as_f64().unwrap().to_bits(), 0.0_f64.to_bits());
    assert_eq!(
        first["writes"][0]["previous"].as_f64().unwrap().to_bits(),
        (-0.0_f64).to_bits()
    );
    assert_eq!(
        first["writes"][0]["value"].as_f64().unwrap().to_bits(),
        0.0_f64.to_bits()
    );
    let completed = begin_until(&server, &run, 1, json!({"time":0.375}));
    let endpoint = &completed["endpoint"];
    assert_eq!(signal(endpoint, "later").to_bits(), 0.0_f64.to_bits());
    let write = &endpoint["experiment"]["latest"]["writes"][0];
    assert_eq!(
        write["previous"].as_f64().unwrap().to_bits(),
        (-0.0_f64).to_bits()
    );
    assert_eq!(
        write["value"].as_f64().unwrap().to_bits(),
        0.0_f64.to_bits()
    );
}

fn journal_experiment() -> (Value, Value) {
    (
        serde_json::from_str(include_str!("../examples/journal_pumps.json")).unwrap(),
        serde_json::from_str(include_str!("../examples/journal_pumps_experiment.json")).unwrap(),
    )
}

#[test]
fn journal_orders_exact_schedule_controls_and_alarms_after_fixed_and_adaptive_commits() {
    let server = Server::launch();
    let (model, experiment) = journal_experiment();
    for solver in ["euler", "rk4", "dopri5"] {
        let mut model = model.clone();
        let mut request =
            json!({"step_size": 0.75, "solver": solver, "events": true, "experiment": experiment});
        if solver == "dopri5" {
            model["definitions"]["decay"] = json!({
                "kind": "equation", "source": "x' = -8*x\ny = x", "inputs": [], "outputs": ["y"],
                "parameters": {}, "initial_state": {"x": 1}
            });
            model["root"]["instances"]["decay"] =
                json!({"definition": "decay", "parameters":{}, "initial_state":{}});
            request["adaptive"] = json!({
                "min_step": 0.0001, "max_step": 0.75, "abs_tol": 1e-9, "rel_tol": 1e-9
            });
        }
        request["model"] = model;
        let credentials = server.create_request(request);
        let startup = server.read(&credentials, "journal");
        assert_eq!(startup["records"], json!([]));
        assert_eq!(startup["alarms"][0]["state"], "inactive");
        let mut original = None;
        for generation in 0..=1 {
            let ack = server.control(
                &credentials,
                "start",
                Some(json!({
                    "steps":2048, "generation":generation, "until":{"time":1}
                })),
                202,
            );
            let receipt = wait_for_receipt(&server, &credentials, &ack);
            assert_eq!(receipt["status"], "completed", "{receipt}");
            if solver == "dopri5" {
                assert!(
                    receipt["endpoint"]["adaptive"]["rejected_steps"]
                        .as_u64()
                        .unwrap()
                        > 0
                );
            }
            let before = server.read(&credentials, "snapshot");
            let page = server.read(&credentials, "journal");
            assert_eq!(page["generation"], generation);
            assert_eq!(page["head_sequence"], 11);
            assert_eq!(page["next_sequence"], 11);
            let rows = page["records"].as_array().unwrap();
            let kinds = rows
                .iter()
                .map(|record| record["kind"].as_str().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(
                kinds,
                [
                    "schedule_applied",
                    "control_transition",
                    "alarm_raised",
                    "control_transition",
                    "control_transition",
                    "alarm_raised",
                    "schedule_applied",
                    "control_transition",
                    "control_transition",
                    "alarm_cleared",
                    "alarm_cleared"
                ]
            );
            assert_eq!(
                rows[1]["current"],
                json!({"mode": "armed", "deadline": 0.625})
            );
            assert_eq!(rows[3]["current"], json!({"mode": "on"}));
            assert_eq!(
                rows[4]["targets"][0]["instance"],
                json!(["Pump / A[1]", "Standby latch"])
            );
            assert_eq!(rows[7]["current"], json!({"mode": "off"}));
            for (index, row) in rows.iter().enumerate() {
                assert_eq!(row["sequence"], index);
                assert_eq!(row["basis"], "accepted");
                assert_eq!(
                    row["time"],
                    if index < 3 {
                        0.375
                    } else if index < 6 {
                        0.625
                    } else {
                        0.75
                    }
                );
                let page = server.read(
                    &credentials,
                    &format!("samples?index={}&limit=1", row["index"]),
                );
                assert_eq!(page["samples"][0]["time"], row["time"]);
                assert!(page["samples"][0]["signals"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|signal| signal["instance"] != json!(["Pump / B[2]"])
                        || signal["value"] == 0.0));
            }
            let second_page = server.read(&credentials, "journal?sequence=4&limit=2");
            assert_eq!(second_page["records"], Value::Array(rows[4..6].to_vec()));
            assert_eq!(second_page["next_sequence"], 6);
            assert_eq!(server.read(&credentials, "snapshot"), before);
            if let Some(original) = &original {
                for (earlier, later) in rows.iter().zip(original as &Vec<Value>) {
                    for field in ["sequence", "kind", "time", "index", "targets"] {
                        assert_eq!(earlier[field], later[field]);
                    }
                }
            } else {
                original = Some(rows.to_vec());
                server.control(&credentials, "restart", None, 200);
                let reset = server.read(&credentials, "journal?sequence=11&generation=0");
                assert_eq!(reset["reset"], true);
                assert_eq!(reset["head_sequence"], 0);
                assert_eq!(reset["generation"], 1);
            }
        }
    }
}

#[test]
fn journal_ignores_due_timer_pulses_and_failed_trials_and_records_exact_attempted_time() {
    let server = Server::launch();
    let (model, mut experiment) = journal_experiment();
    experiment["writes"][1]["time"] = json!(0.625);
    let credentials = server.create_request(json!({
        "model": model, "step_size": 1, "events": true, "experiment": experiment
    }));
    assert_eq!(
        begin_until(&server, &credentials, 10, json!({"time": 1}))["status"],
        "completed"
    );
    let page = server.read(&credentials, "journal");
    assert_eq!(page["head_sequence"], 6);
    let rows = page["records"].as_array().unwrap();
    assert!(rows.iter().all(|row| row["alarm"] != "Standby enabled"));
    assert_eq!(
        rows[4]["previous"],
        json!({"mode": "armed", "deadline": 0.625})
    );
    assert_eq!(rows[4]["current"], json!({"mode": "off"}));

    let credentials = server.create_request(json!({
        "model": model, "step_size": 1, "events": true, "experiment": experiment
    }));
    server.control(
        &credentials,
        "freeze",
        Some(json!({
            "instance": ["Pump / A[1]", "Primary available"], "frozen": true, "generation": 0
        })),
        200,
    );
    let receipt = begin_until(&server, &credentials, 10, json!({"time": 1}));
    assert_eq!(receipt["status"], "failed");
    let journal = server.read(&credentials, "journal");
    assert_eq!(journal["head_sequence"], 1);
    assert_eq!(journal["records"][0]["kind"], "batch_failed");
    assert_eq!(journal["records"][0]["time"], 0.0);
    assert_eq!(journal["records"][0]["index"], 0);
    assert_eq!(journal["records"][0]["attempted_time"], 0.375);
    assert_eq!(
        journal["records"][0]["targets"][0]["instance"],
        json!(["Pump / A[1]", "Primary available"])
    );
    server.control(
        &credentials,
        "freeze",
        Some(json!({
            "instance": ["Pump / A[1]", "Primary available"], "frozen": false, "generation": 0
        })),
        200,
    );
    assert_eq!(
        begin_until(&server, &credentials, 10, json!({"time": 1}))["status"],
        "completed"
    );
    assert_eq!(server.read(&credentials, "journal")["head_sequence"], 7);

    let model = json!({
        "version": 1,
        "definitions": {
            "ramp": {"kind":"equation", "source":"x' = 1\ny = x", "inputs":[], "outputs":["y"], "parameters":{}, "initial_state":{"x":0}},
            "fault": {"kind":"equation", "source":"y = u + 0/(u-0.5)", "inputs":["u"], "outputs":["y"],"parameters":{},"initial_state":{}},
            "relay": {"kind":"built_in", "operation":"hysteresis_relay", "inputs":["u"], "outputs":["y"], "parameters":{"lower":0.6,"upper":0.75,"initial":0},"initial_state":{}}
        },
        "root":{
            "instances": {"ramp":{"definition":"ramp","parameters":{},"initial_state":{}},"fault":{"definition":"fault","parameters":{},"initial_state":{}},"relay":{"definition":"relay","parameters":{},"initial_state":{}}},
            "connections": [
                {"source":{"instance":"ramp","port":"y"},"destination":{"instance":"fault","port":"u"}},
                {"source":{"instance":"fault","port":"y"},"destination":{"instance":"relay","port":"u"}}
            ]
        }
    });
    let credentials = server.create_request(json!({
        "model":model, "step_size":1, "events":true, "solver":"euler"
    }));
    assert_eq!(
        begin_until(&server, &credentials, 1, json!({"time":1}))["status"],
        "failed"
    );
    let row = &server.read(&credentials, "journal")["records"][0];
    assert_eq!(row["attempted_time"], 0.5);
    assert_eq!(row["targets"], json!([{"instance":["fault"],"member":"y"}]));
}

#[test]
fn journal_alarm_readback_retains_valid_truth_and_pages_eviction_and_oversize() {
    let server = Server::launch();
    let mut model = json!({
        "version":1,
        "definitions":{"src":{"kind":"built_in","operation":"constant","inputs":[],"outputs":["y"],"parameters":{"value":1},"initial_state":{}}},
        "root":{"instances":{"A":{"definition":"src","parameters":{},"initial_state":{}}},"connections":[]}
    });
    let alarm = json!({"name":"A alarm","signal":{"instance":["A"],"member":"y"}});
    let credentials = server.create_request(json!({
        "model":model, "step_size": 1, "events":true,
        "experiment":{"kind":"rt-sym-experiment","version":1,"writes":[],"alarms":[alarm,{"name":"Unknown","signal":{"instance":["absent"],"member":"y"}}]}
    }));
    let journal = server.read(&credentials, "journal");
    assert_eq!(journal["records"][0]["basis"], "startup");
    assert_eq!(journal["alarms"][1]["state"], "unavailable");
    let set = |value: f64| {
        server.control(
            &credentials,
            "parameter",
            Some(json!({
                "instance":["A"],"member":"value","value":value
            })),
            200,
        );
        server.read(&credentials, "journal")
    };
    assert_eq!(set(0.5)["alarms"][0]["state"], "unavailable");
    assert_eq!(set(1.0)["head_sequence"], 1);
    let page = set(0.0);
    assert_eq!(page["records"][1]["basis"], "live");
    assert_eq!(page["records"][1]["index"], 0);
    assert_eq!(page["records"][1]["kind"], "alarm_cleared");
    assert_eq!(server.read(&credentials, "snapshot")["sample_count"], 1);
    let zero = "journal/alarms?generation=0&index=0";
    let accepted = server.read(&credentials, zero);
    assert_eq!(
        accepted,
        json!({"generation":0,"index":0,"time":0.0,"alarms":[
            {"name":"A alarm","signal":{"instance":["A"],"member":"y"},"state":"active"},
            {"name":"Unknown","signal":{"instance":["absent"],"member":"y"},"state":"unavailable"}
        ]})
    );
    assert_eq!(
        server.request(
            "GET",
            &format!("{}/{zero}", credentials.path),
            Some(&credentials.controller),
            None
        ),
        (200, accepted.clone())
    );
    assert_eq!(
        server
            .request(
                "GET",
                &format!("{}/{zero}", credentials.path),
                Some("unrelated"),
                None
            )
            .0,
        401
    );
    assert_eq!(
        server
            .request(
                "GET",
                &format!("{}/journal/alarms?generation=0&index=1", credentials.path),
                Some(&credentials.observer),
                None,
            )
            .0,
        400
    );
    set(0.5);
    server.control(&credentials, "start", Some(json!({"steps": 1})), 202);
    server.wait_snapshot(&credentials, |snapshot| snapshot["mode"] == "paused");
    assert_eq!(
        server.read(&credentials, "journal/alarms?generation=0&index=1")["alarms"][0]["state"],
        "unavailable"
    );
    assert_eq!(server.read(&credentials, zero), accepted);
    server.control(&credentials, "restart", None, 200);
    assert_eq!(
        server.request(
            "GET",
            &format!("{}/{zero}", credentials.path),
            Some(&credentials.observer),
            None
        ),
        (
            409,
            json!({"generation":1,"error":"trace generation changed"})
        )
    );
    assert_eq!(
        server
            .request("GET", &format!("{}/journal", credentials.path), None, None)
            .0,
        401
    );
    assert_eq!(
        server
            .request(
                "GET",
                &format!("{}/journal?limit=129", credentials.path),
                Some(&credentials.observer),
                None
            )
            .0,
        422
    );
    for bad in [
        Value::Null,
        json!([[ "Alarm", {"instance":["A"],"member":"y"} ]]),
        json!([alarm, alarm]),
    ] {
        assert_eq!(server.request("POST", "/v1/runs", None, Some(json!({
            "model": model, "events":true, "step_size":1,
            "experiment":{"kind":"rt-sym-experiment","version":1,"writes":[],"alarms":bad}
        }))).0, 422);
    }

    for (width, expected_count) in [(12, Some(512)), (4100, None), (71000, Some(2))] {
        let name = "A".repeat(width);
        model["root"]["instances"] = json!({});
        model["root"]["instances"][&name] =
            json!({"definition":"src","parameters":{},"initial_state":{}});
        let credentials = server.create_request(json!({
            "model":model,"events":true,"step_size":1,
            "experiment":{"kind":"rt-sym-experiment","version":1,"writes":[],
                "alarms":[{"name":"A","signal":{"instance":[name],"member":"y"}}]}
        }));
        let edits = if width == 71000 { 1 } else { 522 };
        for index in 0..edits {
            server.control(
                &credentials,
                "parameter",
                Some(json!({
                    "instance":[name],"member":"value","value": index % 2
                })),
                200,
            );
        }
        let first = server.read(&credentials, "journal");
        let historical = server.read(&credentials, "journal/alarms?generation=0&index=0");
        assert_eq!(historical["alarms"][0]["state"], "active");
        assert_eq!(
            historical["alarms"][0]["signal"],
            json!({"instance":[name],"member":"y"})
        );
        let oldest = first["oldest_sequence"].as_u64().unwrap();
        let head = first["head_sequence"].as_u64().unwrap();
        let count = head - oldest;
        assert_eq!(head, edits as u64 + 1);
        if let Some(expected) = expected_count {
            assert_eq!(count, expected);
        } else {
            assert!(count > 128 && count < 512);
        }
        assert!(first.to_string().len() <= 256 * 1024);
        if width == 71000 {
            assert_eq!(first["records"][0]["omitted_details"], true);
            assert_eq!(first["records"][0]["omitted_targets"], 1);
        } else {
            assert_eq!(first["gap"], json!({"start":0,"end":oldest}));
            assert_eq!(first["records"][0]["sequence"], oldest);
            let mut next = first["next_sequence"].as_u64().unwrap();
            while next < head {
                let page = server.read(&credentials, &format!("journal?sequence={next}"));
                assert_eq!(page["gap"], Value::Null);
                assert_eq!(page["records"][0]["sequence"], next);
                assert!(page.to_string().len() <= 256 * 1024);
                let end = page["next_sequence"].as_u64().unwrap();
                assert!(end > next);
                next = end;
            }
        }
    }
}

#[test]
fn recorded_alarms_distinguish_dormant_interiors_from_effective_disabled_outputs() {
    let server = Server::launch();
    let mut model: Value =
        serde_json::from_str(include_str!("fixtures/disabled_branch.json")).unwrap();
    model["definitions"]["source"]["parameters"]["value"] = json!(1);
    let alarms = [
        ("Dormant", json!(["Shell", "Bypass", "Integral"]), "y"),
        ("Bypass", json!(["Shell", "Bypass"]), "out"),
        ("Zero", json!(["Shell", "Delay"]), "y"),
    ].map(|(name, instance, member)| json!({"name": name, "signal": {"instance": instance, "member": member}}));
    let run = server.create_request(json!({
        "model": model, "events": true, "step_size": 0.25,
        "experiment": {"kind": "rt-sym-experiment", "version": 1, "writes": [], "alarms": alarms}
    }));
    let recorded = server.read(&run, "journal/alarms?generation=0&index=0");
    assert_eq!(recorded["alarms"][0]["state"], "unavailable");
    assert_eq!(recorded["alarms"][1]["state"], "active");
    assert_eq!(recorded["alarms"][2]["state"], "inactive");
}

#[test]
fn pumping_station_example_serves_the_checked_in_diagram_and_separate_fault_plan() {
    let server = Server::launch();
    let (status, model) =
        server.request("GET", "/editor/examples/pumping-station.json", None, None);
    assert_eq!(status, 200);
    assert_eq!(
        model,
        serde_json::from_str::<Value>(include_str!("../examples/pumping_station.json")).unwrap()
    );
    assert!(model.get("writes").is_none());
    let (status, plan) = server.request(
        "GET",
        "/editor/examples/pumping-station-experiment.json",
        None,
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(
        plan,
        serde_json::from_str::<Value>(include_str!("../examples/pumping_station_experiment.json"))
            .unwrap()
    );
    let run = server.create_request(json!({
        "model": model, "experiment": plan, "solver": "rk4", "step_size": 1.0 / 64.0, "events": true
    }));
    let initial = server.read(&run, "snapshot");
    assert_eq!(initial["mode"], "paused");
    assert_eq!(initial["sample_count"], 1);
    assert_eq!(initial["experiment"]["applied_writes"], 0);
}

#[test]
fn three_reservoir_preset_serves_the_operator_diagram_and_separate_baseline() {
    let server = Server::launch();
    let (status, model) = server.request(
        "GET",
        "/editor/examples/three-reservoir-station.json",
        None,
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(
        model,
        serde_json::from_str::<Value>(include_str!("../examples/three_reservoir_station.json"))
            .unwrap()
    );
    assert!(model.get("writes").is_none());
    assert_eq!(
        model["operator_panel"]["cards"].as_array().unwrap().len(),
        3
    );
    let (status, plan) = server.request(
        "GET",
        "/editor/examples/three-reservoir-station-experiment.json",
        None,
        None,
    );
    assert_eq!(status, 200);
    assert_eq!(
        plan,
        serde_json::from_str::<Value>(include_str!(
            "../examples/three_reservoir_station_experiment.json"
        ))
        .unwrap()
    );
    let run = server.create_request(json!({
        "model": model, "experiment": plan, "solver": "rk4", "step_size": 1.0 / 64.0, "events": true
    }));
    let initial = server.read(&run, "snapshot");
    assert_eq!(initial["mode"], "paused");
    assert_eq!(initial["sample_count"], 1);
    assert_eq!(initial["experiment"]["applied_writes"], 0);
}

fn scenario() -> Value {
    let mut model = integrator_model();
    model["layout"] = json!({"root":{"integral":{"x":80,"y":120}}});
    model["metadata"] = json!({"readings":[0.25,"1e999"]});
    let source = json!({"instance":["source.with.dot"],"member":"y"});
    let mut plan = experiment_plan(json!([
        scheduled_parameter(0., &["source.with.dot"], "value", 0.),
        scheduled_parameter(0.375, &["source.with.dot"], "value", 1.),
        scheduled_parameter(0.75, &["source.with.dot"], "value", 0.)
    ]));
    plan["alarms"] = json!([{"name":"On","signal":source}]);
    json!({
        "kind":"rt-sym-scenario","version":1,"model":model,
        "settings":{"solver":"rk4","step_size":1.0,"events":true,"record_states":true,
            "end_time":1.0,"max_steps":3},
        "cases":[{"name":"Pulse","experiment":plan},
            {"name":"Idle","experiment":experiment_plan(json!([]))}],
        "checks":[
            {"kind":"min_high","name":"Width","signal":source,"seconds":0.5},
            {"kind":"range","name":"Integral","signal":{"instance":["integral"],"member":"y"},"min":0.0}
        ]
    })
}

const SCENARIO: &str = "/v1/scenarios/run?case=0";
const INSPECT: &str = "/v1/scenarios/run?case=0&inspect=true";

#[test]
fn scenario_replays_the_ordinary_trace_and_publishes_only_explicit_inspections() {
    let server = Server::launch();
    let unrelated = server.create(integrator_model(), 0.25);
    begin_until(&server, &unrelated, 2, json!({"time":0.5}));
    let snapshot = server.read(&unrelated, "snapshot");
    let trace = server.read(&unrelated, "samples");
    for (i, solver) in ["euler", "rk4", "dopri5"].into_iter().enumerate() {
        let mut body = scenario();
        body["settings"]["solver"] = json!(solver);
        if solver == "dopri5" {
            body["settings"]["adaptive"] =
                json!({"min_step":0.125,"max_step":1.0,"abs_tol":1e-6,"rel_tol":0.0});
        }
        let mut ordinary = body["settings"].clone();
        ordinary.as_object_mut().unwrap().remove("end_time");
        ordinary.as_object_mut().unwrap().remove("max_steps");
        ordinary["experiment"] = body["cases"][0]["experiment"].clone();
        ordinary["model"] = body["model"].clone();
        let run = server.create_request(ordinary);
        let done = begin_until(&server, &run, 3, json!({"time":1.0}));
        assert_eq!(done["stop_reason"]["kind"], "time_reached");

        let (status, private) = server.request("POST", SCENARIO, None, Some(body.clone()));
        assert_eq!(status, 200, "{private}");
        assert_eq!(private.as_object().unwrap().len(), 1);
        assert_eq!(
            server.request("POST", SCENARIO, None, Some(body.clone())),
            (200, private.clone())
        );
        let (status, inspected) = server.request("POST", INSPECT, None, Some(body.clone()));
        assert_eq!(status, 200, "{inspected}");
        let report = &private["report"];
        assert_eq!(&inspected["report"], report);
        assert_eq!(report["settings"], body["settings"]);
        assert_eq!(report["case_index"], 0);
        assert_eq!(report["name"], "Pulse");
        assert_eq!(report["stop_reason"], "time_reached");
        assert_eq!(report["complete"], true);
        assert_eq!(report["sample_count"], 4);
        assert_eq!(report["end_time"], 1.0);
        assert_eq!(report["checks"][0]["check"], body["checks"][0]);
        assert_eq!(report["checks"][0]["status"], "fail");
        assert_eq!(report["checks"][1]["status"], "pass");
        assert!(report["text"].as_str().unwrap().ends_with('\n'));
        assert!(report.get("reason").is_none());
        assert_eq!(inspected["created"]["run_id"], 3 + i * 2);
        let kept = Server::credentials(&inspected["created"]);
        for secret in [
            &kept.controller,
            &kept.observer,
            "run_id",
            "run_scope",
            "http://",
        ] {
            assert!(!report.to_string().contains(secret));
        }
        for resource in ["snapshot", "model", "samples", "journal"] {
            assert_eq!(server.read(&kept, resource), server.read(&run, resource));
        }
        assert_eq!(server.read(&kept, "snapshot")["mode"], "paused");
        let evidence = &report["checks"][0]["first_violation"];
        assert_eq!(evidence["duration"], 0.375);
        for (role, index) in [("origin", 1), ("failure", 2)] {
            let row = &evidence[role];
            assert_eq!(row["index"], index);
            let query = json!({"generation":0,"index":index,"signals":[row["signal"]],
                "states":[{"instance":["integral"],"member":"x"}]});
            let frame = server.control(&kept, "samples/frame", Some(query.clone()), 200);
            assert_eq!(
                frame,
                server.control(&run, "samples/frame", Some(query), 200)
            );
            assert_eq!(frame["time"], row["time"]);
            assert_eq!(frame["signals"][0]["value"], row["value"]);
            assert!(frame["states"][0]["value"].is_number());
        }
    }
    assert_eq!(server.read(&unrelated, "snapshot"), snapshot);
    assert_eq!(server.read(&unrelated, "samples"), trace);
}

#[test]
fn scenario_keeps_prefix_failures_and_incomplete_coverage_after_early_stops() {
    let server = Server::launch();
    for stop in ["step_limit", "failed"] {
        let mut body = scenario();
        if stop == "step_limit" {
            body["settings"]["max_steps"] = json!(2);
        } else {
            body["model"]["definitions"]["guard"] = json!({"kind":"equation","inputs":["u"],"outputs":["y"],
                "source":"y = 1/(u-2)","parameters":{},"initial_state":{}});
            body["model"]["root"]["instances"]["guard"] =
                json!({"definition":"guard","parameters":{},"initial_state":{}});
            body["model"]["root"]["connections"].as_array_mut().unwrap().push(json!({
                "source":{"instance":"source.with.dot","port":"y"},"destination":{"instance":"guard","port":"u"}
            }));
            body["cases"][0]["experiment"]["writes"]
                .as_array_mut()
                .unwrap()
                .push(scheduled_parameter(
                    0.875,
                    &["source.with.dot"],
                    "value",
                    2.,
                ));
        }
        let (status, response) = server.request("POST", INSPECT, None, Some(body));
        assert_eq!(status, 200, "{response}");
        let report = &response["report"];
        assert_eq!(report["complete"], false);
        assert_eq!(report["stop_reason"], stop);
        assert_eq!(report["end_time"], 0.75);
        assert_eq!(report["sample_count"], 3);
        assert_eq!(report["checks"][0]["status"], "fail");
        assert_eq!(
            report["checks"][0]["first_violation"]["failure"]["index"],
            2
        );
        assert_eq!(report["checks"][1]["status"], "inconclusive");
        for check in report["checks"].as_array().unwrap() {
            assert!(check["reason"].as_str().unwrap().contains(stop));
        }
        let kept = Server::credentials(&response["created"]);
        let paused = server.read(&kept, "snapshot");
        assert_eq!(paused["mode"], "paused");
        assert_eq!(paused["sample_count"], 3);
        if stop == "failed" {
            assert!(report["reason"]
                .as_str()
                .unwrap()
                .contains("division by zero"));
            assert_eq!(paused["failure"], report["reason"]);
            assert_eq!(paused["experiment"]["next_time"], 0.875);
            let journal = server.read(&kept, "journal");
            let record = journal["records"].as_array().unwrap().last().unwrap();
            assert_eq!(record["kind"], "batch_failed");
            assert_eq!(record["index"], 2);
        }
    }
}

#[test]
fn scenario_validates_the_file_but_resolves_owners_only_for_the_selected_plan() {
    let server = Server::launch();
    for query in [
        "",
        "?case=-1",
        "?case=2",
        "?case=0&case=1",
        "?case=0&inspect=1",
        "?case=0&run_id=1",
    ] {
        let path = format!("/v1/scenarios/run{query}");
        let (status, error) = server.request("POST", &path, None, Some(scenario()));
        assert_eq!(status, 400, "{path}: {error}");
        assert!(error["error"].is_string());
    }
    let invalid = |body: Value| {
        let (status, error) = server.request("POST", INSPECT, None, Some(body));
        assert_eq!(status, 422, "{error}");
        assert!(error["error"].is_string());
    };
    for (path, value) in [
        ("/kind", json!("rt-sym-experiment")),
        ("/version", json!(2)),
        ("/version", json!(true)),
        ("/settings", json!(["rk4", 1, null, true, true, 1, 3])),
        ("/settings/solver", json!("dopri5")),
        ("/settings/events", json!(false)),
        ("/settings/record_states", json!(0)),
        ("/settings/step_size", json!(0)),
        ("/settings/end_time", json!(-1)),
        ("/settings/max_steps", json!(0)),
        ("/settings/max_steps", json!(10001)),
        ("/settings/max_steps", json!(1.5)),
        ("/cases", json!([])),
        ("/cases/0", json!(["Pulse", experiment_plan(json!([]))])),
        ("/cases/1/name", json!("Pulse")),
        ("/cases/1/name", json!("  \t")),
        ("/cases/1/name", json!("é".repeat(81))),
        ("/cases/1/experiment/version", json!(2)),
        ("/cases/1/experiment/writes", json!(null)),
        ("/checks", json!([])),
        ("/checks/1/name", json!("Width")),
        ("/checks/0/signal", json!([["source.with.dot"], "y"])),
        ("/checks/0/signal/member", json!("x".repeat(65536))),
    ] {
        let mut body = scenario();
        *body.pointer_mut(path).unwrap() = value;
        invalid(body);
    }
    for path in ["", "/settings", "/cases/0", "/checks/0", "/checks/0/signal"] {
        let mut body = scenario();
        body.pointer_mut(path).unwrap()["run_id"] = json!(42);
        invalid(body);
    }
    let mut body = scenario();
    body["settings"]["adaptive"] =
        json!({"min_step":0.1,"max_step":1.0,"abs_tol":1e-6,"rel_tol":0.0});
    invalid(body.clone());
    body["settings"]["solver"] = json!("dopri5");
    body["settings"]["adaptive"]
        .as_object_mut()
        .unwrap()
        .remove("abs_tol");
    invalid(body);

    // The same spelling is fine in a string, but a nonfinite number in
    // metadata must fail before inspection can publish a run.
    let nonfinite = scenario().to_string().replace(r#""1e999""#, "1e999");
    assert_eq!(
        server
            .request_json_text("POST", INSPECT, None, Some(&nonfinite))
            .0,
        422
    );

    let mut body = scenario();
    body["cases"][0]["experiment"]["writes"][0]["target"]["path"] = json!(["unknown"]);
    invalid(body.clone());
    let (status, result) = server.request(
        "POST",
        "/v1/scenarios/run?case=1&inspect=true",
        None,
        Some(body),
    );
    assert_eq!(status, 200, "{result}");
    assert_eq!(result["report"]["case_index"], 1);
    assert_eq!(result["report"]["name"], "Idle");
    assert_eq!(result["report"]["checks"][0]["status"], "inconclusive");
    assert_eq!(result["created"]["run_id"], 1);
}

#[test]
fn scenario_limits_bound_requests_and_private_recording() {
    let server = Server::launch();
    let mut body = scenario();
    body["cases"] = Value::Array(
        (0..16)
            .map(|i| {
                json!({
                    "name":format!("case {i}"),"experiment":experiment_plan(json!([]))
                })
            })
            .collect(),
    );
    body["checks"] = Value::Array((0..32).map(|i| json!({
        "kind":"range","name":format!("check {i}"),"signal":{"instance":["integral"],"member":"y"},"max":0.0
    })).collect());
    body["cases"][0]["name"] = json!("é".repeat(80));
    body["checks"][0]["name"] = json!("é".repeat(80));
    for field in ["cases", "checks"] {
        let mut too_many = body.clone();
        let mut extra = body[field][0].clone();
        extra["name"] = json!("Extra");
        too_many[field].as_array_mut().unwrap().push(extra);
        assert_eq!(server.request("POST", INSPECT, None, Some(too_many)).0, 422);
    }
    let mut data = body.to_string();
    data.push_str(&" ".repeat(2 * 1024 * 1024 - data.len()));
    let (status, response) = server.request_json_text("POST", SCENARIO, None, Some(&data));
    assert_eq!(status, 200, "{response}");
    assert_eq!(response["report"]["checks"].as_array().unwrap().len(), 32);
    assert!(response["report"].to_string().len() <= 1024 * 1024);
    data.push(' ');
    assert_eq!(
        server
            .request_json_text("POST", INSPECT, None, Some(&data))
            .0,
        413
    );
    assert_eq!(server.create(integrator_model(), 0.5).path, "/v1/runs/1");
}
