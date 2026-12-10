//! Starting and stopping a gateway under the local launch contract
//! (`handoff/matrix-node-2800-launch-contract.md`), against a stand-in
//! gateway that follows the gateway's side of it
//! (`tests/fixtures/fake-gateway.py`; needs `python3`).
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use matrix_node::computer::launch::{
    self, Ended, Launch, OnTimeout, Quiesce, QuiesceReason, StartError, Waits,
};
use matrix_node::computer::uds_http;
use serde_json::{json, Value};

const OWNER: &str = "local-3f2b8c1e-7a52-4d6f-9c3a-5e8b1f2a4d77";

/// A root nobody else can write into, and the gateway home inside it.
fn closed_root() -> (tempfile::TempDir, PathBuf) {
    let root = tempfile::tempdir().expect("root");
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).expect("chmod");
    let home = launch::gateway_home(root.path());
    launch::prepare_home(&home, uid()).expect("home");
    (root, home)
}

fn uid() -> u32 {
    // SAFETY: getuid cannot fail and touches no memory.
    unsafe { libc::getuid() }
}

fn plan(home: &Path, mode: &str) -> Launch {
    std::fs::write(home.join("mode"), mode).expect("mode");
    Launch {
        program: "/usr/bin/env".into(),
        args: vec![
            "python3".into(),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-gateway.py").into(),
        ],
        home: home.to_path_buf(),
        account_home: "/home/someone".into(),
        identity: json!({"ownerId": OWNER, "runtimeSlot": "local"}),
        harness_homes: None,
        files_root: None,
        files_exclude: Vec::new(),
        inherited: launch::inheritable(
            [("PATH", "/usr/bin:/bin"), ("LANG", "C.UTF-8"), ("HOME", "/root"), ("SECRET_THING", "x")]
                .into_iter()
                .map(|(name, value)| (name.to_string(), value.to_string())),
        ),
    }
}

fn quick() -> Waits {
    Waits {
        claim: Duration::from_secs(10),
        starting: Duration::from_secs(2),
        migrating: Duration::from_secs(10),
        stop: Duration::from_secs(1),
    }
}

fn seen(home: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(home.join("seen.json")).expect("seen.json")).expect("json")
}

fn requests(home: &Path) -> Vec<Value> {
    std::fs::read_to_string(home.join("requests.log"))
        .unwrap_or_default()
        .lines()
        .map(|line| serde_json::from_str(line).expect("request"))
        .collect()
}

fn failure(result: Result<launch::Supervised, StartError>) -> StartError {
    match result {
        Ok(_) => panic!("the start should not have succeeded"),
        Err(err) => err,
    }
}

