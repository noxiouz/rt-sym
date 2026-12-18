use axum::http::header;
use axum::routing::get;
use axum::Router;

pub(super) fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route("/mimic/model.js", script(include_str!("mimic/model.js")))
        .route(
            "/mimic/symbol-svg.js",
            script(include_str!("mimic/symbol-svg.js")),
        )
        .route(
            "/mimic/symbol-view.js",
            script(include_str!("mimic/symbol-view.js")),
        )
        .route(
            "/mimic/bindings.js",
            script(include_str!("mimic/bindings.js")),
        )
        .route(
            "/mimic/controls.js",
            script(include_str!("mimic/controls.js")),
        )
        .route(
            "/mimic/control-view.js",
            script(include_str!("mimic/control-view.js")),
        )
        .route(
            "/mimic/equipment.js",
            script(include_str!("mimic/equipment.js")),
        )
        .route("/mimic/motion.js", script(include_str!("mimic/motion.js")))
        .route(
            "/mimic/equipment-card.js",
            script(include_str!("mimic/equipment-card.js")),
        )
        .route(
            "/mimic/equipment-history.js",
            script(include_str!("mimic/equipment-history.js")),
        )
        .route(
            "/mimic/readings.js",
            script(include_str!("mimic/readings.js")),
        )
        .route(
            "/mimic/presentation.js",
            script(include_str!("mimic/presentation.js")),
        )
        .route(
            "/mimic/rule-editor.js",
            script(include_str!("mimic/rule-editor.js")),
        )
        .route(
            "/mimic/detail-editor.js",
            script(include_str!("mimic/detail-editor.js")),
        )
        .route(
            "/mimic/motion-editor.js",
            script(include_str!("mimic/motion-editor.js")),
        )
        .route(
            "/mimic/pump-diagnostics.js",
            script(include_str!("mimic/pump-diagnostics.js")),
        )
        .route(
            "/mimic/pump-diagnostics-view.js",
            script(include_str!("mimic/pump-diagnostics-view.js")),
        )
        .route(
            "/mimic/diagnostics-editor.js",
            script(include_str!("mimic/diagnostics-editor.js")),
        )
        .route("/mimic/view.js", script(include_str!("mimic/view.js")))
        .route("/mimic/editor.js", script(include_str!("mimic/editor.js")))
        .route(
            "/mimic/style.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("mimic/style.css"),
                )
            }),
        )
}

fn script<S: Clone + Send + Sync + 'static>(
    source: &'static str,
) -> axum::routing::MethodRouter<S> {
    get(move || async move {
        (
            [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
            source,
        )
    })
}
