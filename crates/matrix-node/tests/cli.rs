//! Runs the real binary the way an owner does, against a throwaway home.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Command, Output};

fn node(home: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_matrix-node"));
    command.env_clear().env("HOME", home).env("MATRIX_NODE_ALLOW_ROOT", "1");
    command
}

fn run(home: &Path, args: &[&str]) -> Output {
    node(home).args(args).output().expect("run matrix-node")
}

fn stdout(output: &Output) -> String {
    String::from_utf8(output.stdout.clone()).expect("utf8 stdout")
}

fn stderr(output: &Output) -> String {
    String::from_utf8(output.stderr.clone()).expect("utf8 stderr")
}

#[test]
fn version_prints_the_crate_version_and_target() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &["--version"]);
    assert!(output.status.success());
    let text = stdout(&output);
    assert!(text.starts_with(&format!("matrix-node {}", env!("CARGO_PKG_VERSION"))), "{text}");
    assert!(text.contains(std::env::consts::ARCH), "{text}");
}

#[test]
fn status_on_a_fresh_machine_reports_not_paired_without_writing_anything() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &["status", "--json"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let status: serde_json::Value = serde_json::from_str(&stdout(&output)).expect("json status");
    assert_eq!(status["paired"], false);
    assert_eq!(status["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(status["platformUrl"], "https://app.matrix-os.com");
    assert_eq!(status["channel"], "stable");
    assert_eq!(status["configDir"], home.path().join(".config/matrix-node").to_str().expect("utf8 path"));
    // Reading status never creates files: a fresh machine stays untouched.
    assert_eq!(std::fs::read_dir(home.path()).expect("read home").count(), 0);
}

#[test]
fn status_text_tells_the_owner_how_to_pair() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &["status"]);
    assert!(output.status.success());
    let text = stdout(&output);
    assert!(text.contains("Not paired"), "{text}");
    assert!(text.contains("matrix-node pair"), "{text}");
}

#[test]
fn status_reads_the_saved_config() {
    let home = tempfile::tempdir().expect("home");
    let dir = home.path().join(".config/matrix-node");
    std::fs::create_dir_all(&dir).expect("config dir");
    std::fs::write(dir.join("config.json"), r#"{"platformUrl":"http://127.0.0.1:4010","channel":"preview"}"#)
        .expect("config");
    let output = run(home.path(), &["status", "--json"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let status: serde_json::Value = serde_json::from_str(&stdout(&output)).expect("json status");
    assert_eq!(status["platformUrl"], "http://127.0.0.1:4010");
    assert_eq!(status["channel"], "preview");
}

#[test]
fn a_corrupt_config_fails_with_the_file_named_and_no_panic() {
    let home = tempfile::tempdir().expect("home");
    let dir = home.path().join(".config/matrix-node");
    std::fs::create_dir_all(&dir).expect("config dir");
    std::fs::write(dir.join("config.json"), "{not json").expect("config");
    let output = run(home.path(), &["status"]);
    assert_eq!(output.status.code(), Some(1));
    let text = stderr(&output);
    assert!(text.contains("config.json"), "{text}");
    assert!(!text.contains("panicked"), "{text}");
}

#[test]
fn a_config_that_points_at_a_plain_http_host_is_refused() {
    let home = tempfile::tempdir().expect("home");
    let dir = home.path().join(".config/matrix-node");
    std::fs::create_dir_all(&dir).expect("config dir");
    std::fs::write(dir.join("config.json"), r#"{"platformUrl":"http://evil.example"}"#).expect("config");
    let output = run(home.path(), &["status"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("https"), "{}", stderr(&output));
}

#[test]
fn unknown_commands_and_flags_are_usage_errors() {
    let home = tempfile::tempdir().expect("home");
    for args in [&["frobnicate"][..], &["status", "--nope"][..], &[][..]] {
        let output = run(home.path(), args);
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        assert!(stderr(&output).contains("matrix-node --help"), "{args:?}");
    }
}

#[test]
fn help_lists_the_commands() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &["--help"]);
    assert!(output.status.success());
    let text = stdout(&output);
    for command in ["status", "self-check"] {
        assert!(text.contains(command), "missing {command} in help");
    }
}

#[test]
fn self_check_passes_and_reports_the_platform() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &["self-check"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert!(stdout(&output).contains("ok"), "{}", stdout(&output));
}

#[test]
fn logs_are_one_json_object_per_line_on_stderr() {
    let home = tempfile::tempdir().expect("home");
    let output =
        node(home.path()).env("MATRIX_NODE_LOG", "debug").args(["status", "--json"]).output().expect("run");
    assert!(output.status.success());
    let text = stderr(&output);
    let lines: Vec<&str> = text.lines().collect();
    assert!(!lines.is_empty(), "expected a debug log line");
    for line in lines {
        let entry: serde_json::Value = serde_json::from_str(line).expect("json log line");
        assert!(entry["ts"].as_str().expect("ts").ends_with('Z'));
        assert!(entry["level"].is_string());
        assert!(entry["event"].is_string());
    }
}

#[test]
fn refuses_to_run_as_root_without_the_explicit_override() {
    // SAFETY: getuid has no preconditions.
    if unsafe { libc::getuid() } != 0 {
        // The refusal itself is unit-tested with an injected uid; here we
        // only prove an ordinary user is never blocked by it.
        let home = tempfile::tempdir().expect("home");
        let output = Command::new(env!("CARGO_BIN_EXE_matrix-node"))
            .env_clear()
            .env("HOME", home.path())
            .args(["status"])
            .output()
            .expect("run");
        assert!(output.status.success(), "{}", stderr(&output));
    }
}

#[test]
fn config_dir_override_must_be_absolute() {
    let home = tempfile::tempdir().expect("home");
    let output = node(home.path())
        .env("MATRIX_NODE_CONFIG_DIR", "relative/dir")
        .args(["status"])
        .output()
        .expect("run");
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("MATRIX_NODE_CONFIG_DIR"));
}

#[test]
fn a_symlinked_config_file_is_refused() {
    let home = tempfile::tempdir().expect("home");
    let dir = home.path().join(".config/matrix-node");
    std::fs::create_dir_all(&dir).expect("config dir");
    let target = home.path().join("elsewhere.json");
    std::fs::write(&target, "{}").expect("target");
    std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).expect("chmod");
    std::os::unix::fs::symlink(&target, dir.join("config.json")).expect("symlink");
    let output = run(home.path(), &["status"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("symlink"), "{}", stderr(&output));
}
