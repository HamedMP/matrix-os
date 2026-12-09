//! Becoming a full Matrix computer, end to end: the real binary against a
//! fake platform that speaks the signed host request and grant wire
//! (`requests/host-free-signed-grant-wire.md`).
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::path::Path;
use std::process::{Child, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use common::*;
use ed25519_dalek::{Signature, VerifyingKey};
use sha2::{Digest, Sha256};

const REQUEST: &str = "/api/compute-nodes/host/request";
const GRANT: &str = "/api/compute-nodes/host/grant";
const HEARTBEAT: &str = "/api/compute-nodes/heartbeat";

/// What the owner has done in Matrix so far.
#[derive(Default)]
struct Owner {
    approved: AtomicBool,
    withdrawn: AtomicBool,
}

fn platform(owner: Arc<Owner>, granted_machine: &'static str, granted_slot: &'static str) -> FakePlatform {
    let url_cell: Arc<Mutex<String>> = Arc::default();
    let cell = Arc::clone(&url_cell);
    let platform = FakePlatform::start(move |request, nth| {
        let granted = serde_json::json!({
            "status": "granted", "machineId": granted_machine, "runtimeSlot": granted_slot, "hostEpoch": 3
        })
        .to_string();
        match request.path.as_str() {
            "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
            "/api/compute-nodes/enroll/poll" if nth == 0 => (200, r#"{"status":"pending"}"#.to_string()),
            "/api/compute-nodes/enroll/poll" => (200, ready_body()),
            REQUEST if owner.approved.load(Ordering::SeqCst) => (200, granted),
            REQUEST => {
                (200, format!(r#"{{"status":"pending","approvalPath":"/connect?host=1&node={NODE_ID}"}}"#))
            }
            GRANT if owner.approved.load(Ordering::SeqCst) && !owner.withdrawn.load(Ordering::SeqCst) => {
                (200, granted)
            }
            GRANT => (403, r#"{"error":"denied"}"#.to_string()),
            HEARTBEAT if owner.withdrawn.load(Ordering::SeqCst) => {
                (200, r#"{"status":"ok","host":"withdrawn"}"#.to_string())
            }
            HEARTBEAT => (200, r#"{"status":"ok"}"#.to_string()),
            _ => (404, r#"{"error":"Not found"}"#.to_string()),
        }
    });
    *url_cell.lock().expect("lock") = platform.url.clone();
    platform
}

/// A home directory nobody else can write into, with a `.config` to match:
/// a full-computer approval is only kept where no other account could
/// swap the directory it is stored in.
fn closed_home() -> tempfile::TempDir {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().expect("home");
    let config = home.path().join(".config");
    std::fs::create_dir(&config).expect("config");
    for dir in [home.path(), config.as_path()] {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).expect("chmod");
    }
    home
}

fn host(home: &Path, platform: &FakePlatform, args: &[&str]) -> Output {
    node(home, &platform.url).env("PATH", "/usr/bin:/bin").args(args).output().expect("run matrix-node")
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

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn status(home: &Path, platform: &FakePlatform) -> serde_json::Value {
    serde_json::from_str(&stdout(&host(home, platform, &["host", "--json"]))).expect("status json")
}

/// Checks that `request` was signed by the node's own key over exactly its path and body.
fn assert_signed(platform: &FakePlatform, request: &Recorded, path: &str) {
    let start = &platform.requests_to("/api/compute-nodes/enroll/start")[0];
    let key: [u8; 32] = URL_SAFE_NO_PAD
        .decode(start.json()["publicKey"].as_str().expect("publicKey"))
        .expect("b64")
        .try_into()
        .expect("32 bytes");
    let body_hash: String = Sha256::digest(&request.body).iter().map(|b| format!("{b:02x}")).collect();
    let message = serde_json::json!([
        "matrix-compute-node-v1",
        OWNER_ID,
        NODE_ID,
        1,
        request.header("x-matrix-node-nonce"),
        request.header("x-matrix-node-timestamp").parse::<u64>().expect("timestamp"),
        "POST",
        path,
        body_hash
    ])
    .to_string();
    let signature: [u8; 64] = URL_SAFE_NO_PAD
        .decode(request.header("x-matrix-node-signature"))
        .expect("b64")
        .try_into()
        .expect("64");
    VerifyingKey::from_bytes(&key)
        .expect("key")
        .verify_strict(message.as_bytes(), &Signature::from_bytes(&signature))
        .expect("signed by the node's own key");
}

#[test]
fn asking_grants_nothing_and_an_approval_is_picked_up_reported_and_withdrawn() {
    let home = closed_home();
    let owner = Arc::new(Owner::default());
    let platform = platform(Arc::clone(&owner), NODE_ID, "owned-3fa91c07");
    pair(home.path(), &platform);
    assert_eq!(status(home.path(), &platform)["state"], "off");

    // Asking: signed, with exactly the agreed body, and nothing is granted by it.
    let asked = host(home.path(), &platform, &["host", "request", "--yes"]);
    assert!(asked.status.success(), "{}", stderr(&asked));
    let text = stdout(&asked);
    assert!(text.contains("Nothing is installed or started by asking."), "{text}");
    assert!(
        text.contains(&format!("Approve it at {}/connect?host=1&node={NODE_ID}.", platform.url)),
        "the link is on the platform this machine paired with: {text}"
    );
    let requests = platform.requests_to(REQUEST);
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].body, br#"{"profile":"full"}"#);
    assert_signed(&platform, &requests[0], REQUEST);
    let state = status(home.path(), &platform);
    assert_eq!(state["state"], "requested");
    assert!(state.get("runtimeSlot").is_none(), "{state}");

    // Not approved yet: the platform refuses the grant, and the request
    // stands for as long as the owner takes.
    let waiting = spawn_run(home.path(), &platform);
    wait_until("the node to ask for its grant", || !platform.requests_to(GRANT).is_empty());
    wait_until("a heartbeat", || !platform.requests_to(HEARTBEAT).is_empty());
    stop(waiting);
    assert_eq!(status(home.path(), &platform)["state"], "requested", "an undecided request is not dropped");
    assert!(platform.requests_to(HEARTBEAT).iter().all(|beat| beat.json().get("host").is_none()));

    // The owner approves in Matrix. The running node collects the grant by
    // itself and reports it in its very next signed heartbeat.
    owner.approved.store(true, Ordering::SeqCst);
    let running = spawn_run(home.path(), &platform);
    wait_until("a heartbeat that carries the host identity", || {
        platform.requests_to(HEARTBEAT).iter().any(|beat| beat.json().get("host").is_some())
    });
    let grants = platform.requests_to(GRANT);
    assert_eq!(grants[0].body, b"{}");
    assert_signed(&platform, &grants[0], GRANT);
    let beat = platform
        .requests_to(HEARTBEAT)
        .into_iter()
        .find(|beat| beat.json().get("host").is_some())
        .expect("beat");
    assert_eq!(
        beat.json()["host"],
        // The identity is held and nothing more is claimed: no gateway
        // runs here, so there is no connection epoch to report.
        serde_json::json!({ "runtimeSlot": "owned-3fa91c07", "hostEpoch": 3, "state": "granted" })
    );
    assert_signed(&platform, &beat, HEARTBEAT);
    let state = status(home.path(), &platform);
    assert_eq!(
        (
            state["state"].as_str(),
            state["runtimeSlot"].as_str(),
            state["hostEpoch"].as_u64(),
            state["machineId"].as_str()
        ),
        (Some("granted"), Some("owned-3fa91c07"), Some(3), Some(NODE_ID))
    );
    stop(running);

    // The owner withdraws it. The next heartbeat's reply says so, and the
    // machine stops claiming the identity.
    owner.withdrawn.store(true, Ordering::SeqCst);
    let before = platform.requests_to(HEARTBEAT).len();
    let running = spawn_run(home.path(), &platform);
    wait_until("the node to hear of the withdrawal", || platform.requests_to(HEARTBEAT).len() > before);
    wait_until("the grant to be dropped", || status(home.path(), &platform)["state"] == "off");
    stop(running);
    assert!(!home.path().join(".config/matrix-node/host.json").exists());
}

#[test]
fn capacity_reports_keep_arriving_when_the_platform_refuses_the_host_field() {
    let home = closed_home();
    let url_cell: Arc<Mutex<String>> = Arc::default();
    let cell = Arc::clone(&url_cell);
    // A platform whose idea of the host field differs from this node's: it
    // rejects any heartbeat that carries one.
    let platform = FakePlatform::start(move |request, nth| match request.path.as_str() {
        "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
        "/api/compute-nodes/enroll/poll" if nth == 0 => (200, r#"{"status":"pending"}"#.to_string()),
        "/api/compute-nodes/enroll/poll" => (200, ready_body()),
        REQUEST | GRANT => (
            200,
            format!(
                r#"{{"status":"granted","machineId":"{NODE_ID}","runtimeSlot":"owned-3fa91c07","hostEpoch":1}}"#
            ),
        ),
        HEARTBEAT if request.json().get("host").is_some() => {
            (400, r#"{"error":"invalid_request"}"#.to_string())
        }
        HEARTBEAT => (200, r#"{"status":"ok"}"#.to_string()),
        _ => (404, r#"{"error":"Not found"}"#.to_string()),
    });
    *url_cell.lock().expect("lock") = platform.url.clone();
    pair(home.path(), &platform);
    assert!(host(home.path(), &platform, &["host", "request", "--yes"]).status.success());
    let running = spawn_run(home.path(), &platform);
    let deadline = Instant::now() + Duration::from_secs(40);
    while !platform.requests_to(HEARTBEAT).iter().any(|beat| beat.json().get("host").is_none()) {
        assert!(Instant::now() < deadline, "the node never fell back to a report without the host field");
        std::thread::sleep(Duration::from_millis(100));
    }
    stop(running);
    let beats = platform.requests_to(HEARTBEAT);
    assert!(beats[0].json().get("host").is_some(), "it was offered first");
    assert_eq!(beats.iter().filter(|beat| beat.json().get("host").is_some()).count(), 1, "and only once");
    // The grant itself is kept: the platform did not withdraw it.
    assert_eq!(status(home.path(), &platform)["state"], "granted");
}

#[test]
fn only_the_platforms_own_denial_takes_a_grant_away_and_disconnecting_drops_it() {
    let home = closed_home();
    let url_cell: Arc<Mutex<String>> = Arc::default();
    let cell = Arc::clone(&url_cell);
    let blocked = Arc::new(AtomicBool::new(false));
    let edge = Arc::clone(&blocked);
    let platform = FakePlatform::start(move |request, nth| match request.path.as_str() {
        "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
        "/api/compute-nodes/enroll/poll" if nth == 0 => (200, r#"{"status":"pending"}"#.to_string()),
        "/api/compute-nodes/enroll/poll" => (200, ready_body()),
        // Something in front of the platform refuses for a while, in its
        // own words.
        GRANT if edge.load(Ordering::SeqCst) => (403, "<html>Forbidden</html>".to_string()),
        REQUEST | GRANT => (
            200,
            format!(
                r#"{{"status":"granted","machineId":"{NODE_ID}","runtimeSlot":"owned-3fa91c07","hostEpoch":1}}"#
            ),
        ),
        HEARTBEAT => (200, r#"{"status":"ok"}"#.to_string()),
        _ => (404, r#"{"error":"Not found"}"#.to_string()),
    });
    *url_cell.lock().expect("lock") = platform.url.clone();
    pair(home.path(), &platform);
    assert!(host(home.path(), &platform, &["host", "request", "--yes"]).status.success());
    blocked.store(true, Ordering::SeqCst);
    let running = spawn_run(home.path(), &platform);
    wait_until("the node to ask about its grant", || !platform.requests_to(GRANT).is_empty());
    // Long enough for the node to act on the answer it just got.
    std::thread::sleep(Duration::from_millis(500));
    stop(running);
    assert_eq!(status(home.path(), &platform)["state"], "granted", "a stray 403 is not a withdrawal");
    let record = home.path().join(".config/matrix-node/host.json");
    assert!(record.exists());

    // The grant was issued to this pairing and leaves with it.
    let gone = host(home.path(), &platform, &["disconnect", "--yes", "--local"]);
    assert!(gone.status.success(), "{}", stderr(&gone));
    assert!(!record.exists());
}

#[test]
fn a_grant_for_another_machine_or_with_a_made_up_slot_is_never_taken() {
    for (machine, slot) in [
        ("11111111-2222-4333-8444-555555555555", "owned-3fa91c07"),
        (NODE_ID, "owned-0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77"),
        (NODE_ID, "primary"),
    ] {
        let home = closed_home();
        let owner = Arc::new(Owner::default());
        owner.approved.store(true, Ordering::SeqCst);
        let platform = platform(Arc::clone(&owner), machine, slot);
        pair(home.path(), &platform);
        let asked = host(home.path(), &platform, &["host", "request", "--yes"]);
        assert_eq!(asked.status.code(), Some(1), "{machine} {slot}: {}", stdout(&asked));
        let running = spawn_run(home.path(), &platform);
        wait_until("a heartbeat", || !platform.requests_to(HEARTBEAT).is_empty());
        stop(running);
        assert!(
            platform.requests_to(HEARTBEAT).iter().all(|beat| beat.json().get("host").is_none()),
            "{machine} {slot}: nothing is claimed"
        );
        assert_ne!(status(home.path(), &platform)["state"], "granted");
    }
}

#[test]
fn an_approval_is_not_kept_where_another_account_could_swap_the_directory() {
    use std::os::unix::fs::PermissionsExt;
    let home = closed_home();
    let owner = Arc::new(Owner::default());
    owner.approved.store(true, Ordering::SeqCst);
    let platform = platform(Arc::clone(&owner), NODE_ID, "owned-3fa91c07");
    pair(home.path(), &platform);
    // Anyone may now rename what is inside `.config`, matrix-node's
    // directory included.
    let config = home.path().join(".config");
    std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o777)).expect("chmod");
    let refused = host(home.path(), &platform, &["host", "request", "--yes"]);
    assert_eq!(refused.status.code(), Some(1), "{}", stdout(&refused));
    assert!(stderr(&refused).contains("can be changed by other accounts"), "{}", stderr(&refused));
    assert!(!config.join("matrix-node/host.json").exists());
    assert_eq!(status(home.path(), &platform)["state"], "off");

    // Closed again, the same request is kept.
    std::fs::set_permissions(&config, std::fs::Permissions::from_mode(0o700)).expect("chmod");
    assert!(host(home.path(), &platform, &["host", "request", "--yes"]).status.success());
    assert_eq!(status(home.path(), &platform)["state"], "granted");
}

#[test]
fn nothing_is_asked_without_the_owners_yes_a_pairing_or_policys_leave() {
    let home = closed_home();
    let owner = Arc::new(Owner::default());
    let platform = platform(Arc::clone(&owner), NODE_ID, "owned-3fa91c07");
    // Not paired.
    let unpaired = host(home.path(), &platform, &["host", "request", "--yes"]);
    assert_eq!(unpaired.status.code(), Some(1));
    assert!(stderr(&unpaired).contains("matrix-node pair"), "{}", stderr(&unpaired));
    assert_eq!(status(home.path(), &platform)["state"], "not_paired");

    pair(home.path(), &platform);
    // No terminal to ask on and no --yes: what it means is shown, nothing is sent.
    let unasked = host(home.path(), &platform, &["host", "request"]);
    assert_eq!(unasked.status.code(), Some(1));
    assert!(stdout(&unasked).contains("full Matrix computer"), "{}", stdout(&unasked));
    assert!(stderr(&unasked).contains("host request --yes"), "{}", stderr(&unasked));
    for args in [&["host", "request", "--json"][..], &["host", "withdraw", "--yes"], &["host", "elect"]] {
        assert_eq!(host(home.path(), &platform, args).status.code(), Some(2), "{args:?}");
    }
    assert!(platform.requests_to(REQUEST).is_empty());

    // Withdrawing locally needs no platform and forgets everything held here.
    assert!(host(home.path(), &platform, &["host", "request", "--yes"]).status.success());
    assert_eq!(status(home.path(), &platform)["state"], "requested");
    let withdrawn = host(home.path(), &platform, &["host", "withdraw"]);
    assert!(withdrawn.status.success(), "{}", stderr(&withdrawn));
    assert_eq!(status(home.path(), &platform)["state"], "off");
}
