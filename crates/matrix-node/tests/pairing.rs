//! Pairing and disconnect, end to end: the real binary against a fake
//! platform that speaks the spec 2798 §5.2 enrollment contract.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::os::unix::fs::MetadataExt;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use common::*;
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};

fn mode(path: &std::path::Path) -> u32 {
    std::fs::symlink_metadata(path).expect("stat").mode() & 0o777
}

fn public_key_from_start(platform: &FakePlatform) -> VerifyingKey {
    let start = &platform.requests_to("/api/compute-nodes/enroll/start")[0];
    let encoded = start.json()["publicKey"].as_str().expect("publicKey").to_string();
    let bytes: [u8; 32] = URL_SAFE_NO_PAD.decode(encoded).expect("b64url").try_into().expect("32 bytes");
    VerifyingKey::from_bytes(&bytes).expect("valid key")
}

#[test]
fn pairing_shows_the_code_waits_for_approval_and_saves_the_node() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    let output = pair(home.path(), &platform);
    let text = stdout(&output);
    assert!(text.contains("K7M4-P9Q2"), "{text}");
    assert!(text.contains(&format!("{}/connect", platform.url)), "{text}");
    assert!(text.contains("SHA256:"), "the fingerprint must be shown for comparison: {text}");
    assert!(text.contains("old-thinkpad"), "{text}");

    let start = &platform.requests_to("/api/compute-nodes/enroll/start")[0];
    assert_eq!(start.method, "POST");
    assert_eq!(start.header("content-type"), "application/json");
    assert!(start.header("user-agent").starts_with("matrix-node/"));
    let body = start.json();
    assert_eq!(body["footprint"], "lightweight");
    assert_eq!(body["host"]["agentVersion"], env!("CARGO_PKG_VERSION"));
    assert!(body["host"]["ramBytes"].as_u64().expect("ram") > 64 * 1024 * 1024);
    assert!(body["host"]["hostname"].as_str().expect("hostname").len() <= 253);
    assert!(["x86_64", "arm64", "armv7"].contains(&body["host"]["arch"].as_str().expect("arch")));
    assert!(body.get("pairCode").is_none());

    let polls = platform.requests_to("/api/compute-nodes/enroll/poll");
    assert_eq!(polls.len(), 2);
    assert_eq!(polls[0].json(), serde_json::json!({ "deviceCode": DEVICE_CODE }));

    let dir = home.path().join(".config/matrix-node");
    assert_eq!(mode(&dir), 0o700);
    assert_eq!(mode(&dir.join("identity.key")), 0o600);
    assert_eq!(mode(&dir.join("node.json")), 0o600);
    let node: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("node.json")).expect("node.json")).expect("json");
    assert_eq!(node["nodeId"], NODE_ID);
    assert_eq!(node["ownerId"], OWNER_ID);
    assert_eq!(node["displayName"], "old-thinkpad");
    assert_eq!(node["revision"], 1);
    assert_eq!(node["platformUrl"], platform.url);

    let status = run(home.path(), &platform.url, &["status", "--json"]);
    let status: serde_json::Value = serde_json::from_str(&stdout(&status)).expect("status json");
    assert_eq!(status["paired"], true);
    assert_eq!(status["nodeId"], NODE_ID);
    assert_eq!(status["displayName"], "old-thinkpad");
}

#[test]
fn the_private_key_and_device_code_never_leave_in_the_wrong_place() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    let output = pair(home.path(), &platform);
    let key = std::fs::read(home.path().join(".config/matrix-node/identity.key")).expect("key");
    let key_text = String::from_utf8(key).expect("key file is text");
    let seed = key_text.trim();
    assert_eq!(URL_SAFE_NO_PAD.decode(seed).expect("b64url seed").len(), 32);
    for request in platform.requests() {
        assert!(!String::from_utf8_lossy(&request.body).contains(seed), "seed sent to {}", request.path);
    }
    let shown = format!("{}{}", stdout(&output), stderr(&output));
    assert!(!shown.contains(seed));
    assert!(!shown.contains(DEVICE_CODE), "the device code is a bearer secret and must not be printed");
    let node = std::fs::read_to_string(home.path().join(".config/matrix-node/node.json")).expect("node");
    assert!(!node.contains(seed) && !node.contains(DEVICE_CODE));
}

