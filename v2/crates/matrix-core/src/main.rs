mod attach;
mod engine;
mod error;
mod facts;
mod files;
mod layout;
mod link;
mod paths;
mod remote;
mod wire;
use error::{Error, Result};
use paths::Paths;
use serde_json::{Value, json};
use std::sync::Arc;
use std::{
    env, fs,
    process::{self, Command, Stdio},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    net::UnixListener,
    signal::unix::{SignalKind, signal},
    sync::watch,
    task::JoinSet,
    time::{sleep, timeout},
};

fn log(event: &str, detail: impl std::fmt::Display) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    eprintln!(
        "{}",
        json!({"event":event,"detail":detail.to_string(),"pid":process::id(),"ts":ts})
    );
}

struct Core {
    paths: Paths,
    status: watch::Receiver<engine::Status>,
    facts: watch::Receiver<Value>,
    computer: String,
    stop: watch::Sender<bool>,
}

async fn serve(paths: Paths) -> Result<()> {
    nix::unistd::setsid()?;
    let Some(_guard) = files::try_lock(&paths.run.join("daemon.lock"))? else {
        return Ok(());
    };
    let computer = files::computer_id(&paths.state.join("identity.key"))?;
    if paths.socket.try_exists()? {
        use std::os::unix::fs::FileTypeExt;
        if !paths.socket.symlink_metadata()?.file_type().is_socket() {
            return Err(Error::Invalid("socket path occupied"));
        }
        fs::remove_file(&paths.socket)?;
    }
    let listener = UnixListener::bind(&paths.socket)?;
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&paths.socket, fs::Permissions::from_mode(0o600))?;
    let (stop, mut stopping) = watch::channel(false);
    let (tx, status) = watch::channel(engine::Status::starting());
    let supervisor = tokio::spawn(engine::supervise(paths.clone(), tx, stopping.clone()));
    let (facts_tx, facts) = watch::channel(Value::Null);
    let watcher = tokio::spawn(facts::watch(
        paths.clone(),
        status.clone(),
        facts_tx,
        stopping.clone(),
    ));
    let core = Arc::new(Core {
        paths,
        computer,
        stop,
        status,
        facts,
    });
    let mut links = JoinSet::new();
    let mut term = signal(SignalKind::terminate())?;
    log("started", &core.computer);
    loop {
        tokio::select! {
            _ = term.recv() => break,
            _ = stopping.changed() => break,
            Some(result) = links.join_next() => {
                if let Err(e) = result { log("link_failed", e); }
            }
            accepted = listener.accept() => {
                let (stream, _) = accepted?;
                if links.len() >= 32 { continue; }
                let shared = core.clone();
                links.spawn(async move {
                    match link::serve(stream, shared).await {
                        Err(Error::Io(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => (),
                        Err(e) => log("link_closed", e),
                        Ok(()) => (),
                    }
                });
            }
        }
    }
    drop(listener);
    core.stop.send_replace(true);
    if let Err(e) = supervisor.await? {
        log("shutdown_error", e);
    }
    watcher.await?;
    if timeout(wire::DEADLINE, async {
        while let Some(result) = links.join_next().await {
            if let Err(e) = result {
                log("link_failed", e);
            }
        }
    })
    .await
    .is_err()
    {
        links.abort_all();
    }
    fs::remove_file(&core.paths.socket)?;
    log("stopped", "");
    Ok(())
}

async fn cli() -> Result<()> {
    if wire::uid() == 0 {
        return Err(Error::Invalid("run as a regular user"));
    }
    let paths = Paths::resolve()?;
    let args: Vec<_> = env::args().skip(1).collect();
    let action = match args.as_slice() {
        [cmd] if cmd == "__serve" => return serve(paths).await,
        [cmd] if cmd == "connect" => return remote::connect(&paths).await,
        [cmd] if cmd == "version" => {
            println!("{}", remote::version());
            return Ok(());
        }
        [cmd] if matches!(cmd.as_str(), "start" | "stop" | "status") => cmd.as_str(),
        [cmd, flag] if cmd == "status" && flag == "--json" => "status",
        _ => {
            return Err(Error::Invalid(
                "usage: matrix-core start | stop | status --json | connect | version",
            ));
        }
    };
    let _command = timeout(Duration::from_secs(40), async {
        loop {
            if let Some(lock) = files::try_lock(&paths.run.join("cli.lock"))? {
                return Ok::<_, Error>(lock);
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await??;
    let lock = paths.run.join("daemon.lock");
    let running = files::try_lock(&lock)?.is_none();
    match action {
        "start" if !running => {
            let mut child = Command::new(env::current_exe()?)
                .arg("__serve")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(files::private_file(&paths.state.join("core.log"), true)?)
                .spawn()?;
            timeout(Duration::from_secs(10), async {
                loop {
                    if child.try_wait()?.is_some() {
                        return Err(Error::Invalid("startup failed, see core.log"));
                    }
                    if wire::connect(&paths.socket).await.is_ok() {
                        break;
                    }
                    sleep(Duration::from_millis(10)).await;
                }
                Ok::<(), Error>(())
            })
            .await??;
        }
        "stop" if running => {
            rpc(&paths, "core.stop").await?;
            timeout(Duration::from_secs(40), async {
                while files::try_lock(&lock)?.is_none() {
                    sleep(Duration::from_millis(10)).await;
                }
                Ok::<_, Error>(())
            })
            .await??;
        }
        "status" => {
            let status = if running {
                rpc(&paths, "core.info").await?
            } else {
                json!({"running":false})
            };
            println!("{status}");
        }
        _ => (),
    }
    Ok(())
}
async fn rpc(paths: &Paths, method: &str) -> Result<Value> {
    let (mut s, _) = wire::connect(&paths.socket).await?;
    wire::call(&mut s, method, json!({})).await
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> process::ExitCode {
    match cli().await {
        Ok(()) => process::ExitCode::SUCCESS,
        Err(e) => {
            log("failed", e);
            process::ExitCode::FAILURE
        }
    }
}
