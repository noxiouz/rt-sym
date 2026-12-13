//! Loopback-only read service for an external C host's observation pipe.
#[path = "observe_native/feed.rs"]
mod feed;

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{routing::get, Router};
use feed::{Feed, MAX_INDEX};
use serde::Deserialize;
use std::io::{self, Write};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

struct Observer {
    session: String,
    credential: String,
    feed: Mutex<Feed>,
}

impl Observer {
    fn permits(&self, session: &str, headers: &HeaderMap) -> bool {
        let Some(bearer) = headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
        else {
            return false;
        };
        session == self.session
            && bearer.len() == self.credential.len()
            && bearer
                .bytes()
                .zip(self.credential.bytes())
                .fold(0, |result, (left, right)| result | (left ^ right))
                == 0
    }
}

fn responses(observer: Arc<Observer>) -> Router {
    Router::new()
        .route("/native-observer", get(page))
        .route(
            "/native-observer/app.js",
            get(|| async { javascript(include_str!("observe_native/app.js")) }),
        )
        .route(
            "/native-observer/samples.js",
            get(|| async { javascript(include_str!("observe_native/samples.js")) }),
        )
        .route(
            "/native-observer/style.css",
            get(|| async { styles(include_str!("observe_native/style.css")) }),
        )
        .route(
            "/observer/chart.js",
            get(|| async { javascript(include_str!("server/observer/chart.js")) }),
        )
        .route(
            "/observer/plot.js",
            get(|| async { javascript(include_str!("server/observer/plot.js")) }),
        )
        .route(
            "/observer/readings.js",
            get(|| async { javascript(include_str!("server/observer/readings.js")) }),
        )
        .route(
            "/editor/model.js",
            get(|| async { javascript(include_str!("server/editor/model.js")) }),
        )
        .route(
            "/observer/style.css",
            get(|| async { styles(include_str!("server/observer/style.css")) }),
        )
        .route("/v1/native/{session}/metadata", get(metadata))
        .route("/v1/native/{session}/samples", get(samples))
        .with_state(observer)
        .layer(axum::middleware::map_response(
            |mut response: Response| async {
                response
                    .headers_mut()
                    .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                response
            },
        ))
}

async fn page() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CONTENT_SECURITY_POLICY, POLICY),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        include_str!("observe_native/index.html"),
    )
}

fn javascript(source: &'static str) -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        source,
    )
}

fn styles(source: &'static str) -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], source)
}

async fn metadata(
    State(observer): State<Arc<Observer>>,
    Path(session): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !observer.permits(&session, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    (
        [(header::CONTENT_TYPE, "application/json")],
        observer.feed.lock().unwrap().metadata(),
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    after: Option<u64>,
}

async fn samples(
    State(observer): State<Arc<Observer>>,
    Path(session): Path<String>,
    headers: HeaderMap,
    Query(cursor): Query<Cursor>,
) -> Response {
    if !observer.permits(&session, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if cursor.after.is_some_and(|after| after > MAX_INDEX) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let feed = observer.feed.lock().unwrap();
    (
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (HeaderName::from_static("x-rt-sym-feed"), feed.status()),
        ],
        feed.samples(cursor.after),
    )
        .into_response()
}

fn random_hex<const N: usize>() -> io::Result<String> {
    use std::fmt::Write;
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|error| {
        io::Error::other(format!("could not create observation credentials: {error}"))
    })?;
    let mut hex = String::with_capacity(2 * N);
    for byte in bytes {
        write!(&mut hex, "{byte:02x}").unwrap();
    }
    Ok(hex)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let address: SocketAddr = match args.as_slice() {
        [] => "127.0.0.1:0".parse()?,
        [flag] if flag == "--help" || flag == "-h" => {
            println!("usage: rt-sym-observe-native [--listen LOOPBACK:PORT]");
            return Ok(());
        }
        [flag, address] if flag == "--listen" => address.parse()?,
        _ => return Err("usage: rt-sym-observe-native [--listen LOOPBACK:PORT]".into()),
    };
    if !address.ip().is_loopback() {
        return Err("native observation requires a loopback address".into());
    }
    let listener = tokio::net::TcpListener::bind(address).await?;
    let observer = Arc::new(Observer {
        session: random_hex::<16>()?,
        credential: random_hex::<32>()?,
        feed: Mutex::new(Feed::default()),
    });
    println!("Observer http://{}/native-observer", listener.local_addr()?);
    println!("Session {}", observer.session);
    println!("View credential {}", observer.credential);
    io::stdout().flush()?;

    let reader = observer.clone();
    std::thread::spawn(move || {
        if let Err(error) = feed::receive(io::stdin().lock(), &reader.feed) {
            eprintln!("Native observation input ended with an error: {error}");
        }
    });
    axum::serve(listener, responses(observer))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
