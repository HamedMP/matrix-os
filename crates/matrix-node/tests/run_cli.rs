//! `matrix-node run` and `matrix-node health` as real processes: start,
//! first heartbeat, single instance, health checks, clean stop on SIGTERM,
//! and the exit status that tells a service manager not to restart.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::process::{Child, Stdio};
use std::time::{Duration, Instant};

use common::*;

const HEARTBEAT: &str = "/api/compute-nodes/heartbeat";

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn spawn_run(home: &std::path::Path, platform_url: &str) -> Child {
    node(home, platform_url)
        .arg("run")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn matrix-node run")
}

fn terminate(child: &Child) {
    // SAFETY: kill only sends a signal to the child this test started.
    unsafe { libc::kill(child.id() as libc::pid_t, libc::SIGTERM) };
}

fn wait_with_timeout(mut child: Child) -> std::process::Output {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if child.try_wait().expect("try_wait").is_some() {
            return child.wait_with_output().expect("collect output");
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            panic!("matrix-node run did not exit in time");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn status_json(home: &std::path::Path, platform_url: &str) -> serde_json::Value {
    let output = run(home, platform_url, &["status", "--json"]);
    assert!(output.status.success(), "{}", stderr(&output));
    serde_json::from_str(&stdout(&output)).expect("status json")
}

#[test]
fn run_refuses_an_unpaired_machine() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &dead_url(), &["run"]);
    // The "do not restart" status: a service manager must not start an
    // unpaired (for instance, just disconnected) machine over and over.
    assert_eq!(output.status.code(), Some(3));
    assert!(stderr(&output).contains("matrix-node pair"), "{}", stderr(&output));
}

#[test]
fn run_reports_then_stops_cleanly_on_sigterm() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);

    let before = status_json(home.path(), &platform.url);
    assert_eq!(before["running"], false);

    let child = spawn_run(home.path(), &platform.url);
    wait_until("the first heartbeat", || !platform.requests_to(HEARTBEAT).is_empty());
    wait_until("the state file", || status_json(home.path(), &platform.url)["lastHeartbeatAt"].is_string());

    let running = status_json(home.path(), &platform.url);
    assert_eq!(running["running"], true);
    assert_eq!(running["revoked"], false);
    let text = stdout(&run(home.path(), &platform.url, &["status"]));
    assert!(text.contains("Running. Last report reached Matrix at"), "{text}");

    // Only one node per user.
    let second = run(home.path(), &platform.url, &["run"]);
    assert_eq!(second.status.code(), Some(1));
    assert!(stderr(&second).contains("already running"), "{}", stderr(&second));

    // Health sees a paired, running, reporting machine.
    let health = run(home.path(), &platform.url, &["health", "--json"]);
    let report: serde_json::Value = serde_json::from_str(&stdout(&health)).expect("health json");
    let status_of = |id: &str| {
        report["probes"]
            .as_array()
            .expect("probes")
            .iter()
            .find(|probe| probe["id"] == id)
            .unwrap_or_else(|| panic!("missing probe {id}"))["status"]
            .as_str()
            .expect("status")
            .to_string()
    };
    assert_eq!(report["probes"].as_array().expect("probes").len(), 5);
    assert_eq!(status_of("identity"), "pass");
    assert_eq!(status_of("service"), "pass");
    assert_eq!(status_of("capacity"), "pass");
    assert_ne!(status_of("transport"), "fail", "the fake platform answers GET /");
    assert_eq!(report["ok"], true);
    assert!(health.status.success(), "{}", stderr(&health));

    terminate(&child);
    let output = wait_with_timeout(child);
    assert_eq!(output.status.code(), Some(0), "{}", stderr(&output));
    let log = stderr(&output);
    assert!(log.contains("\"event\":\"node_started\""), "{log}");
    assert!(log.contains("\"event\":\"node_stopped\""), "{log}");
    for line in log.lines() {
        serde_json::from_str::<serde_json::Value>(line).expect("every log line is JSON");
    }

    let after = status_json(home.path(), &platform.url);
    assert_eq!(after["running"], false);
    let text = stdout(&run(home.path(), &platform.url, &["status"]));
    assert!(text.contains("Not running. Start it with `matrix-node run`."), "{text}");
}

#[test]
fn a_revoked_node_exits_with_the_do_not_restart_status() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let revoker = FakePlatform::start(|_, _| (401, r#"{"error":"revoked"}"#.to_string()));
    repoint(home.path(), &revoker.url);

    let output = wait_with_timeout(spawn_run(home.path(), &platform.url));
    assert_eq!(output.status.code(), Some(3), "{}", stderr(&output));
    assert!(stderr(&output).contains("was removed from your Matrix"), "{}", stderr(&output));

    let status = status_json(home.path(), &platform.url);
    assert_eq!(status["revoked"], true);
    assert_eq!(status["running"], false);
    let text = stdout(&run(home.path(), &platform.url, &["status"]));
    assert!(text.contains("disconnect --yes --local"), "{text}");

    let health = run(home.path(), &platform.url, &["health"]);
    assert_eq!(health.status.code(), Some(1));
    assert!(stdout(&health).contains("was removed from your Matrix"), "{}", stdout(&health));
}

#[test]
fn health_on_a_fresh_machine_fails_with_next_steps_and_writes_nothing() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &dead_url(), &["health"]);
    assert_eq!(output.status.code(), Some(1));
    let text = stdout(&output);
    assert!(text.contains("FAIL  transport"), "{text}");
    assert!(text.contains("Run `matrix-node pair`"), "{text}");
    assert!(text.contains("This machine is not ready yet."), "{text}");
    assert!(stderr(&output).contains("Health checks failed: transport, identity, service, capacity."));
    assert_eq!(std::fs::read_dir(home.path()).expect("read home").count(), 0);
}

#[test]
fn run_survives_a_platform_that_is_down_and_still_stops_on_sigterm() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    repoint(home.path(), &dead_url());

    let child = spawn_run(home.path(), &platform.url);
    wait_until("a failed report in the state file", || {
        status_json(home.path(), &platform.url)["lastError"] == "network"
    });
    let text = stdout(&run(home.path(), &platform.url, &["status"]));
    assert!(text.contains("no report has reached Matrix yet (network)"), "{text}");
    terminate(&child);
    assert_eq!(wait_with_timeout(child).status.code(), Some(0));
}
