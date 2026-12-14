use super::*;

#[test]
fn facts_follow_the_contract_and_skip_foreign_terminals() {
    let reply = json!({"terminals": [
        {"labels": {"matrix.session": "ses_0f3a9c2e7b1d4e8a"}, "state": "live", "title": "✳ Fix the flaky test",
         "foreground": {"name": "claude", "argv": ["claude", "--model", "haiku"], "cwd": "/home/ada/projects/matrix", "pid": 4},
         "cwd": "/home/ada", "status": {"app": "claude-code", "state": "working"}, "turn": 3},
        {"labels": {"matrix.session": "ses_77aa01b2c3d4e5f6", "matrix.title": "dev server"}, "state": "live",
         "title": "", "foreground": null, "cwd": "relative", "status": null, "turn": 0},
        {"labels": {}, "state": "live", "title": "someone else's"},
        {"labels": {"matrix.session": "ses_done"}, "state": "finished"},
        {"labels": {"matrix.session": "t7"}, "state": "live"}
    ]});
    let fixture: Value =
        serde_json::from_str(include_str!("../../fixtures/TerminalFactsList.json")).unwrap();
    assert_eq!(list(&reply), fixture);
}

#[test]
fn agent_words_map_to_states_and_bad_harnesses_are_dropped() {
    let base = json!({"labels": {"matrix.session": "ses_a"}, "state": "live", "turn": 1});
    let with = |status: Value| {
        let mut t = base.clone();
        t["status"] = status;
        fact(&t).unwrap()["agent"].clone()
    };
    assert_eq!(
        with(json!({"app": "codex", "state": "blocked", "msg": "run tests?"}))["state"],
        "needs-you"
    );
    assert_eq!(
        with(json!({"app": "codex", "state": "blocked", "msg": "run tests?"}))["detail"],
        "run tests?"
    );
    assert_eq!(
        with(json!({"app": "pi", "state": "error"}))["state"],
        "failed"
    );
    assert_eq!(
        with(json!({"app": "pi", "state": "mystery"}))["state"],
        "idle"
    );
    assert_eq!(
        with(json!({"app": "Claude Code", "state": "done"})),
        Value::Null
    );
    assert_eq!(
        with(json!({"app": "OpenCode", "state": "done"}))["harness"],
        "opencode"
    );
}

#[test]
fn titles_drop_spinners_and_stay_within_limits() {
    assert_eq!(title("⠋ building"), "building");
    assert_eq!(title("✻ Task"), "Task");
    assert_eq!(title("vim\u{7}x"), "vimx");
    assert_eq!(title(&"😀".repeat(200)).encode_utf16().count(), 240);
}
