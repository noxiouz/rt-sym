//! Loopback observation and optional control for an external C host.
#[path = "observe_native/control.rs"]
mod control;
#[path = "observe_native/feed.rs"]
mod feed;

use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{
    routing::{get, post},
    Router,
};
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
    control: Option<Arc<control::Control>>,
}

fn credential_matches(headers: &HeaderMap, credential: &str) -> bool {
    let Some(bearer) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
    else {
        return false;
    };
    secret_matches(bearer, credential)
}

fn secret_matches(candidate: &str, credential: &str) -> bool {
    candidate.len() == credential.len()
        && candidate
            .bytes()
            .zip(credential.bytes())
            .fold(0, |result, (left, right)| result | (left ^ right))
            == 0
}

impl Observer {
    fn permits(&self, session: &str, headers: &HeaderMap) -> bool {
        session == self.session && credential_matches(headers, &self.credential)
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
            "/native-observer/control.js",
            get(|| async { javascript(include_str!("observe_native/control.js")) }),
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
            "/mimic/model.js",
            get(|| async { javascript(include_str!("server/mimic/model.js")) }),
        )
        .route(
            "/observer/style.css",
            get(|| async { styles(include_str!("server/observer/style.css")) }),
        )
        .route("/v1/native/{session}/host", get(control::host_status))
        .route("/v1/native/{session}/control/lease", post(control::lease))
        .route("/v1/native/{session}/control/renew", post(control::renew))
        .route(
            "/v1/native/{session}/control/command",
            post(control::command),
        )
        .layer(DefaultBodyLimit::max(1024))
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
        observer
            .feed
            .lock()
            .unwrap()
            .metadata(observer.control.is_some()),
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

fn main() -> Result<(), Box<dyn std::error::Error>> {
    const USAGE: &str =
        "usage: rt-sym-observe-native [--listen LOOPBACK:PORT] [--control-fd INHERITED_FD]";
    let mut args = std::env::args().skip(1);
    let mut address: SocketAddr = "127.0.0.1:0".parse()?;
    let mut fd = None;
    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--help" | "-h" => {
                println!("{USAGE}");
                return Ok(());
            }
            "--listen" => address = args.next().ok_or(USAGE)?.parse()?,
            "--control-fd" if fd.is_none() => {
                let descriptor = args.next().ok_or(USAGE)?.parse::<i32>()?;
                if descriptor < 3 {
                    return Err("control requires a dedicated inherited socket descriptor".into());
                }
                fd = Some(descriptor);
            }
            _ => return Err(USAGE.into()),
        }
    }
    if !address.ip().is_loopback() {
        return Err("native observation requires a loopback address".into());
    }
    let inherited = fd.map(control::prepare).transpose()?;
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(serve(address, inherited))
}

async fn serve(
    address: SocketAddr,
    inherited: Option<control::InheritedControl>,
) -> Result<(), Box<dyn std::error::Error>> {
    let listener = tokio::net::TcpListener::bind(address).await?;
    let session = random_hex::<16>()?;
    let credential = random_hex::<32>()?;
    println!("Observer http://{}/native-observer", listener.local_addr()?);
    println!("Session {session}");
    println!("View credential {credential}");
    io::stdout().flush()?;
    let observer = Arc::new(Observer {
        session,
        credential,
        feed: Mutex::new(Feed::default()),
        control: inherited.map(control::connect).transpose()?,
    });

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

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn serves_the_viewers_transitive_model_assets() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let observer = Arc::new(Observer {
            session: String::new(),
            credential: String::new(),
            feed: Mutex::default(),
            control: None,
        });
        let server = tokio::spawn(async move { axum::serve(listener, responses(observer)).await });
        for (path, dependency) in [
            ("/native-observer/app.js", "/observer/readings.js"),
            ("/observer/readings.js", "/editor/model.js"),
            ("/editor/model.js", "../mimic/model.js"),
            ("/mimic/model.js", "export function validateMimic"),
        ] {
            let mut socket = tokio::net::TcpStream::connect(address).await.unwrap();
            socket
                .write_all(
                    format!("GET {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n")
                        .as_bytes(),
                )
                .await
                .unwrap();
            let mut response = String::new();
            socket.read_to_string(&mut response).await.unwrap();
            assert!(response.starts_with("HTTP/1.1 200 "), "{path}: {response}");
            assert!(response.contains("content-type: text/javascript"));
            assert!(response.contains(dependency));
        }
        server.abort();
    }
}
