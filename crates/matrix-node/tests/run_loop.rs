//! The `run` loop against a fake platform over real HTTP, with virtual time
//! so hours of pacing run in milliseconds. Covers signing, the 15 s / 60 s
//! cadence, back-off, clock correction, revocation, and the fake-pressure
//! journey from the 2782 capacity addendum (CJ-B).
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use common::*;
use ed25519_dalek::{Signature, VerifyingKey};
use matrix_node::capacity::{
    AgentFootprint, Cpu, Disk, Memory, Monitor, Power, PressureReading, Sample, Sampler,
};
use matrix_node::daemon::{Daemon, Exit, Pacer, Phase, RunState};
use matrix_node::http::PlatformClient;
use matrix_node::identity::Identity;
use matrix_node::log::{Level, Logger};
use matrix_node::node::NodeRecord;
use matrix_node::paths::NodePaths;
use matrix_node::reach::Reach;
use sha2::{Digest, Sha256};

const HEARTBEAT: &str = "/api/compute-nodes/heartbeat";
const GIB: u64 = 1024 * 1024 * 1024;
const WALL_START_MS: u64 = 1_796_752_805_000;

/// Virtual time: sleeping just moves the clock. Stops the loop once the
/// clock passes `stop_at_ms`.
struct FakePacer {
    now_ms: u64,
    stop_at_ms: u64,
}

impl Pacer for FakePacer {
    fn now_ms(&self) -> u64 {
        self.now_ms
    }

    fn wall(&self) -> SystemTime {
        UNIX_EPOCH + Duration::from_millis(WALL_START_MS + self.now_ms)
    }

    fn sleep(&mut self, duration: Duration) -> bool {
        self.now_ms += duration.as_millis() as u64;
        self.now_ms <= self.stop_at_ms
    }

    fn jitter(&mut self) -> f64 {
        0.0
    }
}

/// Produces the `n`th sample from a closure.
struct ScriptedSampler {
    calls: usize,
    make: Box<dyn FnMut(usize) -> Sample + Send>,
}

impl Sampler for ScriptedSampler {
    fn sample(&mut self) -> matrix_node::error::Result<Sample> {
        let sample = (self.make)(self.calls);
        self.calls += 1;
        Ok(sample)
    }
}

fn healthy() -> Sample {
    Sample {
        memory: Memory {
            total_bytes: 16 * GIB,
            available_bytes: 10 * GIB,
            swap_total_bytes: 4 * GIB,
            swap_used_bytes: 0,
            swap_growth_bytes_per_min: 0,
        },
        pressure: PressureReading::LinuxPsi { some_avg10: 0.0, full_avg10: 0.0 },
        cpu: Cpu { cores: 8, load_1m: 0.5 },
        disk: Disk { free_bytes: 100 * GIB, mount: "/".into() },
        power: Power { on_ac: true, battery_pct: None, lid_inhibit_active: false },
        agent_footprints: vec![],
    }
}

fn busy() -> Sample {
    Sample {
        agent_footprints: vec![AgentFootprint { node_id: "agent-1".into(), rss_bytes: GIB }],
        ..healthy()
    }
}

struct Fixture {
    _home: tempfile::TempDir,
    paths: NodePaths,
    key: VerifyingKey,
}

fn fixture(platform_url: &str) -> Fixture {
    let home = tempfile::tempdir().expect("home");
    let paths = NodePaths {
        config_dir: home.path().join("config"),
        state_dir: home.path().join("state"),
        bin_dir: home.path().join("bin"),
    };
    let identity = Identity::load_or_create(&paths).expect("identity");
    let key_bytes: [u8; 32] =
        URL_SAFE_NO_PAD.decode(identity.public_key()).expect("key").try_into().expect("32");
    NodeRecord {
        node_id: NODE_ID.into(),
        owner_id: OWNER_ID.into(),
        display_name: "old-thinkpad".into(),
        revision: 1,
        platform_url: platform_url.into(),
        paired_at: "2026-12-08T18:00:05.000Z".into(),
        tailscale_login_server: None,
    }
    .save(&paths)
    .expect("node");
    std::fs::create_dir_all(&paths.state_dir).expect("state dir");
    Fixture { _home: home, paths, key: VerifyingKey::from_bytes(&key_bytes).expect("verifying key") }
}

