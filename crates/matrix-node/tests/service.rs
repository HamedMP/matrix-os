//! Install, background supervision and uninstall, with the real binary and
//! the built-in supervisor (the path a container, Alpine box or WSL distro
//! without systemd takes). systemd and launchd wiring is covered by unit
//! tests with a recording runner; this proves the whole lifecycle works.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::time::{Duration, Instant};

use common::*;

const HEARTBEAT: &str = "/api/compute-nodes/heartbeat";

fn svc(home: &Path, platform_url: &str, args: &[&str]) -> Output {
    node(home, platform_url)
        .env("MATRIX_NODE_SERVICE_MANAGER", "none")
        .env("PATH", "/usr/bin:/bin")
        .args(args)
        .output()
        .expect("run matrix-node")
}

/// Stops anything this test left running, even when an assertion fails.
struct Cleanup {
    home: PathBuf,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = svc(&self.home, "http://127.0.0.1:9", &["stop"]);
    }
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn status(home: &Path, platform_url: &str) -> serde_json::Value {
    let output = svc(home, platform_url, &["status", "--json"]);
    assert!(output.status.success(), "{}", stderr(&output));
    serde_json::from_str(&stdout(&output)).expect("status json")
}

fn state(home: &Path) -> Option<serde_json::Value> {
    let bytes = std::fs::read(home.join(".local/state/matrix-node/state.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn running_pid(home: &Path) -> Option<u64> {
    let state = state(home)?;
    (state["phase"] == "running").then(|| state["pid"].as_u64()).flatten()
}

#[test]
fn install_needs_a_paired_machine_and_uninstall_needs_a_yes() {
    let home = tempfile::tempdir().expect("home");
    let unpaired = svc(home.path(), &dead_url(), &["install"]);
    assert_eq!(unpaired.status.code(), Some(1));
    assert!(stderr(&unpaired).contains("matrix-node pair"), "{}", stderr(&unpaired));
    assert!(!home.path().join(".local/bin/matrix-node").exists(), "nothing is installed on failure");

    let unconfirmed = svc(home.path(), &dead_url(), &["uninstall"]);
    assert_eq!(unconfirmed.status.code(), Some(2));
    assert!(stderr(&unconfirmed).contains("--yes"));

    let not_installed = svc(home.path(), &dead_url(), &["start"]);
    assert_eq!(not_installed.status.code(), Some(1));
    assert!(stderr(&not_installed).contains("matrix-node install"));
}

#[test]
fn the_whole_service_life_from_install_to_uninstall() {
    let home = tempfile::tempdir().expect("home");
    let _cleanup = Cleanup { home: home.path().to_path_buf() };
    std::fs::write(home.path().join("notes.txt"), "mine").expect("user file");
    let platform = approving_platform();
    pair(home.path(), &platform);

    // Install: copies the binary into ~/.local/bin and starts in the background.
    let installed = svc(home.path(), &platform.url, &["install"]);
    assert!(installed.status.success(), "{}", stderr(&installed));
    let text = stdout(&installed);
    assert!(text.contains("Installed. \"old-thinkpad\" now runs as its own background supervisor"), "{text}");
    assert!(text.contains("After a reboot, start it again with `matrix-node start`"), "{text}");
    assert!(text.contains("is not on your PATH"), "{text}");
    let binary = home.path().join(".local/bin/matrix-node");
    assert_eq!(std::fs::metadata(&binary).expect("installed binary").mode() & 0o777, 0o755);

    wait_until("the first heartbeat from the background node", || {
        !platform.requests_to(HEARTBEAT).is_empty()
    });
    wait_until("status to show it running", || status(home.path(), &platform.url)["running"] == true);

    // Installing again changes nothing and starts no second node.
    let again = svc(home.path(), &platform.url, &["install"]);
    assert!(again.status.success(), "{}", stderr(&again));

    // A crash is repaired: kill the node hard and a new one takes over.
    let first_pid = running_pid(home.path()).expect("running pid");
    // SAFETY: kill only sends a signal to the node this test installed.
    unsafe { libc::kill(first_pid as libc::pid_t, libc::SIGKILL) };
    wait_until("the supervisor to restart the node", || {
        running_pid(home.path()).is_some_and(|pid| pid != first_pid)
            && status(home.path(), &platform.url)["running"] == true
    });
    let log =
        std::fs::read_to_string(home.path().join(".local/state/matrix-node/node.log")).expect("node.log");
    assert!(log.matches("\"event\":\"node_started\"").count() >= 2, "{log}");

    // Stop and start.
    let stopped = svc(home.path(), &platform.url, &["stop"]);
    assert!(stopped.status.success(), "{}", stderr(&stopped));
    assert_eq!(status(home.path(), &platform.url)["running"], false);
    assert_eq!(
        state(home.path()).expect("state")["phase"],
        "stopped",
        "the node was stopped cleanly, not killed"
    );
    let stop_again = svc(home.path(), &platform.url, &["stop"]);
    assert!(stop_again.status.success(), "stopping a stopped node is fine");

    let before = platform.requests_to(HEARTBEAT).len();
    let started = svc(home.path(), &platform.url, &["start"]);
    assert!(started.status.success(), "{}", stderr(&started));
    wait_until("heartbeats to resume", || platform.requests_to(HEARTBEAT).len() > before);
    let start_again = svc(home.path(), &platform.url, &["start"]);
    assert!(start_again.status.success(), "{}", stderr(&start_again));
    assert!(stdout(&start_again).contains("already running"), "{}", stdout(&start_again));

    // Uninstall refuses to strand a paired machine, then removes only its own files.
    let refused = svc(home.path(), &platform.url, &["uninstall", "--yes"]);
    assert_eq!(refused.status.code(), Some(1));
    assert!(stderr(&refused).contains("disconnect --yes"), "{}", stderr(&refused));
    assert!(binary.exists());

    let state_dir = home.path().join(".local/state/matrix-node");
    std::fs::write(state_dir.join("owner-note.txt"), "keep me").expect("foreign file in the state dir");
    let removed = svc(home.path(), &platform.url, &["uninstall", "--yes", "--keep-pairing"]);
    assert!(removed.status.success(), "{}", stderr(&removed));
    assert!(stdout(&removed).contains("were not touched"), "{}", stdout(&removed));
    assert!(!binary.exists());
    for name in ["state.json", "run.lock", "supervisor.lock", "node.log"] {
        assert!(!state_dir.join(name).exists(), "{name} should be removed");
    }
    assert_eq!(std::fs::read_to_string(state_dir.join("owner-note.txt")).expect("foreign file"), "keep me");
    assert_eq!(std::fs::read_to_string(home.path().join("notes.txt")).expect("user file"), "mine");
    assert!(home.path().join(".config/matrix-node/node.json").exists(), "--keep-pairing keeps the pairing");

    // Nothing is left running.
    let quiet = platform.requests_to(HEARTBEAT).len();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(platform.requests_to(HEARTBEAT).len(), quiet);
}

#[test]
fn a_revoked_node_is_not_restarted_by_the_supervisor() {
    let home = tempfile::tempdir().expect("home");
    let _cleanup = Cleanup { home: home.path().to_path_buf() };
    let platform = approving_platform();
    pair(home.path(), &platform);
    let revoker = FakePlatform::start(|_, _| (401, r#"{"error":"revoked"}"#.to_string()));
    repoint(home.path(), &revoker.url);

    // The revocation can land before or after install finishes looking;
    // either way install must say the truth, never "could not start".
    let installed = svc(home.path(), &platform.url, &["install"]);
    match installed.status.code() {
        Some(0) => {}
        Some(3) => {
            assert!(stderr(&installed).contains("was removed from your Matrix"), "{}", stderr(&installed))
        }
        other => panic!("install exited {other:?}: {}", stderr(&installed)),
    }
    wait_until("the node to learn it was revoked", || status(home.path(), &platform.url)["revoked"] == true);
    wait_until("the supervisor to give up", || {
        // The supervisor lock is free once it has exited.
        let stop = svc(home.path(), &platform.url, &["status", "--json"]);
        stdout(&stop).contains("\"running\": false")
    });
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(
        revoker.requests_to(HEARTBEAT).len(),
        1,
        "a revoked node must not be restarted to knock again"
    );
}

#[test]
fn files_that_only_share_a_name_with_matrix_node_are_left_alone() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);

    // Another program called `matrix-node`, and another tool's state.json
    // in the directory matrix-node would use.
    let bin_dir = home.path().join(".local/bin");
    std::fs::create_dir_all(&bin_dir).expect("bin dir");
    std::fs::set_permissions(&bin_dir, std::fs::Permissions::from_mode(0o755)).expect("chmod bin dir");
    let other_program = bin_dir.join("matrix-node");
    std::fs::write(&other_program, "#!/bin/sh\necho some other tool\n").expect("other program");
    std::fs::set_permissions(&other_program, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let state_dir = home.path().join(".local/state/matrix-node");
    std::fs::create_dir_all(&state_dir).expect("state dir");
    std::fs::write(state_dir.join("state.json"), "another tool's state").expect("foreign state");

    let install = svc(home.path(), &platform.url, &["install"]);
    assert_eq!(install.status.code(), Some(1));
    assert!(
        stderr(&install).contains("was not installed by matrix-node, so it was left alone"),
        "{}",
        stderr(&install)
    );
    assert_eq!(
        std::fs::read_to_string(&other_program).expect("other program"),
        "#!/bin/sh\necho some other tool\n"
    );

    let uninstall = svc(home.path(), &platform.url, &["uninstall", "--yes", "--keep-pairing"]);
    assert!(uninstall.status.success(), "{}", stderr(&uninstall));
    assert!(
        stdout(&uninstall).contains("not installed on this machine, so nothing was removed"),
        "{}",
        stdout(&uninstall)
    );
    assert!(other_program.exists());
    assert_eq!(
        std::fs::read_to_string(state_dir.join("state.json")).expect("foreign state"),
        "another tool's state",
        "matrix-node never ran here, so nothing in this directory is its to delete"
    );
}

#[test]
fn a_node_whose_supervisor_dies_stops_instead_of_running_on_unsupervised() {
    let home = tempfile::tempdir().expect("home");
    let _cleanup = Cleanup { home: home.path().to_path_buf() };
    let platform = approving_platform();
    pair(home.path(), &platform);
    let install = svc(home.path(), &platform.url, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    wait_until("the node to run", || running_pid(home.path()).is_some());
    let node_pid = running_pid(home.path()).expect("node pid");

    // The supervisor is the node's parent. Kill it the hard way.
    let parent = std::process::Command::new("ps")
        .args(["-o", "ppid=", "-p", &node_pid.to_string()])
        .output()
        .expect("ps");
    let supervisor: i32 = stdout(&parent).trim().parse().expect("supervisor pid");
    assert!(supervisor > 1, "the node should have a supervisor parent, got {supervisor}");
    // SAFETY: kill only sends a signal to the supervisor this test started.
    unsafe { libc::kill(supervisor, libc::SIGKILL) };

    wait_until("the orphaned node to stop itself", || status(home.path(), &platform.url)["running"] == false);
    assert_eq!(state(home.path()).expect("state")["phase"], "stopped", "it stopped cleanly");

    // And it can be started again normally.
    let start = svc(home.path(), &platform.url, &["start"]);
    assert!(start.status.success(), "{}", stderr(&start));
    wait_until("the node to run again", || status(home.path(), &platform.url)["running"] == true);
}

#[test]
fn disconnect_stops_the_running_node_before_it_removes_the_pairing() {
    let home = tempfile::tempdir().expect("home");
    let _cleanup = Cleanup { home: home.path().to_path_buf() };
    let platform = approving_platform();
    pair(home.path(), &platform);
    let install = svc(home.path(), &platform.url, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    wait_until("the node to report", || !platform.requests_to(HEARTBEAT).is_empty());

    let disconnect = svc(home.path(), &platform.url, &["disconnect", "--yes"]);
    assert!(disconnect.status.success(), "{}", stderr(&disconnect));
    assert_eq!(status(home.path(), &platform.url)["running"], false, "the node was stopped first");
    assert_eq!(status(home.path(), &platform.url)["paired"], false);
    let dir = home.path().join(".config/matrix-node");
    assert!(!dir.join("node.json").exists() && !dir.join("identity.key").exists());

    // No heartbeat is sent with the revoked key, and nothing writes the
    // pairing back.
    let quiet = platform.requests_to(HEARTBEAT).len();
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(platform.requests_to(HEARTBEAT).len(), quiet);
    assert!(!dir.join("node.json").exists());
}

#[test]
fn a_binary_the_owner_replaced_survives_uninstall() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().expect("home");
    let _cleanup = Cleanup { home: home.path().to_path_buf() };
    let platform = approving_platform();
    pair(home.path(), &platform);
    let install = svc(home.path(), &platform.url, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    let stop = svc(home.path(), &platform.url, &["stop"]);
    assert!(stop.status.success(), "{}", stderr(&stop));

    // The owner replaces the installed binary with something of their own.
    let binary = home.path().join(".local/bin/matrix-node");
    std::fs::write(&binary, "#!/bin/sh\necho mine\n").expect("replace");
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).expect("chmod");

    let uninstall = svc(home.path(), &platform.url, &["uninstall", "--yes", "--keep-pairing"]);
    assert!(uninstall.status.success(), "{}", stderr(&uninstall));
    assert!(
        stdout(&uninstall).contains("was not installed by matrix-node, so it was left in place"),
        "{}",
        stdout(&uninstall)
    );
    assert_eq!(std::fs::read_to_string(&binary).expect("binary"), "#!/bin/sh\necho mine\n");
    assert!(!home.path().join(".config/matrix-node/install.json").exists());
}

#[test]
fn a_state_file_that_is_not_matrix_nodes_survives_uninstall() {
    let home = tempfile::tempdir().expect("home");
    let _cleanup = Cleanup { home: home.path().to_path_buf() };
    let platform = approving_platform();
    pair(home.path(), &platform);
    let install = svc(home.path(), &platform.url, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    wait_until("the node to write its state", || state(home.path()).is_some());
    let stop = svc(home.path(), &platform.url, &["stop"]);
    assert!(stop.status.success(), "{}", stderr(&stop));

    // Something else of the owner's now sits under the same name.
    let state_file = home.path().join(".local/state/matrix-node/state.json");
    std::fs::write(&state_file, "{\"mine\": true}\n").expect("replace");

    let uninstall = svc(home.path(), &platform.url, &["uninstall", "--yes", "--keep-pairing"]);
    assert!(uninstall.status.success(), "{}", stderr(&uninstall));
    assert_eq!(std::fs::read_to_string(&state_file).expect("state"), "{\"mine\": true}\n");
    assert!(!home.path().join(".local/state/matrix-node/node.log").exists());
    assert!(!home.path().join(".config/matrix-node/install.json").exists());
}

#[test]
fn a_shell_with_another_state_directory_still_sees_and_stops_the_installed_node() {
    let home = tempfile::tempdir().expect("home");
    let _cleanup = Cleanup { home: home.path().to_path_buf() };
    let platform = approving_platform();
    pair(home.path(), &platform);
    let install = svc(home.path(), &platform.url, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    wait_until("a heartbeat to be recorded", || {
        state(home.path()).is_some_and(|state| state["lastOkAt"].is_string())
    });

    // A later shell resolves a different state directory. The node was
    // installed with the first one, and that is where it reports.
    let elsewhere = home.path().join("other-state");
    let other_shell = |args: &[&str]| {
        node(home.path(), &platform.url)
            .env("MATRIX_NODE_SERVICE_MANAGER", "none")
            .env("PATH", "/usr/bin:/bin")
            .env("XDG_STATE_HOME", &elsewhere)
            .args(args)
            .output()
            .expect("run matrix-node")
    };
    let status = other_shell(&["status", "--json"]);
    assert!(stdout(&status).contains("\"running\": true"), "{}", stdout(&status));
    assert!(stdout(&status).contains("\"lastHeartbeatAt\""), "{}", stdout(&status));
    // Installing again from that shell does not move the node's directory.
    let again = other_shell(&["install"]);
    assert!(again.status.success(), "{}", stderr(&again));
    let status = other_shell(&["status", "--json"]);
    assert!(stdout(&status).contains("\"lastHeartbeatAt\""), "{}", stdout(&status));
    let stop = other_shell(&["stop"]);
    assert!(stop.status.success(), "{}", stderr(&stop));
    wait_until("the node to stop", || running_pid(home.path()).is_none());
    assert!(!elsewhere.exists(), "nothing was created in the other directory");
}

#[test]
fn uninstall_on_a_machine_that_was_never_installed_is_harmless() {
    let home = tempfile::tempdir().expect("home");
    std::fs::write(home.path().join("notes.txt"), "mine").expect("user file");
    let output = svc(home.path(), &dead_url(), &["uninstall", "--yes"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let names: Vec<_> =
        std::fs::read_dir(home.path()).expect("read home").map(|e| e.expect("entry").file_name()).collect();
    assert_eq!(names, vec![std::ffi::OsString::from("notes.txt")]);
}
