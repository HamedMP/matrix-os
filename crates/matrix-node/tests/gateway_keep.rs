//! Keeping a gateway running: the restart rules of the local launch
//! contract (§5 and §6), against the stand-in gateway
//! (`tests/fixtures/fake-gateway.py`; needs `python3`).
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use matrix_node::computer::keep::{keep_running, Event, Outcome, Policy, Stop, StopWhy};
use matrix_node::computer::launch::{self, Ended, Launch, Quiesce, Waits};
use serde_json::json;

fn closed_root() -> (tempfile::TempDir, PathBuf) {
    let root = tempfile::tempdir().expect("root");
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).expect("chmod");
    let home = launch::gateway_home(root.path());
    // SAFETY: getuid cannot fail and touches no memory.
    launch::prepare_home(&home, unsafe { libc::getuid() }).expect("home");
    (root, home)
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
        identity: json!({"ownerId": "local-3f2b8c1e-7a52-4d6f-9c3a-5e8b1f2a4d77", "runtimeSlot": "local"}),
        harness_homes: None,
        files_root: None,
        files_exclude: Vec::new(),
        inherited: vec![("PATH".into(), "/usr/bin:/bin".into())],
    }
}

/// The contract's rules with waits short enough for a test.
fn quick() -> Policy {
    Policy {
        waits: Waits {
            claim: Duration::from_secs(10),
            starting: Duration::from_secs(2),
            migrating: Duration::from_secs(10),
            stop: Duration::from_secs(2),
        },
        health_every: Duration::from_millis(150),
        missed_checks: 3,
        pauses: [10, 20, 40, 80, 160].into_iter().map(Duration::from_millis).collect(),
        steady: Duration::from_secs(600),
        drain: Duration::from_millis(1500),
        shutdown_drain: Duration::from_millis(300),
        drain_slice: Duration::from_millis(500),
    }
}

/// Runs the loop with the gateway behaving as `modes` say, one per start
/// (the last one for every later start). `on_event` may set the stop flag.
fn run(
    home: &Path,
    modes: &[&str],
    policy: &Policy,
    mut on_event: impl FnMut(&Event, &Stop),
) -> (Outcome, Vec<Event>, usize) {
    let stop = Stop::new();
    let mut starts = 0;
    let mut events = Vec::new();
    let outcome = keep_running(
        &mut || {
            let mode = modes[starts.min(modes.len() - 1)];
            starts += 1;
            Ok(plan(home, mode))
        },
        policy,
        &stop,
        &mut |event| {
            on_event(&event, &stop);
            events.push(event);
        },
    );
    (outcome, events, starts)
}

fn nothing_listens(home: &Path) -> bool {
    std::os::unix::net::UnixStream::connect(launch::socket_path(home)).is_err()
}

#[test]
fn a_gateway_that_crashes_is_started_again_with_growing_pauses_until_it_is_ready() {
    let (_root, home) = closed_root();
    let (outcome, events, starts) = run(&home, &["crash", "crash", "ready"], &quick(), |event, stop| {
        if matches!(event, Event::Ready { .. }) {
            stop.ask(StopWhy::Owner);
        }
    });
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(starts, 3);
    assert_eq!(
        events[..7],
        [
            Event::Starting,
            Event::Ended(Ended::Crashed),
            Event::Restarting { after: Duration::from_millis(10), failures: 1 },
            Event::Starting,
            Event::Ended(Ended::Crashed),
            Event::Restarting { after: Duration::from_millis(20), failures: 2 },
            Event::Starting,
        ]
    );
    assert!(matches!(events[7], Event::Ready { .. }));
    assert_eq!(events[8], Event::Draining);
    assert_eq!(events[9], Event::Drained(Some(Quiesce::Quiesced { interrupted: 0 })));
    assert_eq!(events.len(), 10);
    assert!(nothing_listens(&home), "asked to stop, the loop leaves no gateway behind");
}

#[test]
fn after_the_last_pause_a_gateway_that_still_fails_is_left_down() {
    let (_root, home) = closed_root();
    let (outcome, events, starts) = run(&home, &["crash"], &quick(), |_, _| {});
    assert!(matches!(outcome, Outcome::GaveUp { failures: 6 }), "{outcome:?}");
    assert_eq!(starts, 6, "one start and five restarts");
    let pauses: Vec<u128> = events
        .iter()
        .filter_map(|event| match event {
            Event::Restarting { after, .. } => Some(after.as_millis()),
            _ => None,
        })
        .collect();
    assert_eq!(pauses, [10, 20, 40, 80, 160]);
}

