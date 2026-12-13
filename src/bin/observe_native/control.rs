use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{mpsc, watch};

use super::{credential_matches, random_hex, Observer};
use crate::feed::{MAX_INDEX, PAYLOAD_LIMIT};

const ACQUIRE: u16 = 2;
const RENEW: u16 = 3;
const PAUSE: u16 = 4;
const STEP: u16 = 5;

#[derive(Clone, Copy, PartialEq, Eq)]
struct Command {
    action: u16,
    epoch: u64,
    lease: u64,
    request: u64,
}

struct Reply {
    state: u32,
    epoch: u64,
    lease: u64,
    request: u64,
    revision: u64,
    action: u16,
    result: u16,
    abi_status: u32,
    row: Vec<u8>,
}

impl Reply {
    fn granted(&self) -> bool {
        self.state & 1 != 0
    }

    fn mode(&self) -> &'static str {
        if self.state & 2 != 0 {
            "paused"
        } else {
            "running"
        }
    }
}

struct Pending {
    command: Command,
    reply: watch::Sender<Option<Arc<Reply>>>,
}

#[derive(Default)]
struct Host {
    lost: bool,
    latest: Option<Arc<Reply>>,
    credential: Option<String>,
    next_lease: u64,
    lease_handle: Option<String>,
    pending: Option<Pending>,
    receipt: Option<(Command, Arc<Reply>)>,
}

pub struct Control {
    host: Mutex<Host>,
    requests: mpsc::Sender<Command>,
}

impl Control {
    fn accept(&self, reply: Reply) -> std::io::Result<()> {
        let mut host = self.host.lock().unwrap();
        let reply = Arc::new(reply);
        if host
            .latest
            .as_ref()
            .is_none_or(|latest| reply.revision >= latest.revision)
        {
            let new_grant = reply.granted()
                && host
                    .latest
                    .as_ref()
                    .is_none_or(|latest| !latest.granted() || latest.epoch != reply.epoch);
            if new_grant {
                let token = random_hex::<32>()?;
                println!("Control credential {token}");
                host.credential = Some(token);
            } else if !reply.granted() {
                host.credential = None;
            }
            if host
                .latest
                .as_ref()
                .is_some_and(|latest| latest.epoch != reply.epoch || latest.lease != reply.lease)
            {
                host.receipt = None;
                host.lease_handle = None;
            }
            host.latest = Some(reply.clone());
        }
        if reply.action != 0 {
            let pending = host
                .pending
                .take()
                .filter(|pending| {
                    pending.command.action == reply.action
                        && pending.command.request == reply.request
                })
                .ok_or_else(|| std::io::Error::other("unexpected native owner response"))?;
            if pending.command.action == ACQUIRE
                && reply.result == 0
                && pending.command.lease == reply.lease
                && pending.command.epoch == reply.epoch
            {
                host.lease_handle = Some(random_hex::<16>()?);
            }
            if pending.command.action >= PAUSE
                && matches!(reply.result, 0 | 4 | 5)
                && host.latest.as_ref().is_some_and(|latest| {
                    latest.epoch == pending.command.epoch && latest.lease == pending.command.lease
                })
            {
                host.receipt = Some((pending.command, reply.clone()));
            }
            let _ = pending.reply.send(Some(reply));
        }
        Ok(())
    }

    fn disconnect(&self) {
        let mut host = self.host.lock().unwrap();
        host.lost = true;
        host.credential = None;
        host.lease_handle = None;
        host.pending = None;
        host.receipt = None;
    }

