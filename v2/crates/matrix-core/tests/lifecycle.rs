use serde_json::Value;
use std::{os::unix::fs::MetadataExt, process::Command};

#[test]
fn racing_starts_share_one_private_daemon_and_identity_survives_stop() {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let command = |arg: &str| {
        let mut c = Command::new(env!("CARGO_BIN_EXE_matrix-core"));
        c.env(
            "MATRIX_ENGINE_CACHE",
            concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/engine"),
        )
        .env("MATRIX_CORE_HOME", dir.path())
        .arg(arg);
        c
    };
    let status = || {
        let out = command("status").arg("--json").output().unwrap();
        assert!(out.status.success(), "{:?}", out);
        serde_json::from_slice::<Value>(&out.stdout).unwrap()
    };
    let stop = || assert!(command("stop").status().unwrap().success());
    stop();
    assert_eq!(status()["running"], false);
    let mut one = command("start").spawn().unwrap();
    let mut two = command("start").spawn().unwrap();
    assert!(one.wait().unwrap().success() && two.wait().unwrap().success());
    let first = status();
    assert!(command("start").status().unwrap().success());
    let second = status();
    stop();
    stop();
    assert_eq!(first["pid"], second["pid"]);
    assert!(first["pid"].is_number());
    assert_eq!(status()["running"], false);
    assert!(command("start").status().unwrap().success());
    let third = status();
    stop();
    assert!(first["computerId"].as_str().unwrap().starts_with("cmp_"));
    assert_eq!(first["computerId"], third["computerId"]);
    for (name, mode) in [
        (".core", 0o700),
        (".core/run", 0o700),
        (".core/identity.key", 0o600),
        (".core/core.log", 0o600),
    ] {
        assert_eq!(
            dir.path().join(name).metadata().unwrap().mode() & 0o777,
            mode
        );
    }
    let log = std::fs::read_to_string(dir.path().join(".core/core.log")).unwrap();
    assert!(
        log.lines()
            .any(|l| serde_json::from_str::<Value>(l).unwrap()["event"] == "started")
    );
}
