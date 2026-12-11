//! `matrix-node capacity` on the real machine: the CJ-1 payload must be
//! complete and plausible, and agent memory must be attributed through the
//! inherited environment variable.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::process::{Command, Stdio};

use common::*;

fn capacity_json(home: &std::path::Path) -> serde_json::Value {
    let output = run(home, "http://127.0.0.1:9", &["capacity", "--json"]);
    assert!(output.status.success(), "{}", stderr(&output));
    serde_json::from_str(&stdout(&output)).expect("capacity json")
}

#[test]
fn the_report_has_every_cj1_field_with_plausible_values() {
    let home = tempfile::tempdir().expect("home");
    let report = capacity_json(home.path());

    let memory = &report["memory"];
    let total = memory["totalBytes"].as_u64().expect("totalBytes");
    let available = memory["availableBytes"].as_u64().expect("availableBytes");
    assert!(total > 64 * 1024 * 1024);
    assert!(available > 0 && available <= total);
    assert!(
        memory["swapUsedBytes"].as_u64().expect("swapUsed")
            <= memory["swapTotalBytes"].as_u64().expect("swapTotal")
    );
    assert_eq!(memory["swapGrowthBytesPerMin"], 0, "one sample cannot show growth");

    let kind = report["pressure"]["kind"].as_str().expect("pressure kind");
    assert!(["linux_psi", "macos_level", "unknown"].contains(&kind), "{kind}");
    if kind == "linux_psi" {
        let some = report["pressure"]["someAvg10"].as_f64().expect("someAvg10");
        assert!((0.0..=100.0).contains(&some));
        assert!(report["pressure"]["fullAvg10"].is_number());
    }
    if cfg!(target_os = "macos") {
        assert_eq!(kind, "macos_level");
        assert!(["normal", "warn", "critical"]
            .contains(&report["pressure"]["macosLevel"].as_str().expect("level")));
    }
    assert!(
        ["ok", "pressured", "critical"].contains(&report["pressureState"]["level"].as_str().expect("level"))
    );
    assert!(report["pressureState"]["reasons"].is_array());

    assert!(report["cpu"]["cores"].as_u64().expect("cores") >= 1);
    assert!(report["cpu"]["load1m"].as_f64().expect("load1m") >= 0.0);
    assert!(report["disk"]["freeBytes"].as_u64().expect("freeBytes") > 0);
    assert!(report["disk"]["mount"].as_str().expect("mount").starts_with('/'));
    assert!(report["power"]["onAc"].is_boolean());
    assert_eq!(report["power"]["lidInhibitActive"], false);
    assert!(report["agentFootprints"].is_array());
    assert!(["standard", "low_ram", "shell_only"].contains(&report["profile"].as_str().expect("profile")));
    assert!(report["maxConcurrentAgents"].is_u64());
    assert!(report["sampledAt"].as_str().expect("sampledAt").ends_with('Z'));
}

#[test]
fn capacity_needs_no_pairing_and_writes_nothing() {
    let home = tempfile::tempdir().expect("home");
    capacity_json(home.path());
    assert_eq!(std::fs::read_dir(home.path()).expect("read home").count(), 0);
}

#[test]
fn the_text_view_names_every_section() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), "http://127.0.0.1:9", &["capacity"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let text = stdout(&output);
    for label in ["Memory:", "Swap:", "Pressure:", "CPU:", "Disk:", "Power:", "Agents:", "Profile:"] {
        assert!(text.contains(label), "missing {label} in:\n{text}");
    }
}

#[test]
fn a_running_agent_process_tree_is_attributed_by_its_inherited_id() {
    let home = tempfile::tempdir().expect("home");
    let node_id = format!("it-node-{}", std::process::id());
    // A shell that starts a child, like an agent CLI starting a tool: both
    // inherit the id, and their memory is summed under it.
    let mut agent = Command::new("/bin/sh")
        .arg("-c")
        .arg("sleep 60 & echo $!; wait")
        .env("MATRIX_AGENT_NODE_ID", &node_id)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn fake agent");
    let mut child_pid = String::new();
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(agent.stdout.take().expect("agent stdout")),
        &mut child_pid,
    )
    .expect("read the child's pid");
    let child_pid: u32 = child_pid.trim().parse().expect("child pid");

    let mut found = None;
    for _ in 0..50 {
        let report = capacity_json(home.path());
        found = report["agentFootprints"]
            .as_array()
            .expect("footprints")
            .iter()
            .find(|footprint| footprint["nodeId"] == node_id.as_str())
            .cloned();
        if found.is_some() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    // Stop both processes by PID before asserting, so a failure leaves
    // nothing behind.
    for pid in [child_pid, agent.id()] {
        // SAFETY: kill only sends a signal; these are processes this test started.
        unsafe { libc::kill(pid as libc::pid_t, libc::SIGKILL) };
    }
    let _ = agent.wait();

    let footprint = found.expect("the fake agent's memory was attributed to its node id");
    assert!(footprint["rssBytes"].as_u64().expect("rssBytes") > 0);

    let mut still_listed = true;
    for _ in 0..50 {
        let after = capacity_json(home.path());
        still_listed = after["agentFootprints"]
            .as_array()
            .expect("footprints")
            .iter()
            .any(|f| f["nodeId"] == node_id.as_str());
        if !still_listed {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert!(!still_listed, "a stopped agent must drop out of the report");
}