#[test]
fn pair_code_from_the_add_a_computer_wizard_is_sent_normalized() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    let output = run(home.path(), &platform.url, &["pair", "--pair", "k7m4p9q2"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let start = &platform.requests_to("/api/compute-nodes/enroll/start")[0];
    assert_eq!(start.json()["pairCode"], "K7M4-P9Q2");

    let bad = run(tempfile::tempdir().expect("home").path(), &platform.url, &["pair", "--pair", "nope"]);
    assert_eq!(bad.status.code(), Some(2));
}

#[test]
fn desktop_pairs_from_stdin_and_reports_the_owner() {
    use std::io::Write;
    use std::process::Stdio;

    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    let mut child = node(home.path(), &platform.url)
        .args(["pair", "--pair-stdin", "--json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("start pairing");
    child.stdin.take().expect("stdin").write_all(b"K7M4-P9Q2\n").expect("write code");
    let output = child.wait_with_output().expect("pairing result");
    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(platform.requests_to("/api/compute-nodes/enroll/start")[0].json()["pairCode"], "K7M4-P9Q2");
    let status = run(home.path(), &platform.url, &["status", "--json"]);
    let status: serde_json::Value = serde_json::from_slice(&status.stdout).expect("status JSON");
    assert_eq!(status["ownerId"], OWNER_ID);
}

#[test]
fn qr_flag_renders_the_pairing_uri_as_blocks() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    let output = run(home.path(), &platform.url, &["pair", "--qr"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let text = stdout(&output);
    assert!(text.contains('█') || text.contains('▀') || text.contains('▄'), "{text}");
}

#[test]
fn json_mode_emits_machine_readable_events() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    let output = run(home.path(), &platform.url, &["pair", "--json"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let events: Vec<serde_json::Value> =
        stdout(&output).lines().map(|line| serde_json::from_str(line).expect("json line")).collect();
    assert_eq!(events[0]["event"], "code");
    assert_eq!(events[0]["userCode"], "K7M4-P9Q2");
    assert!(events[0]["fingerprint"].as_str().expect("fingerprint").starts_with("SHA256:"));
    assert!(events[0].get("deviceCode").is_none());
    let last = events.last().expect("events");
    assert_eq!(last["event"], "paired");
    assert_eq!(last["nodeId"], NODE_ID);
}

#[test]
fn a_denied_or_expired_code_fails_plainly_and_leaves_the_machine_unpaired() {
    for (status, expect) in [("denied", "denied"), ("expired", "expired")] {
        let home = tempfile::tempdir().expect("home");
        let url = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let cell = std::sync::Arc::clone(&url);
        let platform = FakePlatform::start(move |request, _| match request.path.as_str() {
            "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
            _ => (200, format!(r#"{{"status":"{status}"}}"#)),
        });
        *url.lock().expect("lock") = platform.url.clone();
        let output = run(home.path(), &platform.url, &["pair"]);
        assert_eq!(output.status.code(), Some(1), "{status}");
        assert!(stderr(&output).to_lowercase().contains(expect), "{}", stderr(&output));
        assert!(stderr(&output).contains("matrix-node pair"), "must say how to retry");
        assert!(!home.path().join(".config/matrix-node/node.json").exists());
        let status_out = run(home.path(), &platform.url, &["status", "--json"]);
        assert!(stdout(&status_out).contains("\"paired\": false"));
    }
}

#[test]
fn slow_down_and_one_dropped_poll_are_survived() {
    let home = tempfile::tempdir().expect("home");
    let url = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let cell = std::sync::Arc::clone(&url);
    let platform = FakePlatform::start(move |request, nth| match (request.path.as_str(), nth) {
        ("/api/compute-nodes/enroll/start", _) => {
            let mut body: serde_json::Value =
                serde_json::from_str(&start_body(&cell.lock().expect("lock"))).expect("json");
            body["interval"] = 1.into();
            (200, body.to_string())
        }
        (_, 0) => (503, r#"{"error":"Unavailable"}"#.to_string()),
        (_, _) => (200, ready_body()),
    });
    *url.lock().expect("lock") = platform.url.clone();
    let output = run(home.path(), &platform.url, &["pair"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(platform.requests_to("/api/compute-nodes/enroll/poll").len(), 2);
}

#[test]
fn slow_down_and_a_rate_limit_each_lengthen_the_wait_between_polls() {
    use matrix_node::enroll::{poll_until_done, PollOutcome, StartResponse};
    let platform = FakePlatform::start(|_, nth| match nth {
        0 => (200, r#"{"status":"slow_down"}"#.to_string()),
        1 => (429, r#"{"error":"Too many requests"}"#.to_string()),
        2 => (200, r#"{"status":"pending"}"#.to_string()),
        _ => (200, ready_body()),
    });
    let mut start: StartResponse = serde_json::from_str(&start_body(&platform.url)).expect("start body");
    start.interval = 2;
    start.expires_in = 600;
    let client = matrix_node::http::PlatformClient::new(&platform.url);
    let mut naps = Vec::new();
    let outcome = poll_until_done(&client, &start, &mut |nap| naps.push(nap.as_secs())).expect("poll");
    assert!(matches!(outcome, PollOutcome::Ready(_)));
    // 2 s as asked, 5 s more after `slow_down`, 5 s more after the 429, and
    // a plain `pending` changes nothing.
    assert_eq!(naps, vec![2, 7, 12, 12]);
}

#[test]
fn an_unreachable_platform_is_a_plain_error_and_writes_no_node() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &dead_url(), &["pair"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("Could not reach"), "{}", stderr(&output));
    assert!(!home.path().join(".config/matrix-node/node.json").exists());
}

#[test]
fn rate_limited_start_explains_itself() {
    let home = tempfile::tempdir().expect("home");
    let platform = FakePlatform::start(|_, _| (429, r#"{"error":"Too many requests"}"#.to_string()));
    let output = run(home.path(), &platform.url, &["pair"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("Too many pairing attempts"), "{}", stderr(&output));
}

#[test]
fn hostile_platform_responses_are_refused() {
    let escape = "\u{1b}[2J";
    type MakeBody = Box<dyn Fn(&str) -> serde_json::Value + Send>;
    let cases: Vec<(&str, MakeBody)> = vec![
        (
            "qrUri that leaks the device code",
            Box::new(|base| {
                let mut body: serde_json::Value = serde_json::from_str(&start_body(base)).expect("json");
                body["qrUri"] = format!("{base}/connect?d={DEVICE_CODE}").into();
                body
            }),
        ),
        (
            "terminal escape in the user code",
            Box::new(move |base| {
                let mut body: serde_json::Value = serde_json::from_str(&start_body(base)).expect("json");
                body["userCode"] = format!("K7M4-{escape}").into();
                body
            }),
        ),
        (
            "verification URI on another site, https or not",
            Box::new(|base| {
                let mut body: serde_json::Value = serde_json::from_str(&start_body(base)).expect("json");
                body["verificationUri"] = "https://evil.example/connect".into();
                body
            }),
        ),
    ];
    for (name, make) in cases {
        let home = tempfile::tempdir().expect("home");
        let url = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let cell = std::sync::Arc::clone(&url);
        let platform = FakePlatform::start(move |_, _| (200, make(&cell.lock().expect("lock")).to_string()));
        *url.lock().expect("lock") = platform.url.clone();
        let output = run(home.path(), &platform.url, &["pair"]);
        assert_eq!(output.status.code(), Some(1), "{name}");
        assert!(!stdout(&output).contains(escape), "{name}");
        assert!(platform.requests_to("/api/compute-nodes/enroll/poll").is_empty(), "{name}: must not poll");
    }
}

#[test]
fn a_ready_node_with_a_hostile_name_is_refused() {
    let home = tempfile::tempdir().expect("home");
    let url = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let cell = std::sync::Arc::clone(&url);
    let platform = FakePlatform::start(move |request, _| match request.path.as_str() {
        "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
        _ => {
            let mut body: serde_json::Value = serde_json::from_str(&ready_body()).expect("json");
            body["displayName"] = "x\u{1b}]0;pwned\u{7}".into();
            (200, body.to_string())
        }
    });
    *url.lock().expect("lock") = platform.url.clone();
    let output = run(home.path(), &platform.url, &["pair"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(!home.path().join(".config/matrix-node/node.json").exists());
}

#[test]
fn pairing_twice_is_refused_and_keeps_the_first_identity() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let key_before = std::fs::read(home.path().join(".config/matrix-node/identity.key")).expect("key");
    let again = run(home.path(), &platform.url, &["pair"]);
    assert_eq!(again.status.code(), Some(1));
    assert!(stderr(&again).contains("already paired"), "{}", stderr(&again));
    assert!(stderr(&again).contains("matrix-node disconnect"), "{}", stderr(&again));
    assert_eq!(std::fs::read(home.path().join(".config/matrix-node/identity.key")).expect("key"), key_before);
    assert_eq!(platform.requests_to("/api/compute-nodes/enroll/start").len(), 1);
}

#[test]
fn disconnect_sends_a_request_the_platform_can_verify_then_forgets_the_pairing() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let key = public_key_from_start(&platform);

    let refused = run(home.path(), &platform.url, &["disconnect"]);
    assert_eq!(refused.status.code(), Some(2), "disconnect needs --yes");

    let output = run(home.path(), &platform.url, &["disconnect", "--yes"]);
    assert!(output.status.success(), "{}", stderr(&output));

    let request = &platform.requests_to("/api/compute-nodes/self")[0];
    assert_eq!(request.method, "DELETE");
    assert_eq!(request.header("x-matrix-node-id"), NODE_ID);
    let timestamp: u64 = request.header("x-matrix-node-timestamp").parse().expect("timestamp");
    let now =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).expect("now").as_millis() as u64;
    assert!(now.abs_diff(timestamp) < 60_000);
    let nonce = request.header("x-matrix-node-nonce");
    assert_eq!(URL_SAFE_NO_PAD.decode(nonce).expect("nonce").len(), 16);

    // The platform rebuilds exactly this message from its own records.
    let body_hash: String = Sha256::digest(&request.body).iter().map(|b| format!("{b:02x}")).collect();
    let message = serde_json::json!([
        "matrix-compute-node-v1",
        OWNER_ID,
        NODE_ID,
        1,
        nonce,
        timestamp,
        "DELETE",
        "/api/compute-nodes/self",
        body_hash
    ])
    .to_string();
    let signature: [u8; 64] = URL_SAFE_NO_PAD
        .decode(request.header("x-matrix-node-signature"))
        .expect("signature b64url")
        .try_into()
        .expect("64 bytes");
    key.verify_strict(message.as_bytes(), &Signature::from_bytes(&signature)).expect("signature verifies");

    let dir = home.path().join(".config/matrix-node");
    assert!(!dir.join("node.json").exists());
    assert!(!dir.join("identity.key").exists(), "a revoked key must not be reused");
    let status = run(home.path(), &platform.url, &["status", "--json"]);
    assert!(stdout(&status).contains("\"paired\": false"));
}

#[test]
fn disconnect_when_already_revoked_still_cleans_up_locally() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let revoked = FakePlatform::start(|_, _| (401, r#"{"error":"revoked"}"#.to_string()));
    repoint(home.path(), &revoked.url);
    let output = run(home.path(), &platform.url, &["disconnect", "--yes"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(revoked.requests_to("/api/compute-nodes/self").len(), 1);
    assert!(stdout(&output).contains("already removed"), "{}", stdout(&output));
    assert!(!home.path().join(".config/matrix-node/node.json").exists());
}

#[test]
fn a_rejection_that_is_not_a_revocation_keeps_the_key() {
    // The key is the only thing that can revoke itself. A bare 401, 403 or
    // 404 (a proxy, a route mid-rollout) must not make the node throw it away.
    for (status, body) in [
        (401, r#"{"error":"Unauthorized"}"#),
        (403, "<html>forbidden</html>"),
        (404, r#"{"error":"Not found"}"#),
        // A proxy or fallback page answering 200: the DELETE may never
        // have reached the platform.
        (200, "<html>ok</html>"),
        (200, r#"{"status":"ok"}"#),
    ] {
        let home = tempfile::tempdir().expect("home");
        let platform = approving_platform();
        pair(home.path(), &platform);
        let rejecting = FakePlatform::start(move |_, _| (status, body.to_string()));
        repoint(home.path(), &rejecting.url);
        let output = run(home.path(), &platform.url, &["disconnect", "--yes"]);
        assert_eq!(output.status.code(), Some(1), "HTTP {status}");
        assert!(stderr(&output).contains("its pairing was kept"), "{}", stderr(&output));
        assert!(home.path().join(".config/matrix-node/node.json").exists(), "HTTP {status}");
        assert!(home.path().join(".config/matrix-node/identity.key").exists(), "HTTP {status}");
    }
}

#[test]
fn disconnect_with_a_wrong_clock_retries_with_the_platforms_time() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let server_time_ms: u64 = 1_796_752_805_123;
    let skewed = FakePlatform::start(move |_, nth| {
        if nth == 0 {
            (401, format!(r#"{{"error":"clock_skew","serverTimeMs":{server_time_ms}}}"#))
        } else {
            (200, r#"{"status":"revoked"}"#.to_string())
        }
    });
    repoint(home.path(), &skewed.url);
    let output = run(home.path(), &platform.url, &["disconnect", "--yes"]);
    assert!(output.status.success(), "{}", stderr(&output));
    let sent = skewed.requests_to("/api/compute-nodes/self");
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[1].header("x-matrix-node-timestamp"), server_time_ms.to_string());
    assert!(!home.path().join(".config/matrix-node/identity.key").exists());
}

#[test]
fn disconnect_offline_keeps_the_pairing_unless_local_is_asked_for() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let dead = dead_url();
    repoint(home.path(), &dead);
    let output = run(home.path(), &dead, &["disconnect", "--yes"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("--local"), "{}", stderr(&output));
    assert!(home.path().join(".config/matrix-node/node.json").exists());

    let local = run(home.path(), &dead, &["disconnect", "--yes", "--local"]);
    assert!(local.status.success(), "{}", stderr(&local));
    assert!(stdout(&local).contains("Settings"), "must tell the owner to remove it in Matrix too");
    assert!(!home.path().join(".config/matrix-node/node.json").exists());
    assert!(!home.path().join(".config/matrix-node/identity.key").exists());
}

#[test]
fn signed_requests_go_to_the_paired_platform_not_the_env_override() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let other = FakePlatform::start(|_, _| (200, "{}".to_string()));
    let output = run(home.path(), &other.url, &["disconnect", "--yes"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert!(other.requests().is_empty(), "a signed request reached a platform this node never paired with");
    assert_eq!(platform.requests_to("/api/compute-nodes/self").len(), 1);
}

#[test]
fn local_disconnect_is_the_way_out_of_damaged_pairing_files() {
    let home = tempfile::tempdir().expect("home");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let dir = home.path().join(".config/matrix-node");
    std::fs::write(dir.join("node.json"), "{broken").expect("damage");
    let status = run(home.path(), &platform.url, &["status"]);
    assert_eq!(status.status.code(), Some(1));
    assert!(stderr(&status).contains("disconnect --yes --local"), "{}", stderr(&status));
    let output = run(home.path(), &platform.url, &["disconnect", "--yes", "--local"]);
    assert!(output.status.success(), "{}", stderr(&output));
    assert!(!dir.join("node.json").exists() && !dir.join("identity.key").exists());
    assert!(run(home.path(), &platform.url, &["status"]).status.success());
}

#[test]
fn disconnect_on_an_unpaired_machine_says_so() {
    let home = tempfile::tempdir().expect("home");
    let output = run(home.path(), &dead_url(), &["disconnect", "--yes"]);
    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("not paired"), "{}", stderr(&output));
}

#[test]
fn user_files_are_untouched_by_pair_and_disconnect() {
    let home = tempfile::tempdir().expect("home");
    std::fs::write(home.path().join("notes.txt"), "mine").expect("user file");
    let platform = approving_platform();
    pair(home.path(), &platform);
    let output = run(home.path(), &platform.url, &["disconnect", "--yes"]);
    assert!(output.status.success());
    assert_eq!(std::fs::read_to_string(home.path().join("notes.txt")).expect("user file"), "mine");
}
