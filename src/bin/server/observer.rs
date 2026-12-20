use axum::http::header;
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;

pub(super) fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/observer", get(page))
        .route("/editor/monitor", get(monitor))
        .route("/editor/scope", get(page))
        .route("/observer/app.js", get(script))
        .route("/observer/baseline.js", get(baseline_script))
        .route("/observer/measurements.js", get(measurements_script))
        .route("/observer/plot.js", get(plot_script))
        .route("/observer/chart.js", get(chart_script))
        .route("/observer/phase.js", get(phase_script))
        .route("/observer/phase-chart.js", get(phase_chart_script))
        .route("/observer/phase-view.js", get(phase_view_script))
        .route("/observer/readings.js", get(readings_script))
        .route("/observer/host.js", get(host_script))
        .route("/observer/plot-tools.js", get(plot_tools_script))
        .route("/observer/host.css", get(host_styles))
        .route("/observer/plot-tools.css", get(plot_tools_styles))
        .route("/observer/style.css", get(styles))
}

async fn page() -> impl IntoResponse {
    html("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
}

async fn monitor() -> impl IntoResponse {
    html("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
}

fn html(policy: &'static str) -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CONTENT_SECURITY_POLICY, policy),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        include_str!("observer/index.html"),
    )
}

async fn script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/app.js"),
    )
}

async fn baseline_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/baseline.js"),
    )
}

async fn plot_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/plot.js"),
    )
}

async fn measurements_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/measurements.js"),
    )
}

async fn styles() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("observer/style.css"),
    )
}

async fn chart_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/chart.js"),
    )
}

async fn readings_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/readings.js"),
    )
}

async fn phase_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/phase.js"),
    )
}

async fn phase_view_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/phase-view.js"),
    )
}

async fn phase_chart_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/phase-chart.js"),
    )
}

async fn host_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/host.js"),
    )
}

async fn plot_tools_script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("observer/plot-tools.js"),
    )
}

async fn host_styles() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("observer/host.css"),
    )
}

async fn plot_tools_styles() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("observer/plot-tools.css"),
    )
}
