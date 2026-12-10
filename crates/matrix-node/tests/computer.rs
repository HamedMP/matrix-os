//! The full-computer binding surface, end to end: `matrix-node computer`
//! and the local socket the running node answers on
//! (`handoff/matrix-node-2798-3.4.1-full-computer-profile.md`, envelope v1).
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::*;
use serde_json::{json, Value};

const SLOT: &str = "owned-3fa91c07";

/// A platform whose owner has already approved this machine as a full computer.
fn granting_platform() -> FakePlatform {
    let url_cell: Arc<Mutex<String>> = Arc::default();
    let cell = Arc::clone(&url_cell);
    let platform = FakePlatform::start(move |request, nth| {
        let granted = json!({"status": "granted", "machineId": NODE_ID, "runtimeSlot": SLOT, "hostEpoch": 3})
            .to_string();
        match request.path.as_str() {
            "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
            "/api/compute-nodes/enroll/poll" if nth == 0 => (200, r#"{"status":"pending"}"#.to_string()),
            "/api/compute-nodes/enroll/poll" => (200, ready_body()),
            "/api/compute-nodes/host/request" | "/api/compute-nodes/host/grant" => (200, granted),
            "/api/compute-nodes/heartbeat" => (200, r#"{"status":"ok"}"#.to_string()),
            _ => (404, r#"{"error":"Not found"}"#.to_string()),
        }
    });
    *url_cell.lock().expect("lock") = platform.url.clone();
    platform
}

/// A home nobody else can write into: an approval is only kept in one.
fn closed_home() -> tempfile::TempDir {
    let home = tempfile::tempdir().expect("home");
    let config = home.path().join(".config");
    std::fs::create_dir(&config).expect("config");
    for dir in [home.path(), config.as_path()] {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).expect("chmod");
    }
    home
}

fn cli(home: &Path, platform_url: &str, args: &[&str]) -> Output {
    node(home, platform_url).env("PATH", "/usr/bin:/bin").args(args).output().expect("run matrix-node")
}

fn computer(home: &Path, platform_url: &str) -> Value {
    let output = cli(home, platform_url, &["computer", "--json"]);
    assert!(output.status.success(), "computer --json failed: {}", stderr(&output));
    serde_json::from_str(&stdout(&output)).expect("status json")
}

fn spawn_run(home: &Path, platform: &FakePlatform) -> Child {
    node(home, &platform.url)
        .env("PATH", "/usr/bin:/bin")
        .arg("run")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn run")
}

fn stop(mut child: Child) {
    // SAFETY: only signals the node this test started.
    unsafe {
        libc::kill(child.id() as i32, libc::SIGTERM);
    }
    let _ = child.wait();
}

fn socket(home: &Path) -> PathBuf {
    home.join(".config/matrix-node/computer.sock")
}

fn connect(home: &Path) -> UnixStream {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(stream) = UnixStream::connect(socket(home)) {
            stream.set_read_timeout(Some(Duration::from_secs(10))).expect("timeout");
            return stream;
        }
        assert!(Instant::now() < deadline, "the node never answered on its computer socket");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Sends one request line and reads the one answer line.
fn ask(stream: &mut UnixStream, request: &Value) -> Value {
    stream.write_all(format!("{request}\n").as_bytes()).expect("send");
    let mut line = String::new();
    BufReader::new(&*stream).read_line(&mut line).expect("answer");
    serde_json::from_str(&line).unwrap_or_else(|err| panic!("answer is not JSON ({err}): {line:?}"))
}

#[test]
fn a_machine_that_is_not_paired_says_so_and_creates_nothing() {
    let home = tempfile::tempdir().unwrap();
    let status = computer(home.path(), &dead_url());
    assert_eq!(status, json!({"state": "not_paired"}));
    assert!(!home.path().join(".local/state/matrix-node").exists(), "asking must not create state");

    let text = stdout(&cli(home.path(), &dead_url(), &["computer"]));
    assert!(text.contains("matrix-node pair"), "{text}");
}

#[test]
#[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
fn enabling_the_runtime_requires_confirmation_before_collecting_the_grant() {
    let home = closed_home();
    let platform = granting_platform();
    pair(home.path(), &platform);
    assert!(cli(home.path(), &platform.url, &["host", "request", "--yes"]).status.success());

    let declined = cli(home.path(), &platform.url, &["computer", "on"]);
    assert!(!declined.status.success());
    assert!(stderr(&declined).contains("computer on --yes"), "{}", stderr(&declined));
    assert!(!home.path().join(".config/matrix-node/computer-enabled.json").exists());
}

#[test]
fn a_paired_machine_without_an_approval_has_no_slot_and_gets_no_session() {
    let home = closed_home();
    let platform = approving_platform();
    pair(home.path(), &platform);

    let status = computer(home.path(), &platform.url);
    assert_eq!(status, json!({"state": "no_slot", "machineId": NODE_ID, "ownerId": OWNER_ID, "revision": 1}));
    let text = stdout(&cli(home.path(), &platform.url, &["computer"]));
    assert!(text.contains("matrix-node host request"), "{text}");

    let child = spawn_run(home.path(), &platform);
    let mut stream = connect(home.path());
    let answer = ask(&mut stream, &json!({"v": 1, "op": "status"}));
    assert_eq!(
        answer,
        json!({"v": 1, "ok": true, "state": "no_slot", "machineId": NODE_ID, "ownerId": OWNER_ID, "revision": 1})
    );
    // No slot means there is no binding to hold a session for, whatever is asked.
    let answer = ask(
        &mut stream,
        &json!({"v": 1, "op": "session", "expect": {
            "ownerId": OWNER_ID, "machineId": NODE_ID, "runtimeSlot": SLOT, "connectionEpoch": 1}}),
    );
    assert_eq!(answer["ok"], json!(false));
    assert_eq!(answer["error"], json!("binding_changed"));
    assert_eq!(answer["binding"]["state"], json!("no_slot"));
    assert!(answer.get("token").is_none());

    let meta = std::fs::symlink_metadata(socket(home.path())).expect("socket");
    assert!(meta.file_type().is_socket());
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);

    stop(child);
    assert!(!socket(home.path()).exists(), "a stopped node leaves no socket behind");
}

#[test]
fn an_approved_machine_reports_its_binding_and_refuses_a_session_while_the_runtime_is_off() {
    let home = closed_home();
    let platform = granting_platform();
    pair(home.path(), &platform);
    let asked = cli(home.path(), &platform.url, &["host", "request", "--yes"]);
    assert!(asked.status.success(), "host request failed: {}", stderr(&asked));

    // Before the node has run, nothing has numbered this binding yet.
    let before = computer(home.path(), &platform.url);
    assert_eq!(
        before,
        json!({"state": "off", "machineId": NODE_ID, "ownerId": OWNER_ID, "revision": 1,
               "runtimeSlot": SLOT, "hostEpoch": 3})
    );

    let child = spawn_run(home.path(), &platform);
    let mut stream = connect(home.path());
    let live = ask(&mut stream, &json!({"v": 1, "op": "status"}));
    assert_eq!(live["state"], json!("off"));
    assert_eq!(live["runtimeSlot"], json!(SLOT));
    let epoch = live["connectionEpoch"].as_u64().expect("a numbered binding");
    assert!(epoch >= 1);

    // The same binding, asked again and from the command line, keeps its number.
    assert_eq!(ask(&mut stream, &json!({"v": 1, "op": "status"}))["connectionEpoch"], json!(epoch));
    assert_eq!(computer(home.path(), &platform.url)["connectionEpoch"], json!(epoch));

    let expect =
        json!({"ownerId": OWNER_ID, "machineId": NODE_ID, "runtimeSlot": SLOT, "connectionEpoch": epoch});
    let answer = ask(&mut stream, &json!({"v": 1, "op": "session", "expect": expect}));
    assert_eq!(answer, json!({"v": 1, "ok": false, "error": "not_ready", "state": "off"}));

    let mut stale = expect.clone();
    stale["connectionEpoch"] = json!(epoch + 1);
    let answer = ask(&mut stream, &json!({"v": 1, "op": "session", "expect": stale}));
    assert_eq!(answer["error"], json!("binding_changed"));
    assert_eq!(answer["binding"]["connectionEpoch"], json!(epoch));
    assert!(answer.get("token").is_none());

    stop(child);

    // A restarted node that finds the same binding does not renumber it.
    let child = spawn_run(home.path(), &platform);
    let mut stream = connect(home.path());
    assert_eq!(ask(&mut stream, &json!({"v": 1, "op": "status"}))["connectionEpoch"], json!(epoch));
    stop(child);
}

#[test]
fn the_socket_refuses_what_is_not_a_small_json_request() {
    let home = closed_home();
    let platform = approving_platform();
    pair(home.path(), &platform);
    let child = spawn_run(home.path(), &platform);

    let mut stream = connect(home.path());
    let answer = ask(&mut stream, &json!({"v": 1, "op": "reboot"}));
    assert_eq!(answer, json!({"v": 1, "ok": false, "error": "bad_request"}));
    // An unknown operation does not cost the connection.
    assert_eq!(ask(&mut stream, &json!({"v": 1, "op": "status"}))["ok"], json!(true));

    // Something that is not a JSON object does.
    stream.write_all(b"hello\n").expect("send");
    let mut reader = BufReader::new(&stream);
    let mut line = String::new();
    reader.read_line(&mut line).expect("answer");
    assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["error"], json!("bad_request"));
    line.clear();
    assert_eq!(reader.read_line(&mut line).expect("closed"), 0, "the connection is closed");

    // So does a request line over 4 KiB.
    let mut stream = connect(home.path());
    let big = format!("{{\"v\":1,\"op\":\"status\",\"pad\":\"{}\"}}\n", "x".repeat(5000));
    // The node may close before everything is written.
    let _ = stream.write_all(big.as_bytes());
    let mut reader = BufReader::new(&stream);
    let mut line = String::new();
    reader.read_line(&mut line).expect("answer");
    assert_eq!(serde_json::from_str::<Value>(&line).unwrap()["error"], json!("bad_request"));

    stop(child);
}
