//! Keeping a gateway running: the restart rules of the local launch
//! contract (`handoff/matrix-node-2800-launch-contract.md` §5 and §6).

use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};

use super::launch::{self, Ended, Launch, StartError, Supervised, Waits};
use crate::error::Error;

/// Why the loop is asked to stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopWhy {
    /// The owner switched the runtime off. Running work gets the full drain.
    Owner,
    /// The node itself is stopping (a restart, an update, a shutdown). The
    /// drain is short, so the whole stop fits in the time a service
    /// manager allows before it kills.
    Shutdown,
}

/// The stop request, set from anywhere (a signal handler included) and
/// read by the loop. A shutdown is not undone by a later owner stop.
#[derive(Debug, Default)]
pub struct Stop(AtomicU8);

impl Stop {
    pub fn new() -> Stop {
        Stop::default()
    }

    pub fn ask(&self, why: StopWhy) {
        let level = match why {
            StopWhy::Owner => 1,
            StopWhy::Shutdown => 2,
        };
        self.0.fetch_max(level, Ordering::SeqCst);
    }

    pub fn asked(&self) -> Option<StopWhy> {
        match self.0.load(Ordering::SeqCst) {
            0 => None,
            1 => Some(StopWhy::Owner),
            _ => Some(StopWhy::Shutdown),
        }
    }
}

pub trait StopRequest {
    fn asked(&self) -> Option<StopWhy>;
}

impl StopRequest for Stop {
    fn asked(&self) -> Option<StopWhy> {
        self.asked()
    }
}

impl<F: Fn() -> Option<StopWhy>> StopRequest for F {
    fn asked(&self) -> Option<StopWhy> {
        self()
    }
}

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
    /// The same when the node itself is stopping. With the stop wait it
    /// must stay under the service manager's kill timeout (launchd: 20 s).
    pub shutdown_drain: Duration,
    /// The owner's drain is asked for in waits of this length, so a
    /// shutdown in the middle of it is noticed this soon.
    pub drain_slice: Duration,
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
            shutdown_drain: Duration::from_secs(10),
            drain_slice: Duration::from_secs(2),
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
    Draining,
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
fn pause(wait: Duration, stop: &dyn StopRequest) -> bool {
    let until = Instant::now() + wait;
    loop {
        if stop.asked().is_some() {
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
    StopAsked(StopWhy),
    Ended(Ended),
    Unhealthy,
}

fn watch(gateway: &mut Supervised, policy: &Policy, stop: &dyn StopRequest) -> Watched {
    let mut missed = 0;
    loop {
        // Its end is noticed within a slice; its health is asked less often.
        let next_check = Instant::now() + policy.health_every;
        while Instant::now() < next_check {
            if let Some(why) = stop.asked() {
                return Watched::StopAsked(why);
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

/// Asks the gateway to finish its work before a stop that was asked for.
///
/// The owner's drain is asked for in short waits, so the node stopping
/// meanwhile is noticed between them and cuts the rest down to the short
/// shutdown drain. Whatever is still running at the end is marked
/// interrupted, to be recovered.
fn drain(
    gateway: &Supervised,
    policy: &Policy,
    stop: &dyn StopRequest,
    why: StopWhy,
) -> Option<launch::Quiesce> {
    use launch::{OnTimeout, Quiesce, QuiesceReason};
    if why == StopWhy::Owner {
        let until = Instant::now() + policy.drain;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return gateway.quiesce(QuiesceReason::Stop, Duration::ZERO, OnTimeout::Interrupt);
            }
            if stop.asked() == Some(StopWhy::Shutdown) {
                break;
            }
            match gateway.quiesce(QuiesceReason::Stop, left.min(policy.drain_slice), OnTimeout::Report) {
                Some(Quiesce::Busy { .. }) => {}
                // Done, or no usable answer: asking again would not help.
                settled => return settled,
            }
        }
    }
    gateway.quiesce(QuiesceReason::Restart, policy.shutdown_drain, OnTimeout::Interrupt)
}

/// Starts the gateway and keeps it running until `stop` is set or the
/// rules say to leave it down.
///
/// `plan` is asked before every start, so each start uses what holds
/// then (a withdrawn approval, a moved folder). `report` hears every step.
pub fn keep_running(
    plan: &mut dyn FnMut() -> crate::error::Result<Launch>,
    policy: &Policy,
    stop: &dyn StopRequest,
    report: &mut dyn FnMut(Event),
) -> Outcome {
    let mut failures: u32 = 0;
    loop {
        if stop.asked().is_some() {
            return Outcome::Stopped;
        }
        let launch = match plan() {
            Ok(launch) => launch,
            Err(err) => return Outcome::CannotStart(err),
        };
        report(Event::Starting);
        match launch::start_until(&launch, &policy.waits, &|| stop.asked().is_some()) {
            Ok(mut gateway) => {
                report(Event::Ready { pid: gateway.pid() });
                let ready_since = Instant::now();
                let watched = watch(&mut gateway, policy, stop);
                let steady = ready_since.elapsed() >= policy.steady;
                match watched {
                    Watched::StopAsked(why) => {
                        // A stop is always a drain first. A gateway that
                        // does not answer is stopped all the same.
                        report(Event::Draining);
                        let drained = drain(&gateway, policy, stop, why);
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
            Err(StartError::Cancelled) => return Outcome::Stopped,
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
        // Short enough, with the stop wait, for launchd's 20 s.
        assert!(policy.shutdown_drain + policy.drain_slice + policy.waits.stop < Duration::from_secs(20));
        let pauses: Vec<u64> = policy.pauses.iter().map(Duration::as_secs).collect();
        assert_eq!(pauses, [1, 2, 4, 8, 16]);
    }

    #[test]
    fn a_shutdown_is_not_undone_by_a_later_owner_stop() {
        let stop = Stop::new();
        assert_eq!(stop.asked(), None);
        stop.ask(StopWhy::Owner);
        assert_eq!(stop.asked(), Some(StopWhy::Owner));
        stop.ask(StopWhy::Shutdown);
        stop.ask(StopWhy::Owner);
        assert_eq!(stop.asked(), Some(StopWhy::Shutdown));
    }

    #[test]
    fn a_pause_ends_early_when_asked_to_stop() {
        let stop = Stop::new();
        assert!(!pause(Duration::from_millis(60), &stop));
        stop.ask(StopWhy::Owner);
        let started = Instant::now();
        assert!(pause(Duration::from_secs(30), &stop));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn a_plan_that_cannot_be_made_starts_nothing() {
        let stop = Stop::new();
        let mut events = Vec::new();
        let outcome =
            keep_running(&mut || Err(Error::local("no approval")), &Policy::default(), &stop, &mut |event| {
                events.push(event)
            });
        assert!(matches!(outcome, Outcome::CannotStart(_)), "{outcome:?}");
        assert!(events.is_empty(), "{events:?}");
    }
}
