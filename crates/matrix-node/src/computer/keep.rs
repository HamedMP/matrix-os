//! Keeping a gateway running: the restart rules of the local launch
//! contract (`handoff/matrix-node-2800-launch-contract.md` §5 and §6).
//!
//! No command calls this yet.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use super::launch::{self, Ended, Launch, StartError, Supervised, Waits};
use crate::error::Error;

/// The timing of the rules. The defaults are the contract's.
#[derive(Debug, Clone)]
pub struct Policy {
    pub waits: Waits,
    /// How often a ready gateway is asked for its health.
    pub health_every: Duration,
    /// This many checks in a row without `ready` and it is restarted.
    pub missed_checks: u32,
    /// The pause before each restart after a failure. When a failure
    /// follows the last pause, the gateway is not started again.
    pub pauses: Vec<Duration>,
    /// A gateway that stayed ready this long has its failures forgotten.
    pub steady: Duration,
    /// Before a stop that was asked for, running work gets this long to
    /// finish; what is left is marked interrupted, to be recovered.
    pub drain: Duration,
}

impl Default for Policy {
    fn default() -> Policy {
        Policy {
            waits: Waits::default(),
            health_every: Duration::from_secs(5),
            missed_checks: 3,
            pauses: (1..=5).filter_map(launch::restart_pause).collect(),
            steady: Duration::from_secs(600),
            drain: Duration::from_secs(60),
        }
    }
}

/// What happened, for the log and for the owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    Starting,
    Ready {
        pid: u32,
    },
    /// The gateway ended by itself.
    Ended(Ended),
    /// It did not get ready; the step it was stuck in.
    NotReady(&'static str),
    /// It was ready and then stopped answering `ready`; it was stopped.
    Unhealthy,
    Restarting {
        after: Duration,
        failures: u32,
    },
    /// Before an asked-for stop: what the gateway said when asked to
    /// finish its work. `None` when it gave no usable answer.
    Drained(Option<launch::Quiesce>),
}

/// Why the loop returned. In every case no gateway of this loop is left running.
#[derive(Debug)]
pub enum Outcome {
    /// Asked to stop.
    Stopped,
    /// The gateway said (exit 3) that starting it again as it is cannot help.
    DoNotRestart,
    /// It failed again after the last pause.
    GaveUp { failures: u32 },
    /// Another supervisor holds this computer's data folder.
    AlreadySupervised,
    /// It could not be started at all (the program, the folder, the plan).
    CannotStart(Error),
}

/// How long the loop sleeps between looks at the stop flag and the gateway.
const SLICE: Duration = Duration::from_millis(50);

/// Sleeps up to `wait`; true when asked to stop meanwhile.
fn pause(wait: Duration, stop: &AtomicBool) -> bool {
    let until = Instant::now() + wait;
    loop {
        if stop.load(Ordering::SeqCst) {
            return true;
        }
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return false;
        }
        std::thread::sleep(left.min(SLICE));
    }
}

/// How a ready gateway stopped being one.
enum Watched {
    StopAsked,
    Ended(Ended),
    Unhealthy,
}

fn watch(gateway: &mut Supervised, policy: &Policy, stop: &AtomicBool) -> Watched {
    let mut missed = 0;
    loop {
        // Its end is noticed within a slice; its health is asked less often.
        let next_check = Instant::now() + policy.health_every;
        while Instant::now() < next_check {
            if stop.load(Ordering::SeqCst) {
                return Watched::StopAsked;
            }
            if let Some(ended) = gateway.try_exit() {
                return Watched::Ended(ended);
            }
            std::thread::sleep(next_check.saturating_duration_since(Instant::now()).min(SLICE));
        }
        if gateway.health().is_some_and(|health| health.state == "ready") {
            missed = 0;
        } else {
            missed += 1;
            if missed >= policy.missed_checks {
                return Watched::Unhealthy;
            }
        }
    }
}

