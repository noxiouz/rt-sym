use axum::serve::Listener;
use axum::Router;
use std::error::Error;
use std::io::{self, Write};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::watch;

#[cfg(unix)]
use std::{
    fs,
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::PathBuf,
};
#[cfg(unix)]
use tokio::net::UnixListener;

const DEFAULT_LISTEN: &str = "127.0.0.1:8080";
const USAGE: &str = "Usage: rt-sym-server [--listen ADDRESS:PORT] [--unix-socket PATH]";
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);

struct Options {
    tcp: Option<String>,
    unix: Option<String>,
}

impl Options {
    fn parse() -> Result<Option<Self>, Box<dyn Error>> {
        let mut options = Self {
            tcp: None,
            unix: None,
        };
        let mut args = std::env::args().skip(1);
        while let Some(arg) = args.next() {
            let option = match arg.as_str() {
                "--listen" => &mut options.tcp,
                "--unix-socket" => &mut options.unix,
                "--help" | "-h" => {
                    println!("{USAGE}");
                    return Ok(None);
                }
                _ => return Err(USAGE.into()),
            };
            if option.is_some() {
                return Err(format!("{arg} was provided more than once").into());
            }
            let value = args
                .next()
                .filter(|value| !value.is_empty() && !value.starts_with("--"))
                .ok_or_else(|| format!("expected a value after {arg}"))?;
            *option = Some(value);
        }
        if options.tcp.is_none() && options.unix.is_none() {
            options.tcp = Some(DEFAULT_LISTEN.into());
        }
        #[cfg(not(unix))]
        if options.unix.is_some() {
            return Err("--unix-socket is only supported on Unix".into());
        }
        Ok(Some(options))
    }
}

pub(super) fn run(router: Router) -> Result<(), Box<dyn Error>> {
    let Some(options) = Options::parse()? else {
        return Ok(());
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(serve(options, router));
    runtime.shutdown_timeout(SHUTDOWN_TIMEOUT);
    result
}

async fn serve(options: Options, router: Router) -> Result<(), Box<dyn Error>> {
    #[cfg(unix)]
    let mut interrupt = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())?;
    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let shutdown_signal = async {
        #[cfg(unix)]
        tokio::select! {
            _ = interrupt.recv() => {},
            _ = terminate.recv() => {},
        }
        #[cfg(not(unix))]
        tokio::signal::ctrl_c().await?;
        Ok::<(), io::Error>(())
    };

    #[cfg(unix)]
    let (unix, socket_path) = if let Some(path) = options.unix {
        let (listener, guard) = bind_socket(PathBuf::from(path))?;
        (Some(listener), Some(guard))
    } else {
        (None, None)
    };
    let tcp = if let Some(address) = options.tcp {
        Some(TcpListener::bind(address).await?)
    } else {
        None
    };

    // All requested listeners are bound before any readiness line or HTTP request.
    if let Some(listener) = &tcp {
        println!("http://{}", listener.local_addr()?);
    }
    #[cfg(unix)]
    if let Some(socket) = &socket_path {
        println!("unix:{}", socket.path.display());
    }
    io::stdout().flush()?;

    let (shutdown, stopped) = watch::channel(false);
    #[cfg(unix)]
    let servers = async {
        tokio::try_join!(
            serve_listener(tcp, router.clone(), stopped.clone()),
            serve_listener(unix, router, stopped),
        )
        .map(|_| ())
    };
    #[cfg(not(unix))]
    let servers = serve_listener(tcp, router, stopped);
    tokio::pin!(servers);
    tokio::select! {
        outcome = &mut servers => outcome?,
        signal = shutdown_signal => {
            signal?;
            let _ = shutdown.send(true);
            if let Ok(outcome) = tokio::time::timeout(SHUTDOWN_TIMEOUT, &mut servers).await {
                outcome?;
            }
        }
    }
    Ok(())
}

async fn serve_listener<L: Listener>(
    listener: Option<L>,
    router: Router,
    mut stopped: watch::Receiver<bool>,
) -> io::Result<()>
where
    L::Addr: std::fmt::Debug,
{
    if let Some(listener) = listener {
        axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = stopped.wait_for(|&stopped| stopped).await;
            })
            .await?;
    }
    Ok(())
}

#[cfg(unix)]
struct SocketPath {
    path: PathBuf,
    device: u64,
    inode: u64,
}

#[cfg(unix)]
fn bind_socket(path: PathBuf) -> io::Result<(UnixListener, SocketPath)> {
    match fs::symlink_metadata(&path) {
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AddrInUse,
                format!("Unix socket path already exists: {}", path.display()),
            ))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let listener = UnixListener::bind(&path)?;
    let entry = fs::symlink_metadata(&path)?;
    if !entry.file_type().is_socket() {
        return Err(io::Error::other(format!(
            "Unix socket path changed during bind: {}",
            path.display()
        )));
    }
    let guard = SocketPath {
        path,
        device: entry.dev(),
        inode: entry.ino(),
    };
    Ok((listener, guard))
}

#[cfg(unix)]
impl Drop for SocketPath {
    fn drop(&mut self) {
        if let Ok(entry) = fs::symlink_metadata(&self.path) {
            if entry.file_type().is_socket()
                && entry.dev() == self.device
                && entry.ino() == self.inode
            {
                if let Err(error) = fs::remove_file(&self.path) {
                    eprintln!(
                        "could not remove Unix socket {}: {error}",
                        self.path.display()
                    );
                }
            }
        }
    }
}
