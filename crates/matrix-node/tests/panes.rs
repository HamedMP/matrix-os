//! `matrix-node panes`, end to end with the real binary and, when tmux is
//! installed, a real tmux server of the test's own.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

use common::*;

const PLATFORM: &str = "http://127.0.0.1:9";

/// A private place for every multiplexer's sockets, so the developer's own
/// sessions are never seen or touched by a test.
struct Sandbox {
    home: tempfile::TempDir,
}

impl Sandbox {
    fn new() -> Sandbox {
        let home = tempfile::tempdir().expect("home");
        std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700)).expect("chmod");
        for dir in ["tmp", "run"] {
            let path = home.path().join(dir);
            std::fs::create_dir(&path).expect("mkdir");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).expect("chmod");
        }
        Sandbox { home }
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = node(self.home.path(), PLATFORM);
        command
            .env("PATH", "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin")
            .env("TMUX_TMPDIR", self.home.path().join("tmp"))
            .env("TMPDIR", self.home.path().join("tmp"))
            .env("XDG_RUNTIME_DIR", self.home.path().join("run"))
            .args(args);
        command
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(args).output().expect("run matrix-node")
    }

    fn tmux_socket(&self) -> PathBuf {
        // SAFETY: getuid cannot fail and touches no memory.
        let uid = unsafe { libc::getuid() };
        let dir = self.home.path().join("tmp").join(format!("tmux-{uid}"));
        std::fs::create_dir_all(&dir).expect("tmux dir");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).expect("chmod");
        dir.join("default")
    }
}

/// Ending the server is the test's cleanup. The product has no such command.
struct TmuxServer(PathBuf);

impl Drop for TmuxServer {
    fn drop(&mut self) {
        let _ = Command::new("tmux").arg("-S").arg(&self.0).arg("kill-server").env_remove("TMUX").status();
    }
}

fn start_tmux(socket: &Path) -> Option<TmuxServer> {
    let started = Command::new("tmux")
        .arg("-S")
        .arg(socket)
        .args(["-f", "/dev/null", "new-session", "-d", "-s", "work", "-x", "100", "-y", "30", "sh"])
        .env_remove("TMUX")
        .status();
    match started {
        Ok(status) if status.success() => Some(TmuxServer(socket.to_path_buf())),
        _ if std::env::var_os("MATRIX_NODE_REQUIRE_TMUX").is_some() => {
            panic!("tmux is required for this test run and could not be started")
        }
        _ => {
            eprintln!("tmux is not installed; the real-tmux checks did not run");
            None
        }
    }
}

#[test]
fn a_machine_with_no_sessions_says_so_and_creates_nothing() {
    let sandbox = Sandbox::new();
    let output = sandbox.run(&["panes"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(
        stdout(&output),
        "No running tmux, zellij or herdr sessions of yours were found on this machine.\n"
    );
    let json = sandbox.run(&["panes", "--json"]);
    let value: serde_json::Value = serde_json::from_str(&stdout(&json)).expect("json");
    assert_eq!(value, serde_json::json!({ "panes": [], "skipped": [] }));
    assert!(!sandbox.home.path().join(".config").exists(), "listing writes nothing");
}

#[test]
fn wrong_arguments_are_usage_errors() {
    let sandbox = Sandbox::new();
    for args in [
        &["panes", "read"][..],
        &["panes", "attach", "tmux:default:%0@1"],
        &["panes", "resize", "tmux:default:%0@1", "wide", "24"],
        &["panes", "read", "tmux:default:%0@1", "--lines", "0"],
        &["panes", "read", "not-an-id"],
        &["panes", "input", "tmux:default:%0@1;kill-server"],
        &["panes", "kill", "tmux:default:%0@1"],
    ] {
        let output = sandbox.run(args);
        assert_eq!(output.status.code(), Some(2), "{args:?}: {}", stderr(&output));
    }
}

#[test]
fn a_real_tmux_pane_is_listed_typed_into_and_read_from_the_command_line() {
    let sandbox = Sandbox::new();
    let Some(_server) = start_tmux(&sandbox.tmux_socket()) else {
        return;
    };
    let listed = sandbox.run(&["panes", "--json"]);
    assert!(listed.status.success(), "{}", stderr(&listed));
    let value: serde_json::Value = serde_json::from_str(&stdout(&listed)).expect("json");
    assert_eq!(value["skipped"], serde_json::json!([]));
    assert_eq!(value["panes"].as_array().expect("panes").len(), 1, "{value}");
    let pane = &value["panes"][0];
    let pid = pane["pid"].as_u64().expect("pid");
    let id = format!("tmux:default:%0@{pid}");
    assert_eq!(pane["id"], id.as_str());
    assert_eq!(pane["multiplexer"], "tmux");
    assert_eq!(pane["session"], "work");
    assert_eq!(pane["can"], serde_json::json!(["read", "input", "resize"]));

    let mut typing = sandbox.command(&["panes", "input", &id]).stdin(Stdio::piped()).spawn().expect("spawn");
    typing.stdin.take().expect("stdin").write_all(b"echo matrix-$((40+2))\r").expect("type");
    assert!(typing.wait().expect("wait").success());

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let read = sandbox.run(&["panes", "read", &id, "--lines", "50"]);
        assert!(read.status.success(), "{}", stderr(&read));
        if stdout(&read).contains("matrix-42") {
            break;
        }
        assert!(Instant::now() < deadline, "the typed command never showed: {}", stdout(&read));
        std::thread::sleep(Duration::from_millis(100));
    }

    let resized = sandbox.run(&["panes", "resize", &id, "90", "25"]);
    assert!(resized.status.success(), "{}", stderr(&resized));
    // Still the same program in the same pane.
    let after: serde_json::Value =
        serde_json::from_str(&stdout(&sandbox.run(&["panes", "--json"]))).expect("json");
    assert_eq!(after["panes"][0]["pid"].as_u64(), Some(pid));

    let text = stdout(&sandbox.run(&["panes"]));
    assert!(text.starts_with(&id) && text.contains("(work)"), "{text}");
}