    fn queue(
        &self,
        headers: &HeaderMap,
        action: u16,
        handle: Option<&str>,
        request: u64,
    ) -> Result<watch::Receiver<Option<Arc<Reply>>>, StatusCode> {
        let mut host = self.host.lock().unwrap();
        if !host
            .credential
            .as_ref()
            .is_some_and(|token| credential_matches(headers, token))
        {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let latest = host
            .latest
            .as_ref()
            .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
        let epoch = latest.epoch;
        if action == ACQUIRE && (latest.lease != 0 || host.pending.is_some()) {
            return Err(StatusCode::CONFLICT);
        }
        let current_lease = latest.lease;
        if action != ACQUIRE
            && (current_lease == 0
                || host.lease_handle.as_ref().is_none_or(|expected| {
                    !handle.is_some_and(|handle| super::secret_matches(handle, expected))
                }))
        {
            return Err(StatusCode::CONFLICT);
        }
        let lease = if action == ACQUIRE {
            host.next_lease = host
                .next_lease
                .checked_add(1)
                .filter(|lease| *lease <= MAX_INDEX)
                .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
            host.next_lease
        } else {
            current_lease
        };
        let command = Command {
            action,
            epoch,
            lease,
            request,
        };
        if action >= PAUSE {
            if let Some((prior, receipt)) = &host.receipt {
                if command == *prior {
                    return Ok(watch::channel(Some(receipt.clone())).1);
                }
                if request <= prior.request {
                    return Err(StatusCode::CONFLICT);
                }
            }
        }
        if let Some(pending) = &host.pending {
            return if pending.command == command {
                Ok(pending.reply.subscribe())
            } else {
                Err(StatusCode::CONFLICT)
            };
        }
        let (reply, receiver) = watch::channel(None);
        self.requests
            .try_send(command)
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        host.pending = Some(Pending { command, reply });
        Ok(receiver)
    }
}

fn response(session: &str, host: &Host, reply: Option<&Reply>, receipt: bool) -> Response {
    let mut result = if let Some(reply) = reply {
        (
            [(header::CONTENT_TYPE, "application/octet-stream")],
            reply.row.clone(),
        )
            .into_response()
    } else {
        Vec::<u8>::new().into_response()
    };
    let headers = result.headers_mut();
    headers.insert("x-rt-sym-session", HeaderValue::from_str(session).unwrap());
    headers.insert(
        "x-rt-sym-control",
        HeaderValue::from_static(if host.lost {
            "lost"
        } else if host.latest.is_some() {
            "live"
        } else {
            "waiting"
        }),
    );
    if let Some(reply) = reply {
        headers.insert("x-rt-sym-revision", HeaderValue::from(reply.revision));
        headers.insert("x-rt-sym-grant", HeaderValue::from(reply.epoch));
        headers.insert("x-rt-sym-mode", HeaderValue::from_static(reply.mode()));
        headers.insert(
            "x-rt-sym-authority",
            HeaderValue::from_static(if !host.lost && reply.granted() {
                "granted"
            } else {
                "revoked"
            }),
        );
        headers.insert(
            "x-rt-sym-lease-revision",
            HeaderValue::from(if host.lost { 0 } else { reply.lease }),
        );
        if receipt {
            if matches!(reply.result, 0 | 4 | 5)
                && host.latest.as_ref().is_some_and(|latest| {
                    latest.lease == reply.lease && latest.epoch == reply.epoch
                })
            {
                if let Some(handle) = &host.lease_handle {
                    headers.insert("x-rt-sym-lease", HeaderValue::from_str(handle).unwrap());
                }
            }
            headers.insert("x-rt-sym-request", HeaderValue::from(reply.request));
            headers.insert("x-rt-sym-abi-status", HeaderValue::from(reply.abi_status));
            let (label, status) = match reply.result {
                0 => ("ok", StatusCode::OK),
                1 => ("busy", StatusCode::CONFLICT),
                2 => ("no-authority", StatusCode::CONFLICT),
                3 => ("conflict", StatusCode::CONFLICT),
                4 => ("must-pause", StatusCode::CONFLICT),
                5 => ("step-failed", StatusCode::OK),
                _ => ("invalid", StatusCode::BAD_GATEWAY),
            };
            headers.insert("x-rt-sym-result", HeaderValue::from_static(label));
            *result.status_mut() = status;
        }
    }
    result
}

pub async fn host_status(
    State(observer): State<Arc<Observer>>,
    Path(session): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !observer.permits(&session, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(control) = observer.control.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let host = control.host.lock().unwrap();
    response(&session, &host, host.latest.as_deref(), false)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Lease {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Renew {
    lease: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    lease: String,
    request: u64,
    action: String,
}

pub async fn lease(
    State(observer): State<Arc<Observer>>,
    Path(session): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Box<RawValue>>,
) -> Response {
    if parse_object::<Lease>(&body).is_none() {
        return StatusCode::UNPROCESSABLE_ENTITY.into_response();
    }
    issue(&observer, &session, &headers, ACQUIRE, None, 0).await
}

pub async fn renew(
    State(observer): State<Arc<Observer>>,
    Path(session): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Box<RawValue>>,
) -> Response {
    let Some(Renew { lease }) = parse_object(&body) else {
        return StatusCode::UNPROCESSABLE_ENTITY.into_response();
    };
    issue(&observer, &session, &headers, RENEW, Some(&lease), 0).await
}

pub async fn command(
    State(observer): State<Arc<Observer>>,
    Path(session): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Box<RawValue>>,
) -> Response {
    let Some(Request {
        lease,
        request,
        action,
    }) = parse_object(&body)
    else {
        return StatusCode::UNPROCESSABLE_ENTITY.into_response();
    };
    if request == 0 || request > MAX_INDEX {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let action = match action.as_str() {
        "pause" => PAUSE,
        "step" => STEP,
        _ => return StatusCode::UNPROCESSABLE_ENTITY.into_response(),
    };
    issue(&observer, &session, &headers, action, Some(&lease), request).await
}

fn parse_object<T: serde::de::DeserializeOwned>(body: &RawValue) -> Option<T> {
    if !body.get().trim_start().starts_with('{') {
        return None;
    }
    serde_json::from_str(body.get()).ok()
}

async fn issue(
    observer: &Observer,
    session: &str,
    headers: &HeaderMap,
    action: u16,
    lease: Option<&str>,
    request: u64,
) -> Response {
    let Some(control) = observer.control.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if session != observer.session {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let mut receiver = match control.queue(headers, action, lease, request) {
        Ok(receiver) => receiver,
        Err(status) => return status.into_response(),
    };
    let reply = tokio::time::timeout(Duration::from_millis(1200), async {
        loop {
            if let Some(reply) = receiver.borrow().clone() {
                return Some(reply);
            }
            receiver.changed().await.ok()?;
        }
    })
    .await;
    let Ok(Some(reply)) = reply else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    response(session, &control.host.lock().unwrap(), Some(&reply), true)
}

#[cfg(unix)]
pub type InheritedControl = std::os::unix::net::UnixStream;
#[cfg(not(unix))]
pub type InheritedControl = ();

#[cfg(unix)]
pub fn prepare(fd: i32) -> std::io::Result<InheritedControl> {
    use std::io;
    use std::os::fd::FromRawFd;
    let mut kind = 0;
    let mut size = std::mem::size_of_val(&kind) as libc::socklen_t;
    // This runs before Tokio or the listener can acquire a descriptor. The
    // companion takes ownership only of a connected, inherited Unix stream.
    if unsafe {
        libc::getsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_TYPE,
            (&mut kind as *mut i32).cast(),
            &mut size,
        )
    } < 0
        || kind != libc::SOCK_STREAM
    {
        return Err(io::Error::other(
            "control descriptor is not an inherited stream socket",
        ));
    }
    let mut peer: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
    let mut size = std::mem::size_of_val(&peer) as libc::socklen_t;
    if unsafe {
        libc::getpeername(
            fd,
            (&mut peer as *mut libc::sockaddr_storage).cast(),
            &mut size,
        )
    } < 0
        || peer.ss_family as i32 != libc::AF_UNIX
    {
        return Err(io::Error::other(
            "control descriptor must be a connected Unix stream socket",
        ));
    }
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let socket = unsafe { InheritedControl::from_raw_fd(fd) };
    socket.set_nonblocking(true)?;
    Ok(socket)
}

#[cfg(not(unix))]
pub fn prepare(_: i32) -> std::io::Result<InheritedControl> {
    Err(std::io::Error::other(
        "native control requires a Unix socket pair",
    ))
}

#[cfg(unix)]
pub fn connect(socket: InheritedControl) -> std::io::Result<Arc<Control>> {
    let socket = tokio::net::UnixStream::from_std(socket)?;
    let (requests, receiver) = mpsc::channel(1);
    let control = Arc::new(Control {
        host: Mutex::default(),
        requests,
    });
    let task = control.clone();
    tokio::spawn(async move {
        if let Err(error) = forward(socket, &task, receiver).await {
            eprintln!("Native control link ended: {error}");
        }
        task.disconnect();
    });
    Ok(control)
}

#[cfg(not(unix))]
pub fn connect(_: InheritedControl) -> std::io::Result<Arc<Control>> {
    Err(std::io::Error::other(
        "native control requires a Unix socket pair",
    ))
}

#[cfg(unix)]
async fn forward(
    socket: tokio::net::UnixStream,
    control: &Control,
    mut requests: mpsc::Receiver<Command>,
) -> std::io::Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut nonce = [0; 8];
    getrandom::fill(&mut nonce).map_err(|error| std::io::Error::other(error.to_string()))?;
    let session = (u64::from_le_bytes(nonce) & (MAX_INDEX >> 1)) + 1;
    let (mut reader, mut writer) = socket.into_split();
    let send = async {
        writer
            .write_all(&frame(
                session,
                Command {
                    action: 1,
                    epoch: 0,
                    lease: 0,
                    request: 0,
                },
            ))
            .await?;
        while let Some(command) = requests.recv().await {
            writer.write_all(&frame(session, command)).await?;
        }
        Ok(())
    };
    let receive = async {
        loop {
            let mut header = [0; 56];
            if reader.read(&mut header[..1]).await? == 0 {
                return Ok(());
            }
            reader.read_exact(&mut header[1..]).await?;
            let word =
                |start: usize| u64::from_le_bytes(header[start..start + 8].try_into().unwrap());
            let size = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
            if !(16..=PAYLOAD_LIMIT).contains(&size)
                || !size.is_multiple_of(8)
                || word(8) != session
            {
                return Err(std::io::Error::other("invalid native control response"));
            }
            let mut row = vec![0; size];
            reader.read_exact(&mut row).await?;
            control.accept(Reply {
                state: u32::from_le_bytes(header[4..8].try_into().unwrap()),
                epoch: word(16),
                lease: word(24),
                request: word(32),
                revision: word(40),
                action: u16::from_le_bytes(header[48..50].try_into().unwrap()),
                result: u16::from_le_bytes(header[50..52].try_into().unwrap()),
                abi_status: u32::from_le_bytes(header[52..56].try_into().unwrap()),
                row,
            })?;
        }
    };
    tokio::select! {
        result = send => result,
        result = receive => result,
    }
}

#[cfg(unix)]
fn frame(session: u64, command: Command) -> [u8; 40] {
    let mut bytes = [0; 40];
    bytes[..8].copy_from_slice(&session.to_le_bytes());
    bytes[8..16].copy_from_slice(&command.epoch.to_le_bytes());
    bytes[16..24].copy_from_slice(&command.lease.to_le_bytes());
    bytes[24..32].copy_from_slice(&command.request.to_le_bytes());
    bytes[32..36].copy_from_slice(&(command.action as u32).to_le_bytes());
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auth(token: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
        );
        headers
    }

    fn raw(body: serde_json::Value) -> Json<Box<RawValue>> {
        Json(serde_json::value::to_raw_value(&body).unwrap())
    }

    fn owner(revision: u64, state: u32, lease: u64, action: u16, request: u64) -> Reply {
        Reply {
            state,
            epoch: 1,
            lease,
            request,
            revision,
            action,
            result: 0,
            abi_status: 0,
            row: vec![0; 16],
        }
    }

    #[tokio::test]
    async fn endpoints_keep_control_secrets_separate_and_cache_only_the_latest_receipt() {
        let (requests, mut incoming) = mpsc::channel(1);
        let control = Arc::new(Control {
            host: Mutex::default(),
            requests,
        });
        control.accept(owner(1, 1, 0, 0, 0)).unwrap();
        let token = control.host.lock().unwrap().credential.clone().unwrap();
        let observer = Arc::new(Observer {
            session: "test-session".into(),
            credential: "view".into(),
            feed: Mutex::default(),
            control: Some(control.clone()),
        });
        let scope = || (State(observer.clone()), Path(observer.session.clone()));
        let (state, path) = scope();
        let denied = lease(state, path, auth("view"), raw(serde_json::json!({}))).await;
        assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);

        let (state, path) = scope();
        let (receipt, ()) = tokio::join!(
            lease(state, path, auth(&token), raw(serde_json::json!({}))),
            async {
                let command = incoming.recv().await.unwrap();
                assert_eq!(command.action, ACQUIRE);
                control
                    .accept(owner(2, 1, command.lease, ACQUIRE, 0))
                    .unwrap();
            }
        );
        assert_eq!(receipt.status(), StatusCode::OK);
        let handle = receipt.headers()["x-rt-sym-lease"].to_str().unwrap();
        assert_eq!(handle.len(), 32);
        let (state, path) = scope();
        let view = host_status(state, path, auth("view")).await;
        assert!(!view.headers().contains_key("x-rt-sym-lease"));
        assert_eq!(view.headers()["x-rt-sym-lease-revision"], "1");
        let (state, path) = scope();
        let second_client = lease(state, path, auth(&token), raw(serde_json::json!({}))).await;
        assert_eq!(second_client.status(), StatusCode::CONFLICT);

        let (state, path) = scope();
        let uncertain = raw(serde_json::json!({"lease":handle,"request":1,"action":"pause"}));
        let (receipt, ()) = tokio::join!(command(state, path, auth(&token), uncertain), async {
            let command = incoming.recv().await.unwrap();
            assert_eq!(command.request, 1);
            assert_eq!(command.action, PAUSE);
            control.accept(owner(3, 3, 1, PAUSE, 1)).unwrap();
        });
        assert_eq!(receipt.status(), StatusCode::OK);
        assert_eq!(receipt.headers()["x-rt-sym-session"], "test-session");
        assert_eq!(receipt.headers()["x-rt-sym-revision"], "3");
        let (state, path) = scope();
        let replay = command(
            state,
            path,
            auth(&token),
            raw(serde_json::json!({"lease":handle,"request":1,"action":"pause"})),
        )
        .await;
        assert_eq!(replay.headers(), receipt.headers());
        assert!(incoming.try_recv().is_err());

        for (handle, action, status) in [
            (handle, "step", StatusCode::CONFLICT),
            ("1", "pause", StatusCode::CONFLICT),
            (handle, "resume", StatusCode::UNPROCESSABLE_ENTITY),
        ] {
            let (state, path) = scope();
            let rejected = command(
                state,
                path,
                auth(&token),
                raw(serde_json::json!({"lease":handle,"request":1,"action":action})),
            )
            .await;
            assert_eq!(rejected.status(), status);
        }
        assert!(incoming.try_recv().is_err());

        control.accept(owner(4, 2, 0, 0, 0)).unwrap(); // local revoke
        control.accept(owner(3, 3, 1, 0, 0)).unwrap(); // delayed older state
        let (state, path) = scope();
        let revoked = host_status(state, path, auth("view")).await;
        assert_eq!(revoked.headers()["x-rt-sym-revision"], "4");
        assert_eq!(revoked.headers()["x-rt-sym-mode"], "paused");
        assert_eq!(revoked.headers()["x-rt-sym-authority"], "revoked");
        let (state, path) = scope();
        let rejected = command(
            state,
            path,
            auth(&token),
            raw(serde_json::json!({"lease":handle,"request":2,"action":"step"})),
        )
        .await;
        assert_eq!(rejected.status(), StatusCode::UNAUTHORIZED);
        assert!(incoming.try_recv().is_err());
    }

    #[test]
    fn whole_control_commands_must_be_unambiguous_json_objects() {
        for body in [
            r#"["lease",1,"pause"]"#,
            r#"{"lease":"l","request":1,"request":2,"action":"pause","action":"step"}"#,
            r#"{"lease":"l","request":1,"action":{"step":null}}"#,
        ] {
            let raw = RawValue::from_string(body.into()).unwrap();
            assert!(parse_object::<Request>(&raw).is_none(), "{body}");
        }
    }
}
