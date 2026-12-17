use axum::http::header;
use axum::routing::get;
use axum::Router;

pub(super) fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    Router::new()
        .route(
            "/playback/cursor.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("playback/cursor.js"),
                )
            }),
        )
        .route(
            "/playback/transport.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("playback/transport.js"),
                )
            }),
        )
        .route(
            "/playback/style.css",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    include_str!("playback/style.css"),
                )
            }),
        )
}
