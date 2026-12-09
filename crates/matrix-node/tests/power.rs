//! `matrix-node power`, end to end with the real binary.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use common::*;

const PLATFORM: &str = "http://127.0.0.1:9";

fn config(home: &std::path::Path) -> Option<serde_json::Value> {
    let bytes = std::fs::read(home.join(".config/matrix-node/config.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[test]
fn keep_awake_is_off_until_the_owner_switches_it_on_and_looking_writes_nothing() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), PLATFORM, &["power"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert!(stdout(&output).contains("Keep awake on AC: off"), "{}", stdout(&output));
    assert!(config(home.path()).is_none(), "looking must not create a config file");

    let json = run(home.path(), PLATFORM, &["power", "--json"]);
    let value: serde_json::Value = serde_json::from_str(&stdout(&json)).expect("json");
    assert_eq!(value["keepAwakeOnAc"], false);
    assert!(value["onAc"].is_boolean() && value["method"].is_string(), "{value}");
}

#[test]
fn the_setting_is_saved_and_can_be_switched_off_again() {
    let home = tempfile::tempdir().expect("home");
    let on = run(home.path(), PLATFORM, &["power", "--keep-awake-ac", "on"]);
    assert!(on.status.success(), "{}", stderr(&on));
    assert!(stdout(&on).contains("Keep awake on AC: on"), "{}", stdout(&on));
    let saved = config(home.path()).expect("config written");
    assert_eq!(saved["keepAwakeOnAc"], true);
    // The platform address this run got from its environment is not what
    // gets saved along with the setting.
    assert_ne!(saved["platformUrl"], PLATFORM);

    let again = run(home.path(), PLATFORM, &["power"]);
    assert!(stdout(&again).contains("Keep awake on AC: on"), "{}", stdout(&again));

    let off = run(home.path(), PLATFORM, &["power", "--keep-awake-ac", "off", "--json"]);
    let value: serde_json::Value = serde_json::from_str(&stdout(&off)).expect("json");
    assert_eq!(value["keepAwakeOnAc"], false);
    assert_eq!(config(home.path()).expect("config")["keepAwakeOnAc"], false);
}

#[test]
fn anything_but_on_or_off_is_a_usage_error_and_changes_nothing() {
    let home = tempfile::tempdir().expect("home");
    for args in [&["power", "--keep-awake-ac", "maybe"][..], &["power", "--keep-awake-ac"][..]] {
        let output = run(home.path(), PLATFORM, args);
        assert_eq!(output.status.code(), Some(2), "{args:?}: {}", stderr(&output));
    }
    // The option belongs to `power` only.
    let elsewhere = run(home.path(), PLATFORM, &["status", "--keep-awake-ac", "on"]);
    assert_eq!(elsewhere.status.code(), Some(2));
    assert!(config(home.path()).is_none());
}