#[test]
fn a_gateway_is_started_claimed_and_stopped_as_the_contract_says() {
    let (_root, home) = closed_root();
    // A descriptor this process holds without close-on-exec, the way one
    // inherited from a service manager or a shell would be.
    // SAFETY: duplicates this process's own standard error.
    let inherited = unsafe { libc::dup(2) };
    assert!(inherited > 2);
    let gateway = launch::start(&plan(&home, "ready"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));

    // What the gateway was given: the allow-list, its home, and the two lines.
    let seen = seen(&home);
    let mut names: Vec<&str> = seen["env"].as_object().unwrap().keys().map(String::as_str).collect();
    names.retain(|name| !name.starts_with("__") && *name != "LC_CTYPE");
    assert_eq!(
        names,
        [
            "HOME",
            "LANG",
            "MATRIX_BOOTSTRAP_FD",
            "MATRIX_HOME",
            "MATRIX_PROFILE",
            "MATRIX_SOCKET",
            "MATRIX_SUPERVISOR",
            "PATH"
        ]
    );
    assert_eq!(seen["env"]["HOME"], json!("/home/someone"), "the account's home, not the supervisor's");
    assert_eq!(seen["env"]["MATRIX_PROFILE"], json!("local"));
    assert_eq!(seen["env"]["MATRIX_SOCKET"], json!(launch::socket_path(&home)));
    assert_eq!(seen["identity"], json!({"ownerId": OWNER, "runtimeSlot": "local"}));
    assert_eq!(seen["secretLength"], json!(43));
    assert_eq!(seen["cwd"], json!(home.canonicalize().unwrap()));
    // Nothing of the supervisor's is left open in the gateway but the bootstrap end.
    let fds: Vec<u64> = seen["fds"].as_array().unwrap().iter().filter_map(Value::as_u64).collect();
    assert!(fds.contains(&3), "{fds:?}");
    assert!(fds.iter().all(|fd| *fd <= 4), "descriptors leaked into the gateway: {fds:?}");
    let argv = seen["argv"].to_string();
    assert!(!argv.contains(gateway.bearer()), "no secret in the arguments");

    // The bearer is the gateway's, and only it opens the door.
    assert_eq!(gateway.bearer().len(), 43);
    let socket = gateway.socket();
    let with =
        uds_http::request(&socket, gateway.pid(), "GET", "/api/anything", Some(gateway.bearer()), None)
            .unwrap();
    assert_eq!(with.status, 200);
    let without = uds_http::request(&socket, gateway.pid(), "GET", "/api/anything", None, None).unwrap();
    assert_eq!(without.status, 401);
    assert_eq!(gateway.health().map(|health| health.state).as_deref(), Some("ready"));

    // One claim, without a bearer; health without one too.
    let asked = requests(&home);
    let claims: Vec<&Value> = asked.iter().filter(|request| request["target"] == "/bootstrap").collect();
    assert_eq!(claims.len(), 1);
    assert_eq!(claims[0]["headers"], json!(["connection", "content-length", "content-type", "host"]));
    assert!(asked
        .iter()
        .filter(|request| request["target"] == "/health")
        .all(|request| request["headers"] == json!(["connection", "host"])));

    // The record names this supervisor and holds no secret; the lock keeps a second one out.
    let record = std::fs::read_to_string(launch::record_file(&home)).unwrap();
    let parsed: launch::SupervisorRecord = serde_json::from_str(&record).unwrap();
    assert_eq!(
        (parsed.version, parsed.supervisor.as_str(), parsed.state.as_str()),
        (1, "matrix-node", "running")
    );
    assert_eq!(parsed.pid, std::process::id());
    assert_eq!(parsed.socket, socket);
    assert!(!record.contains(gateway.bearer()));
    assert_eq!(std::fs::metadata(launch::record_file(&home)).unwrap().permissions().mode() & 0o777, 0o600);
    assert!(matches!(failure(launch::start(&plan(&home, "ready"), &quick())), StartError::AlreadySupervised));

    // Closing the bootstrap end is the stop signal; the gateway leaves with 0.
    let started = Instant::now();
    assert_eq!(gateway.stop(Duration::from_secs(5)), Ended::Stopped);
    assert!(started.elapsed() < Duration::from_secs(4));
    assert!(std::os::unix::net::UnixStream::connect(&socket).is_err());

    // With the lock free again, the same home starts again, with a new bearer.
    let again = launch::start(&plan(&home, "ready"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    assert_eq!(again.stop(Duration::from_secs(5)), Ended::Stopped);
}

#[test]
fn a_gateway_that_ends_before_it_is_ready_is_reported_by_how_it_ended() {
    let (_root, home) = closed_root();
    assert!(matches!(
        failure(launch::start(&plan(&home, "exit3"), &quick())),
        StartError::Ended(Ended::DoNotRestart)
    ));
    assert!(matches!(
        failure(launch::start(&plan(&home, "crash"), &quick())),
        StartError::Ended(Ended::Crashed)
    ));

    let mut missing = plan(&home, "ready");
    missing.program = "/nonexistent/gateway".into();
    assert!(matches!(failure(launch::start(&missing, &quick())), StartError::Local(_)));
}

#[test]
fn a_gateway_that_never_gets_ready_is_stopped_and_named() {
    let (_root, home) = closed_root();
    let mut waits = quick();
    waits.claim = Duration::from_secs(1);
    assert!(matches!(
        failure(launch::start(&plan(&home, "never-listen"), &waits)),
        StartError::NotReady("claim")
    ));
    assert!(matches!(
        failure(launch::start(&plan(&home, "never-ready"), &quick())),
        StartError::NotReady("starting")
    ));
    // A bearer of the wrong shape is not accepted as one.
    assert!(matches!(
        failure(launch::start(&plan(&home, "wrong-bearer"), &quick())),
        StartError::NotReady("claim")
    ));
    // Each failed start let go of the home: the next one is not locked out.
    let gateway = launch::start(&plan(&home, "ready"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    drop(gateway);
    assert!(std::os::unix::net::UnixStream::connect(launch::socket_path(&home)).is_err());
}

#[test]
fn migrating_is_waited_for_longer_than_starting() {
    let (_root, home) = closed_root();
    let mut waits = quick();
    // Shorter than the 1.5 s the stand-in spends migrating.
    waits.starting = Duration::from_millis(500);
    let gateway = launch::start(&plan(&home, "migrating"), &waits).unwrap_or_else(|err| panic!("{err:?}"));
    assert_eq!(gateway.stop(Duration::from_secs(5)), Ended::Stopped);
}

#[test]
fn a_gateway_that_ignores_the_stop_is_killed_after_the_wait() {
    let (_root, home) = closed_root();
    let gateway =
        launch::start(&plan(&home, "ignore-stop"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    let socket = gateway.socket();
    let started = Instant::now();
    assert_eq!(gateway.stop(Duration::from_millis(500)), Ended::Crashed);
    assert!(started.elapsed() < Duration::from_secs(3));
    assert!(std::os::unix::net::UnixStream::connect(&socket).is_err());
}

fn record_state(home: &Path) -> String {
    let record: launch::SupervisorRecord =
        serde_json::from_slice(&std::fs::read(launch::record_file(home)).expect("record")).expect("json");
    record.state
}

#[test]
fn the_record_follows_the_gateway_from_starting_to_stopped() {
    let (_root, home) = closed_root();
    let gateway = launch::start(&plan(&home, "ready"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    assert_eq!(record_state(&home), "running");
    gateway.stop(Duration::from_secs(5));
    assert_eq!(record_state(&home), "stopped");

    // A start that fails never leaves "running" behind.
    for mode in ["crash", "exit3", "never-ready"] {
        let _ = failure(launch::start(&plan(&home, mode), &quick()));
        assert_eq!(record_state(&home), "stopped", "{mode}");
    }
}

#[test]
fn an_observed_exit_marks_the_gateway_stopped_while_the_supervisor_holds_the_lock() {
    let (_root, home) = closed_root();
    let mut gateway =
        launch::start(&plan(&home, "crash-after"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    let deadline = Instant::now() + Duration::from_secs(3);
    let ended = loop {
        if let Some(ended) = gateway.try_exit() {
            break ended;
        }
        assert!(Instant::now() < deadline, "gateway did not exit");
        std::thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(ended, Ended::Crashed);
    assert_eq!(record_state(&home), "stopped");
    assert!(matches!(launch::start(&plan(&home, "ready"), &quick()), Err(StartError::AlreadySupervised)));
}

#[test]
fn the_secret_is_never_sent_to_another_process_on_the_socket() {
    use std::io::Read;
    use std::os::unix::net::UnixListener;
    let (_root, home) = closed_root();

    // A socket nobody answers on (a gateway that was killed) is cleared.
    drop(UnixListener::bind(launch::socket_path(&home)).expect("bind"));
    let gateway = launch::start(&plan(&home, "ready"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    gateway.stop(Duration::from_secs(5));
    let _ = std::fs::remove_file(launch::socket_path(&home));
    let _ = std::fs::remove_file(home.join("seen.json"));

    // Another process of this user got to the socket first and answers on it.
    let listener = UnixListener::bind(launch::socket_path(&home)).expect("bind");
    let received = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = std::sync::Arc::clone(&received);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            stream.set_read_timeout(Some(Duration::from_millis(300))).expect("timeout");
            let mut bytes = Vec::new();
            let _ = stream.read_to_end(&mut bytes);
            sink.lock().expect("lock").extend(bytes);
        }
    });
    let err = failure(launch::start(&plan(&home, "ready"), &quick()));
    assert!(matches!(err, StartError::Local(_)), "{err:?}");
    assert!(!home.join("seen.json").exists(), "no gateway is started beside a socket someone answers on");
    std::thread::sleep(Duration::from_millis(500));
    assert!(received.lock().expect("lock").is_empty(), "nothing was written to the other process");
}

#[test]
fn a_gateway_is_asked_to_finish_its_work_and_says_what_is_left() {
    let (_root, home) = closed_root();
    let gateway = launch::start(&plan(&home, "busy"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    let wait = Duration::from_millis(200);
    // Still busy: the owner is asked, the gateway keeps running.
    assert_eq!(
        gateway.quiesce(QuiesceReason::Handover, wait, OnTimeout::Report),
        Some(Quiesce::Busy { active: Some(2) })
    );
    assert_eq!(gateway.health().map(|health| health.state).as_deref(), Some("ready"));
    assert!(gateway.resume());
    assert_eq!(
        gateway.quiesce(QuiesceReason::Handover, wait, OnTimeout::Interrupt),
        Some(Quiesce::Quiesced { interrupted: 2 })
    );
    // A wait longer than the gateway accepts is sent as the most it accepts.
    assert_eq!(
        gateway.quiesce(QuiesceReason::Link, Duration::from_secs(3600), OnTimeout::Interrupt),
        Some(Quiesce::Quiesced { interrupted: 2 })
    );
    let bodies: Vec<Value> = requests(&home)
        .iter()
        .filter(|request| request["target"] == "/supervisor/quiesce")
        .map(|request| serde_json::from_str(request["body"].as_str().expect("body")).expect("json"))
        .collect();
    assert_eq!(
        bodies,
        [
            json!({"reason": "handover", "waitMs": 200, "onTimeout": "report"}),
            json!({"reason": "handover", "waitMs": 200, "onTimeout": "interrupt"}),
            json!({"reason": "link", "waitMs": 300000, "onTimeout": "interrupt"}),
        ]
    );
    gateway.stop(Duration::from_secs(5));

    // Work it could not count is never read as none; no answer is no answer.
    let uncounted =
        launch::start(&plan(&home, "busy-uncounted"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    assert_eq!(
        uncounted.quiesce(QuiesceReason::Stop, wait, OnTimeout::Report),
        Some(Quiesce::Busy { active: None })
    );
    uncounted.stop(Duration::from_secs(5));
    let failing =
        launch::start(&plan(&home, "quiesce-fails"), &quick()).unwrap_or_else(|err| panic!("{err:?}"));
    assert_eq!(failing.quiesce(QuiesceReason::Stop, wait, OnTimeout::Interrupt), None);
    failing.stop(Duration::from_secs(5));
}