#[test]
fn exit_3_is_never_restarted_before_or_after_ready() {
    let (_root, home) = closed_root();
    let (outcome, events, starts) = run(&home, &["exit3"], &quick(), |_, _| {});
    assert!(matches!(outcome, Outcome::DoNotRestart), "{outcome:?}");
    assert_eq!((starts, events), (1, vec![Event::Starting, Event::Ended(Ended::DoNotRestart)]));

    let (outcome, events, starts) = run(&home, &["exit3-after"], &quick(), |_, _| {});
    assert!(matches!(outcome, Outcome::DoNotRestart), "{outcome:?}");
    assert_eq!(starts, 1);
    assert_eq!(events.last(), Some(&Event::Ended(Ended::DoNotRestart)));
}

#[test]
fn a_ready_gateway_that_goes_away_or_stops_answering_ready_is_replaced() {
    let (_root, home) = closed_root();
    for (mode, expected) in [
        ("crash-after", Event::Ended(Ended::Crashed)),
        // Nobody asked it to end, so a clean exit is recovered from too.
        ("quit-after", Event::Ended(Ended::Stopped)),
        ("sick-after", Event::Unhealthy),
    ] {
        let mut ready = 0;
        let (outcome, events, starts) = run(&home, &[mode, "ready"], &quick(), |event, stop| {
            if matches!(event, Event::Ready { .. }) {
                ready += 1;
                if ready == 2 {
                    stop.ask(StopWhy::Owner);
                }
            }
        });
        assert!(matches!(outcome, Outcome::Stopped), "{mode}: {outcome:?}");
        assert_eq!(starts, 2, "{mode}");
        assert_eq!(events[2], expected, "{mode}: {events:?}");
        assert_eq!(events[3], Event::Restarting { after: Duration::from_millis(10), failures: 1 }, "{mode}");
        assert!(nothing_listens(&home), "{mode}");
    }
}

#[test]
fn a_gateway_that_stayed_ready_long_enough_starts_its_count_again() {
    let (_root, home) = closed_root();
    let mut policy = quick();
    // The stand-in stays ready for half a second before it crashes.
    policy.steady = Duration::from_millis(300);
    let mut ready = 0;
    let (outcome, events, starts) = run(&home, &["crash-after"], &policy, |event, stop| {
        if matches!(event, Event::Ready { .. }) {
            ready += 1;
            // More starts than the pauses alone would ever allow.
            if ready == 8 {
                stop.ask(StopWhy::Owner);
            }
        }
    });
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(starts, 8);
    assert!(events
        .iter()
        .all(|event| !matches!(event, Event::Restarting { failures, .. } if *failures != 1)));
}

#[test]
fn a_stop_during_a_pause_or_a_slow_start_returns_promptly() {
    let (_root, home) = closed_root();
    let mut policy = quick();
    policy.pauses = vec![Duration::from_secs(30)];
    let started = Instant::now();
    let (outcome, _, starts) = run(&home, &["crash"], &policy, |event, stop| {
        if matches!(event, Event::Restarting { .. }) {
            stop.ask(StopWhy::Owner);
        }
    });
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(starts, 1);
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn a_second_loop_on_the_same_folder_does_not_start_a_second_gateway() {
    let (_root, home) = closed_root();
    let first = launch::start(&plan(&home, "ready"), &quick().waits).unwrap_or_else(|err| panic!("{err:?}"));
    let (outcome, events, starts) = run(&home, &["ready"], &quick(), |_, _| {});
    assert!(matches!(outcome, Outcome::AlreadySupervised), "{outcome:?}");
    assert_eq!((starts, events), (1, vec![Event::Starting]));
    assert_eq!(first.health().map(|health| health.state).as_deref(), Some("ready"), "the first is untouched");
    first.stop(Duration::from_secs(5));
}

fn quiesce_bodies(home: &Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(home.join("requests.log"))
        .expect("requests")
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).expect("request"))
        .filter(|request| request["target"] == "/supervisor/quiesce")
        .map(|request| {
            assert!(request["headers"].as_array().expect("headers").contains(&json!("authorization")));
            serde_json::from_str(request["body"].as_str().expect("body")).expect("json")
        })
        .collect()
}

