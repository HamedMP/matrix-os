use crate::{Error, Paths, Result, wire};
use serde_json::{Value, json};
use std::{env, process::Stdio};
use tokio::{
    io::{self, AsyncWriteExt},
    net::UnixStream,
    process::Command,
    time::timeout,
};

pub fn version() -> Value {
    json!({"version": env!("CARGO_PKG_VERSION"), "generation": wire::GENERATION})
}

async fn start() -> Result<()> {
    let status = Command::new(env::current_exe()?)
        .arg("start")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit())
        .status();
    if !timeout(std::time::Duration::from_secs(60), status)
        .await??
        .success()
    {
        return Err(Error::Invalid("matrix-core did not start"));
    }
    Ok(())
}

pub async fn connect(paths: &Paths) -> Result<()> {
    start().await?;
    let socket = UnixStream::connect(&paths.socket).await?;
    wire::check_peer(&socket, wire::uid())?;
    let (mut from_core, mut to_core) = socket.into_split();
    let mut stdin = io::stdin();
    let mut stdout = io::stdout();
    let upstream = async {
        io::copy(&mut stdin, &mut to_core).await?;
        to_core.shutdown().await
    };
    let downstream = async {
        io::copy(&mut from_core, &mut stdout).await?;
        stdout.flush().await
    };
    tokio::select! {
        done = upstream => done?,
        done = downstream => done?,
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_reports_the_link_generation() {
        let v = version();
        assert_eq!(v["generation"], wire::GENERATION);
        assert_eq!(v["version"], env!("CARGO_PKG_VERSION"));
    }
}