/// Runs the loop for `virtual_ms` of virtual time and returns how it ended.
fn run_for(fixture: &Fixture, make: impl FnMut(usize) -> Sample + Send + 'static, virtual_ms: u64) -> Exit {
    let mut log: Vec<u8> = Vec::new();
    let logger = Logger::new(Level::Error, &mut log);
    let node = NodeRecord::load(&fixture.paths).expect("load").expect("paired");
    let mut daemon = Daemon {
        paths: &fixture.paths,
        client: PlatformClient::new(&node.platform_url),
        node,
        identity: Identity::load(&fixture.paths).expect("load").expect("key"),
        monitor: Monitor::new(Box::new(ScriptedSampler { calls: 0, make: Box::new(make) }), "x86_64"),
        reach: Box::new(|| Reach { user: Some("pi".into()), ssh: None, tailscale: None }),
        chores: None,
        logger: &logger,
    };
    daemon.run(&mut FakePacer { now_ms: 0, stop_at_ms: virtual_ms }).expect("loop")
}

fn heartbeats(platform: &FakePlatform) -> Vec<Recorded> {
    platform.requests_to(HEARTBEAT)
}

fn uptimes(platform: &FakePlatform) -> Vec<u64> {
    heartbeats(platform)
        .iter()
        .map(|request| request.json()["uptimeSec"].as_u64().expect("uptimeSec"))
        .collect()
}

fn state(paths: &NodePaths) -> RunState {
    RunState::read(paths).expect("read state").expect("state file")
}

