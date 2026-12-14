use std::{
    ffi::OsStr,
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use serde::Serialize;
use tokio::{io::AsyncReadExt, process::Command, task::JoinSet, time::timeout};

const VERSION_TIMEOUT: Duration = Duration::from_secs(2);
const VERSION_BYTES: u64 = 4096;

const AGENTS: &[(&str, &[&str])] = &[
    ("claude", &["claude"]),
    ("codex", &["codex"]),
    ("antigravity", &["agy", "antigravity-cli"]),
    ("pi", &["pi"]),
    ("opencode", &["opencode"]),
    ("omp", &["omp"]),
    ("cursor", &["cursor-agent"]),
    ("kiro", &["kiro-cli"]),
    ("muse", &["muse"]),
    ("gemini", &["gemini"]),
    ("copilot", &["copilot"]),
    ("grok", &["grok"]),
    ("kimi", &["kimi"]),
    ("qwen", &["qwen"]),
    ("droid", &["droid"]),
    ("devin", &["devin"]),
    ("amp", &["amp"]),
    ("cline", &["cline"]),
    ("kilo", &["kilo"]),
    ("qodercli", &["qodercli"]),
    ("hermes", &["hermes"]),
    ("letta", &["letta"]),
    ("mastracode", &["mastracode"]),
    ("maki", &["maki"]),
    ("pig", &["pig"]),
    ("dsh-tui", &["dsh-tui"]),
    ("goose", &["goose"]),
    ("crush", &["crush"]),
    ("command-code", &["command-code"]),
    ("prime-agent", &["prime-agent"]),
    ("ollama", &["ollama"]),
];

#[derive(Debug, Serialize)]
pub struct Installation {
    id: &'static str,
    installed: bool,
    version: Option<String>,
}

fn find(names: &[&str], paths: &OsStr) -> Option<PathBuf> {
    names.iter().find_map(|name| {
        std::env::split_paths(paths)
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(name))
            .find(|path| {
                fs::metadata(path).is_ok_and(|metadata| {
                    metadata.is_file() && metadata.permissions().mode() & 0o111 != 0
                })
            })
    })
}

pub fn executable(id: &str) -> Option<PathBuf> {
    let (_, names) = AGENTS.iter().find(|(agent, _)| *agent == id)?;
    find(names, &std::env::var_os("PATH")?)
}

fn version_line(bytes: &[u8]) -> Option<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::trim)
        .find(|line| {
            !line.is_empty()
                && line.encode_utf16().count() <= 160
                && !line.chars().any(char::is_control)
        })
        .map(str::to_owned)
}

async fn version(path: &Path) -> Option<String> {
    let mut child = Command::new(path)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let mut output = child.stdout.take()?.take(VERSION_BYTES);
    let mut errors = child.stderr.take()?.take(VERSION_BYTES);
    let mut out = Vec::new();
    let mut err = Vec::new();
    let status = timeout(VERSION_TIMEOUT, async {
        let (_, _, status) = tokio::try_join!(
            output.read_to_end(&mut out),
            errors.read_to_end(&mut err),
            child.wait(),
        )?;
        Ok::<_, std::io::Error>(status)
    })
    .await
    .ok()?
    .ok()?;
    status
        .success()
        .then(|| version_line(&out).or_else(|| version_line(&err)))?
}

pub async fn list() -> Result<Vec<Installation>, tokio::task::JoinError> {
    let mut probes = JoinSet::new();
    let mut installations = Vec::with_capacity(AGENTS.len());
    for (index, (id, _)) in AGENTS.iter().enumerate() {
        let path = executable(id);
        installations.push(Installation {
            id,
            installed: path.is_some(),
            version: None,
        });
        if let Some(path) = path {
            probes.spawn(async move { (index, version(&path).await) });
        }
    }
    while let Some(probe) = probes.join_next().await {
        let (index, version) = probe?;
        installations[index].version = version;
    }
    Ok(installations)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn uses_executable_path_entries_and_bounds_version_probes() {
        let dir = tempfile::tempdir().unwrap();
        let tool = dir.path().join("agy");
        fs::write(&tool, "#!/bin/sh\nprintf '  1.2.3\\n' >&2\n").unwrap();
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(find(&["agy"], dir.path().as_os_str()), None);
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(
            find(&["absent", "agy"], dir.path().as_os_str()),
            Some(tool.clone())
        );
        assert_eq!(version(&tool).await.as_deref(), Some("1.2.3"));
        fs::write(&tool, "#!/bin/sh\nwhile :; do :; done\n").unwrap();
        assert_eq!(version(&tool).await, None);
    }
}
