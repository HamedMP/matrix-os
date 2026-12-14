mod pin;
#[cfg(test)]
mod tests;

use crate::{Error, Paths, Result, files, log, wire};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    env,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    net::UnixStream,
    process::Command,
    sync::watch,
    time::{Instant, sleep, timeout},
};

#[derive(Clone, Serialize, serde::Deserialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Starting,
    Ready,
    Unavailable,
    Incompatible,
}

#[derive(Clone, Serialize, serde::Deserialize, PartialEq, Debug)]
pub struct Status {
    pub state: State,
    pub version: Option<String>,
}
impl Status {
    pub fn starting() -> Self {
        Self {
            state: State::Starting,
            version: None,
        }
    }
}

pub fn socket(paths: &Paths) -> Result<PathBuf> {
    Ok(paths.run.join(pin::load()?.name).join("m2.sock"))
}

async fn start(paths: &Paths, exe: &Path) -> Result<()> {
    let state = paths.state.join("state");
    let config = paths.state.join("config");
    for dir in [&state, &config] {
        files::private_dir(dir)?;
    }
    let folder = config.join(pin::load()?.name);
    files::private_dir(&folder)?;
    let settings = folder.join("config.toml");
    if !settings.try_exists()? {
        files::atomic(&settings, b"history_mb = 256\n", 0o600, true)?;
    }
    let mut cmd = Command::new(exe);
    for (name, _) in env::vars_os() {
        if name.as_encoded_bytes().starts_with(b"HC_") {
            cmd.env_remove(name);
        }
    }
    cmd.env_remove("MATRIX_CORE_HOME")
        .env_remove("MATRIX_ENGINE_CACHE")
        .env("HC_SESSION", "m2")
        .env("XDG_RUNTIME_DIR", &paths.run)
        .env("XDG_STATE_HOME", state)
        .env("XDG_CONFIG_HOME", config)
        .args(["server", "start"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    if let Some(home) = env::home_dir() {
        cmd.current_dir(home);
    }
    if !timeout(wire::DEADLINE, cmd.status()).await??.success() {
        return Err(Error::Invalid("engine launch failed"));
    }
    Ok(())
}

fn older(found: &str, pin: &str) -> bool {
    fn patch(s: &str) -> Option<u32> {
        let n = s.strip_prefix("0.1.")?;
        if n.len() > 4 || !n.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        n.parse().ok()
    }
    matches!((patch(found),patch(pin)),(Some(a),Some(b)) if a<b)
}

async fn park(s: &mut UnixStream) -> Result<()> {
    timeout(Duration::from_secs(10), async {
        wire::control(s, wire::request(2, "server.restart", json!({}))).await?;
        let mut buf = Vec::new();
        loop {
            match wire::read(s, &mut buf).await {
                Err(Error::Io(e)) if e.kind() == ErrorKind::UnexpectedEof => return Ok(()),
                Err(e) => return Err(e),
                Ok((0, 0))
                    if serde_json::from_slice::<Value>(&buf)?
                        .get("error")
                        .is_some() =>
                {
                    return Err(Error::Invalid("restart refused"));
                }
                _ => (),
            }
        }
    })
    .await?
}

pub async fn dial(paths: &Paths) -> Result<UnixStream> {
    let (stream, hello) = wire::connect(&socket(paths)?).await?;
    if hello["version"] != pin::load()?.version {
        return Err(Error::Incompatible);
    }
    Ok(stream)
}

async fn ensure_with(
    paths: &Paths,
    binary: impl FnOnce(pin::Pins) -> Result<PathBuf> + Send + 'static,
) -> Result<UnixStream> {
    let socket = socket(paths)?;
    if socket
        .with_file_name("m2.holder.00000000.sock")
        .as_os_str()
        .len()
        > 100
    {
        return Err(Error::Invalid("engine path too long"));
    }
    let pins = pin::load()?;
    files::private_dir(&paths.run.join(&pins.name))?;
    let old = match wire::connect(&socket).await {
        Ok((s, hello)) if hello["version"] == pins.version => return Ok(s),
        Ok((s, hello))
            if hello["version"]
                .as_str()
                .is_some_and(|v| older(v, &pins.version))
                && hello["methods"]
                    .as_array()
                    .is_some_and(|m| m.iter().any(|v| v == "server.restart")) =>
        {
            Some(s)
        }
        Ok(_) => return Err(Error::Incompatible),
        Err(Error::Io(e))
            if matches!(e.kind(), ErrorKind::ConnectionRefused | ErrorKind::NotFound) =>
        {
            None
        }
        Err(e) => return Err(e),
    };
    let binary = tokio::task::spawn_blocking(move || binary(pins)).await??;
    if let Some(mut s) = old {
        park(&mut s).await?;
    }
    start(paths, &binary).await?;
    dial(paths).await
}

#[derive(Default)]
struct Attempts(Vec<Instant>);
impl Attempts {
    fn next(&mut self, now: Instant) -> Option<Duration> {
        self.0
            .retain(|t| now.duration_since(*t) < Duration::from_secs(300));
        let delay = *[0, 100, 500].get(self.0.len())?;
        self.0.push(now);
        Some(Duration::from_millis(delay))
    }
}

pub async fn supervise(
    paths: Paths,
    status: watch::Sender<Status>,
    mut stop: watch::Receiver<bool>,
) -> Result<()> {
    let mut attempts = Attempts::default();
    while let Some(delay) = attempts.next(Instant::now()) {
        if !delay.is_zero() {
            tokio::select! {
                _ = stop.changed() => return Ok(()),
                _ = sleep(delay) => (),
            }
        }
        status.send_replace(Status::starting());
        match ensure_with(&paths, |pins| pins.binary()).await {
            Ok(mut s) => {
                status.send_replace(Status {
                    state: State::Ready,
                    version: Some(pin::load()?.version),
                });
                log("engine_ready", "");
                tokio::select! {
                    _ = stop.changed() => return park(&mut s).await,
                    _ = s.read_u8() => log("engine_disconnected", ""),
                }
            }
            Err(e) => {
                log("engine_error", &e);
                if matches!(e, Error::Incompatible) {
                    status.send_replace(Status {
                        state: State::Incompatible,
                        version: None,
                    });
                    return Ok(());
                }
            }
        }
        status.send_replace(Status {
            state: State::Unavailable,
            version: None,
        });
    }
    log("engine_restart_limit", "");
    Ok(())
}