#[test]
fn an_asked_for_stop_drains_the_gateway_first_and_stops_it_whatever_it_answers() {
    let stop_now = |why| {
        move |event: &Event, stop: &Stop| {
            if matches!(event, Event::Ready { .. }) {
                stop.ask(why);
            }
        }
    };
    let waiting = json!({"reason": "stop", "waitMs": 500, "onTimeout": "report"});

    // Nothing running: one short wait settles it.
    let (_root, home) = closed_root();
    let (outcome, events, _) = run(&home, &["ready"], &quick(), stop_now(StopWhy::Owner));
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(events.last(), Some(&Event::Drained(Some(Quiesce::Quiesced { interrupted: 0 }))));
    assert_eq!(quiesce_bodies(&home), std::slice::from_ref(&waiting));
    assert!(nothing_listens(&home));

    // Work that does not finish within the drain is interrupted, to be recovered.
    let (_root, home) = closed_root();
    let (_, events, _) = run(&home, &["busy"], &quick(), stop_now(StopWhy::Owner));
    assert_eq!(events.last(), Some(&Event::Drained(Some(Quiesce::Quiesced { interrupted: 2 }))));
    let bodies = quiesce_bodies(&home);
    assert_eq!(bodies.last(), Some(&json!({"reason": "stop", "waitMs": 0, "onTimeout": "interrupt"})));
    assert_eq!(bodies[0], waiting);
    assert!(bodies[..bodies.len() - 1].iter().all(|body| body["onTimeout"] == "report"), "{bodies:?}");
    let waited: u64 = bodies.iter().filter_map(|body| body["waitMs"].as_u64()).sum();
    assert!(waited <= 1500, "the waits add up to no more than the drain: {bodies:?}");
    assert!(nothing_listens(&home));

    // No usable answer: it is not asked again, and it is stopped all the same.
    let (_root, home) = closed_root();
    let (outcome, events, _) = run(&home, &["quiesce-fails"], &quick(), stop_now(StopWhy::Owner));
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(events.last(), Some(&Event::Drained(None)));
    assert_eq!(quiesce_bodies(&home).len(), 1);
    assert!(nothing_listens(&home));

    // The node itself going down: one short drain, so the stop fits a service manager's limit.
    let (_root, home) = closed_root();
    let (_, events, _) = run(&home, &["busy"], &quick(), stop_now(StopWhy::Shutdown));
    assert_eq!(events.last(), Some(&Event::Drained(Some(Quiesce::Quiesced { interrupted: 2 }))));
    assert_eq!(
        quiesce_bodies(&home),
        [json!({"reason": "restart", "waitMs": 300, "onTimeout": "interrupt"})]
    );
}

#[test]
fn a_shutdown_cuts_an_owners_long_drain_short() {
    let (_root, home) = closed_root();
    let mut policy = quick();
    policy.drain = Duration::from_secs(60);
    let stop = Stop::new();
    let mut events = Vec::new();
    let started = Instant::now();
    let outcome = std::thread::scope(|scope| {
        keep_running(&mut || Ok(plan(&home, "busy")), &policy, &stop, &mut |event| {
            if matches!(event, Event::Ready { .. }) {
                stop.ask(StopWhy::Owner);
                // The node is told to stop while the owner's drain is under way.
                let stop = &stop;
                scope.spawn(move || {
                    std::thread::sleep(Duration::from_millis(700));
                    stop.ask(StopWhy::Shutdown);
                });
            }
            events.push(event);
        })
    });
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
    let bodies = quiesce_bodies(&home);
    assert_eq!(bodies.last(), Some(&json!({"reason": "restart", "waitMs": 300, "onTimeout": "interrupt"})));
    assert!(bodies.len() >= 2, "{bodies:?}");
    assert!(nothing_listens(&home));
}

#[test]
fn a_shutdown_cancels_startup_while_the_gateway_is_waiting_to_become_ready() {
    let (_root, home) = closed_root();
    let mut policy = quick();
    policy.waits.starting = Duration::from_secs(8);
    let stop = Stop::new();
    let started = Instant::now();
    let outcome = std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(500));
            stop.ask(StopWhy::Shutdown);
        });
        keep_running(&mut || Ok(plan(&home, "never-ready")), &policy, &stop, &mut |_| {})
    });
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    assert!(nothing_listens(&home));
}

#[test]
fn a_gateway_that_never_replies_to_quiesce_is_still_stopped() {
    let (_root, home) = closed_root();
    let started = Instant::now();
    let (outcome, events, _) = run(&home, &["quiesce-stalls"], &quick(), |event, stop| {
        if matches!(event, Event::Ready { .. }) {
            stop.ask(StopWhy::Shutdown);
        }
    });
    assert!(matches!(outcome, Outcome::Stopped), "{outcome:?}");
    assert_eq!(events.last(), Some(&Event::Drained(None)));
    assert_eq!(quiesce_bodies(&home).len(), 1);
    assert!(started.elapsed() < Duration::from_secs(8), "{:?}", started.elapsed());
    assert!(nothing_listens(&home));
}
