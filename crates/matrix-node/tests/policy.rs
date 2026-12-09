//! Device policy, end to end: the real binary, a fake platform and a policy
//! file. Debug builds take the file's location from the environment (the
//! test's user stands in for root); release builds only read the system
//! paths, so these tests need a debug build.
#![cfg(debug_assertions)]
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Output;

use common::*;

const HEARTBEAT: &str = "/api/compute-nodes/heartbeat";

fn write_policy(home: &Path, contents: &str, mode: u32) -> PathBuf {
    let dir = home.join("policy");
    std::fs::create_dir_all(&dir).expect("policy dir");
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).expect("chmod dir");
    let path = dir.join("device-policy.json");
    std::fs::write(&path, contents).expect("policy");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).expect("chmod policy");
    path
}

fn with_policy(home: &Path, platform_url: &str, policy: &Path, args: &[&str]) -> Output {
    node(home, platform_url)
        .env("MATRIX_NODE_DEVICE_POLICY_FILE", policy)
        .args(args)
        .output()
        .expect("run matrix-node")
}

#[test]
fn a_machine_without_a_policy_says_so() {
    let home = tempfile::tempdir().expect("home");
    let missing = home.path().join("policy/device-policy.json");
    let output = with_policy(home.path(), &dead_url(), &missing, &["device-policy"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(stdout(&output), "No device policy on this machine. Nothing is restricted.\n");
    let json = with_policy(home.path(), &dead_url(), &missing, &["device-policy", "--json"]);
    let value: serde_json::Value = serde_json::from_str(&stdout(&json)).expect("json");
    assert_eq!(value, serde_json::json!({ "state": "none" }));
}

#[test]
fn a_policy_that_forbids_pairing_stops_it_before_anything_is_sent_or_written() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    let policy = write_policy(
        home.path(),
        r#"{"version":1,"organization":"Acme IT","contact":"it@acme.example","allowPairing":false}"#,
        0o644,
    );
    let output = with_policy(home.path(), &platform.url, &policy, &["pair"]);
    assert_eq!(output.status.code(), Some(1), "{}", stdout(&output));
    let message = stderr(&output);
    assert!(message.contains("Pairing is disabled by Acme IT device policy on this machine"), "{message}");
    assert!(message.contains("Contact: it@acme.example."), "{message}");
    assert!(platform.requests().is_empty(), "the platform never heard of this machine");
    assert!(!home.path().join(".config/matrix-node/identity.key").exists(), "no key was made");
    assert!(!home.path().join(".config/matrix-node/node.json").exists());

    let shown = with_policy(home.path(), &platform.url, &policy, &["device-policy"]);
    let text = stdout(&shown);
    assert!(text.contains("Set by:        Acme IT"), "{text}");
    assert!(text.contains("Pairing:       disabled"), "{text}");
    assert!(text.contains("Remote access: allowed"), "{text}");
}

#[test]
fn a_policy_file_other_users_can_write_turns_pairing_off_too() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    // It says everything is allowed, but anyone could have written that.
    let policy = write_policy(home.path(), r#"{"version":1}"#, 0o666);
    let output = with_policy(home.path(), &platform.url, &policy, &["pair"]);
    assert_eq!(output.status.code(), Some(1));
    let message = stderr(&output);
    assert!(message.contains("cannot be trusted (it is writable by other users)"), "{message}");
    assert!(platform.requests().is_empty());

    let shown = with_policy(home.path(), &platform.url, &policy, &["device-policy", "--json"]);
    let value: serde_json::Value = serde_json::from_str(&stdout(&shown)).expect("json");
    assert_eq!(value["state"], "invalid");
}

#[test]
fn a_paired_machine_stops_reporting_once_policy_forbids_remote_access() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let policy = write_policy(home.path(), r#"{"version":1,"allowRemoteAccess":false}"#, 0o644);
    let output = with_policy(home.path(), &platform.url, &policy, &["run"]);
    // The same exit status as a removed machine: a service manager must
    // not start it again.
    assert_eq!(output.status.code(), Some(3), "{}", stderr(&output));
    assert!(
        stderr(&output).contains("Remote access is disabled by this machine's device policy"),
        "{}",
        stderr(&output)
    );
    assert!(platform.requests_to(HEARTBEAT).is_empty(), "nothing was reported");
    // Other commands still work: the owner can look and can leave.
    let status = with_policy(home.path(), &platform.url, &policy, &["status"]);
    assert!(status.status.success(), "{}", stderr(&status));
}