fn ok_platform() -> FakePlatform {
    FakePlatform::start(|_, _| (200, r#"{"status":"ok"}"#.to_string()))
}

#[test]
fn chores_run_at_start_and_then_about_once_a_minute() {
    let platform = ok_platform();
    let fixture = fixture(&platform.url);
    let mut log: Vec<u8> = Vec::new();
    let logger = Logger::new(Level::Error, &mut log);
    let node = NodeRecord::load(&fixture.paths).expect("load").expect("paired");
    let mut ran: Vec<u64> = Vec::new();
    {
        let mut daemon = Daemon {
            paths: &fixture.paths,
            client: PlatformClient::new(&node.platform_url),
            node,
            identity: Identity::load(&fixture.paths).expect("load").expect("key"),
            monitor: Monitor::new(
                Box::new(ScriptedSampler { calls: 0, make: Box::new(|_| busy()) }),
                "x86_64",
            ),
            reach: Box::new(|| Reach { user: None, ssh: None, tailscale: None }),
            chores: Some(Box::new(|now_ms| {
                ran.push(now_ms);
                matrix_node::daemon::ChoreObservation {
                    reach_changed: false,
                    engine_version: (now_ms < 60_000).then(|| "0.1.23".to_owned()),
                }
            })),
            logger: &logger,
        };
        daemon.run(&mut FakePacer { now_ms: 0, stop_at_ms: 130_000 }).expect("loop");
    }
    assert_eq!(ran, vec![0, 60_000, 120_000]);
    for request in heartbeats(&platform) {
        let body = request.json();
        let before_stop = body["uptimeSec"].as_u64().unwrap() < 60;
        assert_eq!(body.get("engineVersion").and_then(|v| v.as_str()), before_stop.then_some("0.1.23"));
    }
}

#[test]
fn a_chore_that_changes_how_the_machine_is_reached_is_reported_at_once() {
    let platform = ok_platform();
    let fixture = fixture(&platform.url);
    let mut log: Vec<u8> = Vec::new();
    let logger = Logger::new(Level::Error, &mut log);
    let node = NodeRecord::load(&fixture.paths).expect("load").expect("paired");
    let looked = std::cell::Cell::new(0u32);
    {
        let mut daemon = Daemon {
            paths: &fixture.paths,
            client: PlatformClient::new(&node.platform_url),
            node,
            identity: Identity::load(&fixture.paths).expect("load").expect("key"),
            monitor: Monitor::new(
                Box::new(ScriptedSampler { calls: 0, make: Box::new(|_| busy()) }),
                "x86_64",
            ),
            reach: Box::new(|| {
                looked.set(looked.get() + 1);
                Reach { user: None, ssh: None, tailscale: None }
            }),
            // Something about reachability changed at the one-minute chore.
            chores: Some(Box::new(|now_ms| matrix_node::daemon::ChoreObservation {
                reach_changed: now_ms == 60_000,
                engine_version: None,
            })),
            logger: &logger,
        };
        daemon.run(&mut FakePacer { now_ms: 0, stop_at_ms: 100_000 }).expect("loop");
    }
    // Once at start and once more at 60 s, well inside the usual five minutes.
    assert_eq!(looked.get(), 2);
}

#[test]
fn every_heartbeat_is_signed_over_its_exact_body() {
    let platform = ok_platform();
    let fixture = fixture(&platform.url);
    assert_eq!(run_for(&fixture, |_| busy(), 31_000), Exit::Stopped);

    let sent = heartbeats(&platform);
    assert_eq!(sent.len(), 3, "t = 0, 15 and 30 s");
    let mut nonces = std::collections::HashSet::new();
    for (index, request) in sent.iter().enumerate() {
        assert_eq!(request.method, "POST");
        assert_eq!(request.header("x-matrix-node-id"), NODE_ID);
        let timestamp: u64 = request.header("x-matrix-node-timestamp").parse().expect("timestamp");
        assert_eq!(timestamp, WALL_START_MS + index as u64 * 15_000);
        let nonce = request.header("x-matrix-node-nonce");
        assert!(nonces.insert(nonce.to_string()), "nonces must never repeat");
        let body_hash: String = Sha256::digest(&request.body).iter().map(|b| format!("{b:02x}")).collect();
        let message = serde_json::json!([
            "matrix-compute-node-v1",
            OWNER_ID,
            NODE_ID,
            1,
            nonce,
            timestamp,
            "POST",
            HEARTBEAT,
            body_hash
        ])
        .to_string();
        let signature: [u8; 64] = URL_SAFE_NO_PAD
            .decode(request.header("x-matrix-node-signature"))
            .expect("b64")
            .try_into()
            .expect("64");
        fixture
            .key
            .verify_strict(message.as_bytes(), &Signature::from_bytes(&signature))
            .expect("signature verifies");
        assert!(request.body.len() <= 16 * 1024);
    }

    let body = sent[0].json();
    assert_eq!(body["agentVersion"], env!("CARGO_PKG_VERSION"));
    assert_eq!(body["capacity"]["memory"]["totalBytes"], 16 * GIB);
    assert_eq!(body["capacity"]["agentFootprints"][0]["nodeId"], "agent-1");
    assert_eq!(body["capacity"]["sampledAt"], "2026-12-08T18:00:05.000Z");
    assert_eq!(body["reach"]["user"], "pi");
}

#[test]
fn idle_nodes_report_every_minute_and_busy_nodes_every_fifteen_seconds() {
    let platform = ok_platform();
    assert_eq!(run_for(&fixture(&platform.url), |_| healthy(), 185_000), Exit::Stopped);
    assert_eq!(uptimes(&platform), vec![0, 60, 120, 180]);

    let busy_platform = ok_platform();
    run_for(&fixture(&busy_platform.url), |_| busy(), 50_000);
    assert_eq!(uptimes(&busy_platform), vec![0, 15, 30, 45]);
}

#[test]
fn fake_pressure_is_reported_early_and_recovers_after_three_clear_minutes() {
    let platform = ok_platform();
    let fixture = fixture(&platform.url);
    // Samples are 15 s apart. Memory stalls hard from 75 s to 135 s.
    let exit = run_for(
        &fixture,
        |n| {
            let seconds = n as u64 * 15;
            let full = if (75..=135).contains(&seconds) { 5.0 } else { 0.0 };
            Sample {
                pressure: PressureReading::LinuxPsi { some_avg10: full * 2.0, full_avg10: full },
                ..healthy()
            }
        },
        400_000,
    );
    assert_eq!(exit, Exit::Stopped);

    let levels: Vec<(u64, String)> = heartbeats(&platform)
        .iter()
        .map(|request| {
            let body = request.json();
            (
                body["uptimeSec"].as_u64().expect("uptime"),
                body["capacity"]["pressureState"]["level"].as_str().expect("level").to_string(),
            )
        })
        .collect();
    let at =
        |seconds: u64| levels.iter().find(|(uptime, _)| *uptime == seconds).map(|(_, level)| level.as_str());

    assert_eq!(at(0), Some("ok"));
    assert_eq!(at(60), Some("ok"));
    // The stall starts at 75 s, between two idle heartbeats: it must not
    // wait for the 120 s one.
    assert_eq!(at(75), Some("pressured"), "pressure must be reported as soon as it is seen: {levels:?}");
    let first = heartbeats(&platform).iter().find(|r| r.json()["uptimeSec"] == 75).expect("75 s").json();
    assert_eq!(first["capacity"]["pressureState"]["reasons"], serde_json::json!(["psi_full"]));
    // Clear from 150 s: still pressured until three clear minutes have passed.
    assert!(
        levels
            .iter()
            .filter(|(uptime, _)| (150..330).contains(uptime))
            .all(|(_, level)| level == "pressured"),
        "{levels:?}"
    );
    let recovered = levels.iter().find(|(uptime, level)| *uptime >= 330 && level == "ok");
    assert!(recovered.is_some(), "the machine must return to ok: {levels:?}");
    assert_eq!(
        state(&fixture.paths).pressure_level.map(|level| format!("{level:?}")),
        Some("Ok".to_string())
    );
}

#[test]
fn failures_back_off_then_the_node_recovers_on_its_own() {
    let platform = FakePlatform::start(|_, nth| {
        if nth < 3 {
            (503, r#"{"error":"Unavailable"}"#.to_string())
        } else {
            (200, r#"{"status":"ok"}"#.to_string())
        }
    });
    let fixture = fixture(&platform.url);
    run_for(&fixture, |_| busy(), 75_000);
    // 0 s fails, +10 s fails (never sooner than the platform's rate limit),
    // +15 s fails, +30 s succeeds, then every 15 s.
    assert_eq!(uptimes(&platform), vec![0, 10, 25, 55, 70]);
    let state = state(&fixture.paths);
    assert_eq!(state.consecutive_failures, 0);
    assert_eq!(state.last_error, None);
    assert!(state.last_ok_at.is_some());
}

#[test]
fn an_unreachable_platform_never_stops_the_loop() {
    let fixture = fixture(&dead_url());
    assert_eq!(run_for(&fixture, |_| healthy(), 40_000), Exit::Stopped);
    let state = state(&fixture.paths);
    assert_eq!(state.phase, Phase::Stopped);
    assert!(state.consecutive_failures >= 3, "{state:?}");
    assert_eq!(state.last_error.as_deref(), Some("network"));
    assert_eq!(state.last_ok_at, None);
}

#[test]
fn rate_limits_are_respected() {
    let platform = FakePlatform::start(|_, nth| {
        if nth == 0 {
            (429, r#"{"error":"Too many requests"}"#.to_string())
        } else {
            (200, r#"{"status":"ok"}"#.to_string())
        }
    });
    run_for(&fixture(&platform.url), |_| busy(), 50_000);
    // A first 429 is the ordinary 10 s per-node limit, not a reason to wait long.
    assert_eq!(uptimes(&platform), vec![0, 10, 25, 40]);
}

#[test]
fn a_wrong_clock_is_corrected_from_the_platform_reply() {
    let server_time_ms: u64 = WALL_START_MS + 3_600_000; // the node is an hour behind
    let platform = FakePlatform::start(move |_, nth| {
        if nth == 0 {
            (401, format!(r#"{{"error":"clock_skew","serverTimeMs":{server_time_ms}}}"#))
        } else {
            (200, r#"{"status":"ok"}"#.to_string())
        }
    });
    let fixture = fixture(&platform.url);
    run_for(&fixture, |_| busy(), 12_000);
    let sent = heartbeats(&platform);
    assert_eq!(sent.len(), 2, "one retry, at the rate limit");
    let retried: u64 = sent[1].header("x-matrix-node-timestamp").parse().expect("timestamp");
    assert_eq!(
        retried,
        server_time_ms + 10_000,
        "the retry is signed with the corrected clock, ten seconds later"
    );
    assert_eq!(state(&fixture.paths).last_error, None);
}

#[test]
fn a_revoked_node_stops_for_good() {
    for status in [401, 403, 404, 410] {
        let body = r#"{"error":"revoked"}"#;
        let platform = FakePlatform::start(move |_, _| (status, body.to_string()));
        let fixture = fixture(&platform.url);
        assert_eq!(run_for(&fixture, |_| healthy(), 600_000), Exit::Revoked, "HTTP {status}");
        assert_eq!(heartbeats(&platform).len(), 1, "a revoked node must not keep knocking");
        let state = state(&fixture.paths);
        assert_eq!(state.phase, Phase::Revoked);
        assert_eq!(state.last_error.as_deref(), Some("revoked"));
    }
}

#[test]
fn an_unexplained_401_is_retried_not_treated_as_revocation() {
    let platform = FakePlatform::start(|_, nth| {
        if nth == 0 {
            (401, r#"{"error":"Unauthorized"}"#.to_string())
        } else {
            (200, r#"{"status":"ok"}"#.to_string())
        }
    });
    let fixture = fixture(&platform.url);
    assert_eq!(run_for(&fixture, |_| busy(), 12_000), Exit::Stopped);
    assert_eq!(uptimes(&platform), vec![0, 10]);
    assert_eq!(state(&fixture.paths).last_error, None);
}

#[test]
fn a_bare_404_is_retried_not_treated_as_removal() {
    // The heartbeat route missing for a moment (a platform rollout).
    let platform = FakePlatform::start(|_, nth| {
        if nth == 0 {
            (404, r#"{"error":"Not found"}"#.to_string())
        } else {
            (200, r#"{"status":"ok"}"#.to_string())
        }
    });
    let fixture = fixture(&platform.url);
    assert_eq!(run_for(&fixture, |_| busy(), 12_000), Exit::Stopped);
    assert_eq!(uptimes(&platform), vec![0, 10]);
}

#[test]
fn an_agent_starting_on_an_idle_machine_is_reported_without_waiting_out_the_minute() {
    let platform = ok_platform();
    // Idle for the samples at 0 and 15 s; an agent runs from 30 s.
    run_for(&fixture(&platform.url), |n| if n >= 2 { busy() } else { healthy() }, 62_000);
    assert_eq!(uptimes(&platform), vec![0, 30, 45, 60]);
}

/// Counts how often the loop goes to sleep.
struct CountingPacer {
    inner: FakePacer,
    sleeps: u32,
}

impl Pacer for CountingPacer {
    fn now_ms(&self) -> u64 {
        self.inner.now_ms()
    }

    fn wall(&self) -> SystemTime {
        self.inner.wall()
    }

    fn sleep(&mut self, duration: Duration) -> bool {
        self.sleeps += 1;
        self.inner.sleep(duration)
    }

    fn jitter(&mut self) -> f64 {
        0.0
    }
}

/// Fails every sample except the first and the third.
struct FlakySampler(usize);

impl Sampler for FlakySampler {
    fn sample(&mut self) -> matrix_node::error::Result<Sample> {
        self.0 += 1;
        if self.0 == 1 || self.0 == 3 {
            Ok(busy())
        } else {
            Err(matrix_node::error::Error::local("meminfo unreadable"))
        }
    }
}

#[test]
fn a_failing_sampler_sends_nothing_stale_and_does_not_spin() {
    let platform = ok_platform();
    let fixture = fixture(&platform.url);
    let mut log: Vec<u8> = Vec::new();
    let logger = Logger::new(Level::Error, &mut log);
    let node = NodeRecord::load(&fixture.paths).expect("load").expect("paired");
    let mut daemon = Daemon {
        paths: &fixture.paths,
        client: PlatformClient::new(&node.platform_url),
        node,
        identity: Identity::load(&fixture.paths).expect("load").expect("key"),
        monitor: Monitor::new(Box::new(FlakySampler(0)), "x86_64"),
        reach: Box::new(|| Reach { user: None, ssh: None, tailscale: None }),
        chores: None,
        logger: &logger,
    };
    let mut pacer = CountingPacer { inner: FakePacer { now_ms: 0, stop_at_ms: 100_000 }, sleeps: 0 };
    daemon.run(&mut pacer).expect("loop");
    // Samples at 0 s (sent) and 30 s (sent) work; the one at 15 s and all
    // later ones fail, so nothing else is sent.
    assert_eq!(uptimes(&platform), vec![0, 30]);
    assert!(pacer.sleeps < 20, "the loop must wait for the next sample, not spin: {} sleeps", pacer.sleeps);
    assert_eq!(state(&fixture.paths).last_error.as_deref(), Some("sample"));
}

#[test]
fn a_rename_in_matrix_reaches_the_local_record_and_hostile_names_do_not() {
    let platform =
        FakePlatform::start(|_, _| (200, r#"{"status":"ok","displayName":"study-laptop"}"#.to_string()));
    let fixture = fixture(&platform.url);
    run_for(&fixture, |_| healthy(), 1_000);
    assert_eq!(NodeRecord::load(&fixture.paths).expect("load").expect("node").display_name, "study-laptop");

    let hostile =
        FakePlatform::start(|_, _| (200, "{\"status\":\"ok\",\"displayName\":\"x\\u001b[2J\"}".to_string()));
    let fixture = fixture_at(&hostile.url);
    run_for(&fixture, |_| healthy(), 1_000);
    assert_eq!(NodeRecord::load(&fixture.paths).expect("load").expect("node").display_name, "old-thinkpad");
}

fn fixture_at(url: &str) -> Fixture {
    fixture(url)
}

#[test]
fn a_200_that_is_not_the_platforms_ok_is_not_mistaken_for_delivery() {
    // A captive portal or proxy answering 200 with its own page.
    let platform = FakePlatform::start(|_, _| (200, "<html>ok</html>".to_string()));
    let fixture = fixture(&platform.url);
    run_for(&fixture, |_| busy(), 12_000);
    assert_eq!(uptimes(&platform), vec![0, 10], "retried with back-off, not on the healthy cadence");
    let state = state(&fixture.paths);
    assert_eq!(state.last_error.as_deref(), Some("bad_reply"));
    assert_eq!(state.last_ok_at, None);
}

#[test]
fn many_agents_never_push_a_heartbeat_past_the_body_limit() {
    let platform = ok_platform();
    let crowded = || Sample {
        agent_footprints: (0..1024)
            .map(|i| AgentFootprint { node_id: format!("agent-{i:04}-{}", "x".repeat(100)), rss_bytes: i })
            .collect(),
        ..healthy()
    };
    run_for(&fixture(&platform.url), move |_| crowded(), 1_000);
    let sent = heartbeats(&platform);
    assert!(sent[0].body.len() <= 15 * 1024, "{} bytes", sent[0].body.len());
    assert_eq!(sent[0].json()["agentFootprintsTruncated"], true);
}

#[test]
fn the_state_file_tracks_a_run_from_start_to_stop() {
    let platform = ok_platform();
    let fixture = fixture(&platform.url);
    let seen: Arc<Mutex<Vec<Phase>>> = Arc::default();
    let observer = Arc::clone(&seen);
    let paths = fixture.paths.clone();
    run_for(
        &fixture,
        move |n| {
            // From the second sample on, the state file from the first
            // heartbeat must already be on disk.
            if n == 1 {
                observer.lock().expect("lock").push(state(&paths).phase);
            }
            busy()
        },
        20_000,
    );
    assert_eq!(*seen.lock().expect("lock"), vec![Phase::Running]);
    let last = state(&fixture.paths);
    assert_eq!(last.phase, Phase::Stopped);
    assert_eq!(last.pid, std::process::id());
    assert_eq!(last.version, env!("CARGO_PKG_VERSION"));
    assert_eq!(last.started_at, "2026-12-08T18:00:05.000Z");
    let mode = std::os::unix::fs::MetadataExt::mode(
        &std::fs::metadata(Path::new(&fixture.paths.state_file())).expect("stat"),
    );
    assert_eq!(mode & 0o777, 0o600);
}
