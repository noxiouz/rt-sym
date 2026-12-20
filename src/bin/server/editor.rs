use axum::extract::Path;

use axum::http::header;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;

pub(super) fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/panel/{asset}", get(panel_asset))
        .route("/editor", get(page))
        .route("/editor/examples/dc-motor.json", get(dc_motor))
        .route("/editor/examples/pump-tank.json", get(pump_tank))
        .route("/editor/examples/phase-portrait.json", get(phase_example))
        .route(
            "/editor/examples/operator-panel.json",
            get(operator_example),
        )
        .route(
            "/editor/examples/pumping-station.json",
            get(pumping_station),
        )
        .route(
            "/editor/examples/pumping-station-experiment.json",
            get(pumping_experiment),
        )
        .route(
            "/editor/examples/three-reservoir-station.json",
            get(three_reservoir_station),
        )
        .route(
            "/editor/examples/three-reservoir-station-experiment.json",
            get(three_reservoir_experiment),
        )
        .route("/editor/block-library.json", get(block_catalog))
        .route("/editor/app.js", get(script))
        .route("/editor/tools.js", get(tools_script))
        .route(
            "/editor/definition-preview.js",
            get(definition_preview_script),
        )
        .route("/editor/equation.js", get(equation_script))
        .route("/editor/transfer.js", get(transfer_script))
        .route("/editor/subsystem-ports.js", get(subsystem_ports_script))
        .route(
            "/editor/subsystem-parameter-editor.js",
            get(subsystem_parameter_script),
        )
        .route("/editor/sampled-signal.js", get(sampled_signal_script))
        .route(
            "/editor/project-variables.js",
            get(project_variables_script),
        )
        .route("/editor/history.js", get(history_script))
        .route("/editor/run-strip.js", get(run_strip_script))
        .route("/editor/run-until.js", get(run_until_script))
        .route("/editor/simulation-speed.js", get(simulation_speed_script))
        .route("/editor/checkpoints.js", get(checkpoint_script))
        .route("/editor/experiment.js", get(experiment_script))
        .route("/editor/scenarios.js", get(scenarios_script))
        .route("/editor/scenario-model.js", get(scenario_model_script))
        .route(
            "/editor/scenario-inspection.js",
            get(scenario_inspection_script),
        )
        .route("/editor/model.js", get(model_script))
        .route("/editor/library.js", get(library_script))
        .route("/editor/layout.js", get(layout_script))
        .route("/editor/viewport.js", get(viewport_script))
        .route("/editor/navigation.js", get(navigation_script))
        .route("/editor/signal-path.js", get(signal_path_script))
        .route("/editor/wiring.js", get(wiring_script))
        .route("/editor/style.css", get(styles))
}

async fn panel_asset(Path(asset): Path<String>) -> axum::response::Response {
    let (kind, content) = match asset.as_str() {
        "model.js" => ("text/javascript", include_str!("panel/model.js")),
        "readback.js" => ("text/javascript", include_str!("panel/readback.js")),
        "view.js" => ("text/javascript", include_str!("panel/view.js")),
        "editor.js" => ("text/javascript", include_str!("panel/editor.js")),
        "control-client.js" => ("text/javascript", include_str!("panel/control-client.js")),
        "control-view.js" => ("text/javascript", include_str!("panel/control-view.js")),
        "style.css" => ("text/css", include_str!("panel/style.css")),
        _ => return axum::http::StatusCode::NOT_FOUND.into_response(),
    };
    ([(header::CONTENT_TYPE, kind)], content).into_response()
}

async fn operator_example() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/operator_panel.json"),
    )
}

async fn phase_example() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/phase_portrait.json"),
    )
}

async fn dc_motor() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/dc_motor.json"),
    )
}

async fn pump_tank() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/pump_tank.json"),
    )
}

async fn pumping_station() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/pumping_station.json"),
    )
}

async fn pumping_experiment() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/pumping_station_experiment.json"),
    )
}

async fn three_reservoir_station() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/three_reservoir_station.json"),
    )
}

async fn three_reservoir_experiment() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../examples/three_reservoir_station_experiment.json"),
    )
}

async fn block_catalog() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("../../../python/rt_sym/block_library.json"),
    )
}

async fn page() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        include_str!("editor/index.html"),
    )
}

async fn script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/app.js"),
    )
}

async fn tools_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/tools.js"),
    )
}

async fn model_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/model.js"),
    )
}

async fn library_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/library.js"),
    )
}

async fn layout_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/layout.js"),
    )
}

async fn viewport_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/viewport.js"),
    )
}

async fn navigation_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/navigation.js"),
    )
}

async fn signal_path_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/signal-path.js"),
    )
}

async fn wiring_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/wiring.js"),
    )
}

async fn definition_preview_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/definition-preview.js"),
    )
}

async fn equation_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/equation.js"),
    )
}

async fn transfer_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/transfer.js"),
    )
}

async fn subsystem_ports_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/subsystem-ports.js"),
    )
}

async fn subsystem_parameter_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/subsystem-parameter-editor.js"),
    )
}

async fn sampled_signal_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/sampled-signal.js"),
    )
}

async fn history_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/history.js"),
    )
}

async fn project_variables_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/project-variables.js"),
    )
}

async fn run_strip_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/run-strip.js"),
    )
}

async fn run_until_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/run-until.js"),
    )
}

async fn simulation_speed_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/simulation-speed.js"),
    )
}

async fn checkpoint_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/checkpoints.js"),
    )
}

async fn experiment_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/experiment.js"),
    )
}

async fn scenarios_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/scenarios.js"),
    )
}

async fn scenario_model_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/scenario-model.js"),
    )
}

async fn scenario_inspection_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("editor/scenario-inspection.js"),
    )
}

async fn styles() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("editor/style.css"),
    )
}