/// Starts the gateway and keeps it running until `stop` is set or the
/// rules say to leave it down.
///
/// `plan` is asked before every start, so each start uses what holds
/// then (a withdrawn approval, a moved folder). `report` hears every step.
pub fn keep_running(
    plan: &mut dyn FnMut() -> crate::error::Result<Launch>,
    policy: &Policy,
    stop: &AtomicBool,
    report: &mut dyn FnMut(Event),
) -> Outcome {
    let mut failures: u32 = 0;
    loop {
        if stop.load(Ordering::SeqCst) {
            return Outcome::Stopped;
        }
        let launch = match plan() {
            Ok(launch) => launch,
            Err(err) => return Outcome::CannotStart(err),
        };
        report(Event::Starting);
        match launch::start(&launch, &policy.waits) {
            Ok(mut gateway) => {
                report(Event::Ready { pid: gateway.pid() });
                let ready_since = Instant::now();
                let watched = watch(&mut gateway, policy, stop);
                let steady = ready_since.elapsed() >= policy.steady;
                match watched {
                    Watched::StopAsked => {
                        // A stop is always a drain first. A gateway that
                        // does not answer is stopped all the same.
                        let drained = gateway.quiesce(
                            launch::QuiesceReason::Stop,
                            policy.drain,
                            launch::OnTimeout::Interrupt,
                        );
                        report(Event::Drained(drained));
                        gateway.stop(policy.waits.stop);
                        return Outcome::Stopped;
                    }
                    Watched::Ended(Ended::DoNotRestart) => {
                        report(Event::Ended(Ended::DoNotRestart));
                        return Outcome::DoNotRestart;
                    }
                    // Nobody asked it to end, so even a clean exit is one to recover from.
                    Watched::Ended(ended) => report(Event::Ended(ended)),
                    Watched::Unhealthy => {
                        gateway.stop(policy.waits.stop);
                        report(Event::Unhealthy);
                    }
                }
                if steady {
                    failures = 0;
                }
            }
            Err(StartError::AlreadySupervised) => return Outcome::AlreadySupervised,
            Err(StartError::Local(err)) => return Outcome::CannotStart(err),
            Err(StartError::Ended(Ended::DoNotRestart)) => {
                report(Event::Ended(Ended::DoNotRestart));
                return Outcome::DoNotRestart;
            }
            Err(StartError::Ended(ended)) => report(Event::Ended(ended)),
            Err(StartError::NotReady(step)) => report(Event::NotReady(step)),
        }
        failures += 1;
        let Some(after) = policy.pauses.get(failures as usize - 1).copied() else {
            return Outcome::GaveUp { failures };
        };
        report(Event::Restarting { after, failures });
        if pause(after, stop) {
            return Outcome::Stopped;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_timing_is_the_contracts() {
        let policy = Policy::default();
        assert_eq!(policy.health_every, Duration::from_secs(5));
        assert_eq!(policy.missed_checks, 3);
        assert_eq!(policy.steady, Duration::from_secs(600));
        assert_eq!(policy.drain, Duration::from_secs(60));
        let pauses: Vec<u64> = policy.pauses.iter().map(Duration::as_secs).collect();
        assert_eq!(pauses, [1, 2, 4, 8, 16]);
    }

    #[test]
    fn a_pause_ends_early_when_asked_to_stop() {
        let stop = AtomicBool::new(false);
        assert!(!pause(Duration::from_millis(60), &stop));
        stop.store(true, Ordering::SeqCst);
        let started = Instant::now();
        assert!(pause(Duration::from_secs(30), &stop));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_plan_that_cannot_be_made_starts_nothing() {
        let stop = AtomicBool::new(false);
        let mut events = Vec::new();
        let outcome =
            keep_running(&mut || Err(Error::local("no approval")), &Policy::default(), &stop, &mut |event| {
                events.push(event)
            });
        assert!(matches!(outcome, Outcome::CannotStart(_)), "{outcome:?}");
        assert!(events.is_empty(), "{events:?}");
    }
}
