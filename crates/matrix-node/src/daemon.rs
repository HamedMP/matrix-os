//! `matrix-node run`: the long-running loop. It samples capacity, sends
//! signed heartbeats outbound (so it works behind NAT with no open port),
//! paces itself, and stops cleanly on a signal or when the owner removes
//! the machine.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::capacity::pressure::PressureLevel;
use crate::capacity::{CapacityReport, Monitor};
use crate::error::{Error, Result};
use crate::fsutil;
use crate::heartbeat::{self, Outcome, Schedule, ACTIVE_INTERVAL};
use crate::http::PlatformClient;
use crate::identity::Identity;
use crate::log::{rfc3339_utc, Logger};
use crate::node::NodeRecord;
use crate::paths::NodePaths;
use crate::reach::Reach;

const REACH_REFRESH_MS: u64 = 5 * 60 * 1000;
/// A host report the platform refused is tried again after this long: a
/// platform that has since learned the field should not need a restart.
const HOST_REFUSED_RETRY_MS: u64 = 60 * 60 * 1000;
const CHORES_INTERVAL_MS: u64 = 60 * 1000;
/// Rewrite the state file at least this often while healthy. Otherwise it
/// is only written when something changes, to spare SD cards.
const STATE_REFRESH_MS: u64 = 5 * 60 * 1000;
const MAX_STATE_FILE_BYTES: u64 = 16 * 1024;
const SLEEP_SLICE: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Running,
    Stopped,
    /// The owner removed this machine; the loop will not start again.
    Revoked,
}

/// What `status` and `health` read to describe the running node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunState {
    pub phase: Phase,
    pub pid: u32,
    pub version: String,
    pub started_at: String,
    pub last_ok_at: Option<String>,
    pub last_ok_unix_ms: Option<u64>,
    pub consecutive_failures: u32,
    /// Short code of the last failure (`network`, `http_503`, ...).
    pub last_error: Option<String>,
    pub pressure_level: Option<PressureLevel>,
    pub reachable: bool,
}

impl RunState {
    pub fn read(paths: &NodePaths) -> Result<Option<RunState>> {
        let Some(bytes) = fsutil::read_private_file(&paths.state_file(), MAX_STATE_FILE_BYTES)? else {
            return Ok(None);
        };
        // A state file from another version, or cut short by a crash, is
        // treated as absent: it only describes, it decides nothing.
        Ok(serde_json::from_slice(&bytes).ok())
    }

    fn write(&self, paths: &NodePaths) -> Result<()> {
        let bytes =
            serde_json::to_vec(self).map_err(|err| Error::local(format!("Could not encode state: {err}")))?;
        fsutil::write_private_atomic(&paths.state_file(), &bytes)
    }
}

/// Held for the life of the loop so only one runs per user.
pub struct RunLock {
    file: std::fs::File,
}

impl Drop for RunLock {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;

        // A child between fork and exec can briefly share this file
        // description. Explicitly unlock it before closing our copy.
        // SAFETY: this RunLock owns the open descriptor and its lease.
        unsafe { libc::flock(self.file.as_raw_fd(), libc::LOCK_UN) };
    }
}

/// Takes the single-instance lock, or returns `None` if a node is already
/// running. The kernel releases the lock when the holder exits or crashes,
/// so there is never a stale lock to clean up.
pub fn try_lock(paths: &NodePaths) -> Result<Option<RunLock>> {
    fsutil::ensure_private_dir(&paths.config_dir)?;
    fsutil::ensure_private_dir(&paths.state_dir)?;
    Ok(fsutil::flock_to_own(&paths.lock_file())?.map(|file| RunLock { file }))
}

/// True when another process holds the run lock. Reading never creates the
/// state directory.
pub fn is_running(paths: &NodePaths) -> Result<bool> {
    fsutil::is_flocked(&paths.lock_file())
}

/// Time and waiting, injected so tests run the loop without real delays.
pub trait Pacer {
    /// Milliseconds on a clock that never goes backwards.
    fn now_ms(&self) -> u64;
    fn wall(&self) -> SystemTime;
    /// Waits, and returns `false` when the node was asked to stop.
    fn sleep(&mut self, duration: Duration) -> bool;
    /// Uniform in `[0, 1)`.
    fn jitter(&mut self) -> f64;
    /// True when the node must stop now, without waiting for a sleep:
    /// checked before anything is sent.
    fn should_stop(&self) -> bool {
        false
    }
}

static SHUTDOWN: AtomicBool = AtomicBool::new(false);

extern "C" fn on_signal(_signal: libc::c_int) {
    // Only an atomic store: async-signal-safe.
    SHUTDOWN.store(true, Ordering::SeqCst);
}

pub struct SystemPacer {
    started: Instant,
    /// The supervisor's pid when this node runs under the built-in one.
    supervisor: Option<libc::pid_t>,
}

/// Set by the built-in supervisor on the node it starts.
pub const SUPERVISED_ENV: &str = "MATRIX_NODE_SUPERVISED";

impl SystemPacer {
    /// Installs SIGTERM and SIGINT handlers that ask the loop to stop.
    pub fn install() -> SystemPacer {
        install_signal_handlers();
        // The supervisor passes its own pid. Comparing against that, not
        // against whatever the parent is right now, also catches a
        // supervisor that died before this line ran.
        let supervisor = std::env::var(SUPERVISED_ENV).ok().and_then(|pid| pid.parse::<libc::pid_t>().ok());
        SystemPacer { started: Instant::now(), supervisor }
    }

    /// True when the supervisor that started this node is gone (it crashed
    /// or was killed): the node was then re-parented, and must stop rather
    /// than run on with nothing able to stop or restart it.
    fn orphaned(&self) -> bool {
        // SAFETY: getppid has no preconditions and cannot fail.
        self.supervisor.is_some_and(|parent| unsafe { libc::getppid() } != parent)
    }
}

/// Makes SIGTERM and SIGINT set a flag instead of killing the process.
pub fn install_signal_handlers() {
    for signal in [libc::SIGTERM, libc::SIGINT] {
        // SAFETY: `on_signal` is an `extern "C"` function that only does
        // an atomic store, which is safe to run in a signal handler.
        unsafe {
            libc::signal(signal, on_signal as extern "C" fn(libc::c_int) as libc::sighandler_t);
        }
    }
}

/// True once a handled signal asked this process to stop.
pub fn shutdown_requested() -> bool {
    SHUTDOWN.load(Ordering::SeqCst)
}

impl Pacer for SystemPacer {
    fn now_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn wall(&self) -> SystemTime {
        SystemTime::now()
    }

    fn sleep(&mut self, duration: Duration) -> bool {
        let deadline = Instant::now() + duration;
        loop {
            if SHUTDOWN.load(Ordering::SeqCst) || self.orphaned() {
                return false;
            }
            let now = Instant::now();
            if now >= deadline {
                return true;
            }
            std::thread::sleep((deadline - now).min(SLEEP_SLICE));
        }
    }

    fn jitter(&mut self) -> f64 {
        heartbeat::random_jitter()
    }

    fn should_stop(&self) -> bool {
        SHUTDOWN.load(Ordering::SeqCst) || self.orphaned()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exit {
    /// Asked to stop (signal). Safe to start again.
    Stopped,
    /// The platform says this machine was removed. Do not restart.
    Revoked,
}

pub struct Daemon<'a, 'sink> {
    pub paths: &'a NodePaths,
    pub node: NodeRecord,
    pub identity: Identity,
    pub client: PlatformClient,
    pub monitor: Monitor,
    /// Reads how this machine can be reached; called at most every 5 minutes.
    pub reach: Box<dyn FnMut() -> Reach + 'a>,
    /// Housekeeping beside reporting (keeping herdr-core up), called with
    /// the monotonic clock at start and then about once a minute.
    /// Returns true when how this machine can be reached may have changed.
    pub chores: Option<Box<dyn FnMut(u64) -> bool + 'a>>,
    /// What kind of machine this is, read once at start.
    pub machine: crate::machine::Machine,
    /// The herdr-core version the chores last saw running, if any.
    pub engine: std::sync::Arc<std::sync::Mutex<Option<String>>>,
    pub logger: &'a Logger<'sink>,
}

impl Daemon<'_, '_> {
    pub fn run(&mut self, pacer: &mut dyn Pacer) -> Result<Exit> {
        let started_ms = pacer.now_ms();
        let mut state = RunState {
            phase: Phase::Running,
            pid: std::process::id(),
            version: crate::VERSION.to_string(),
            started_at: rfc3339_utc(pacer.wall()),
            last_ok_at: None,
            last_ok_unix_ms: None,
            consecutive_failures: 0,
            last_error: None,
            pressure_level: None,
            reachable: false,
        };
        let mut written: Option<(RunState, u64)> = None;
        let mut schedule = Schedule::new();
        let mut next_send = started_ms;
        let mut next_sample = started_ms;
        let mut last_send: Option<u64> = None;
        let mut sent_level: Option<PressureLevel> = None;
        let mut sent_active: Option<bool> = None;
        let mut latest: Option<CapacityReport> = None;
        // Added to the local clock when signing, once the platform has told
        // us ours is off (a Pi without a clock battery boots in the past).
        let mut clock_offset_ms: i64 = 0;
        let mut reach = (self.reach)();
        let mut reach_at = started_ms;
        let mut next_chores = started_ms;
        // The host report the platform refused, and when: that exact
        // report is left out for a while, not for good.
        let mut host_refused: Option<(crate::host::HostReport, u64)> = None;
        self.logger.info(
            "node_started",
            &[("nodeId", json!(self.node.node_id)), ("version", json!(crate::VERSION))],
        );

        loop {
            // Before sampling or sending anything: a node whose supervisor
            // died while it was starting must not report even once.
            if pacer.should_stop() {
                state.phase = Phase::Stopped;
                state.write(self.paths)?;
                self.logger.info("node_stopped", &[]);
                return Ok(Exit::Stopped);
            }
            let now = pacer.now_ms();
            if now >= next_chores {
                if let Some(chores) = &mut self.chores {
                    if chores(now) {
                        // Do not report a transport that just came or went
                        // from a reading up to five minutes old.
                        reach = (self.reach)();
                        reach_at = now;
                    }
                }
                next_chores = now + CHORES_INTERVAL_MS;
            }
            if latest.is_none() || now >= next_sample || now >= next_send {
                match self.monitor.tick(now, pacer.wall()) {
                    Ok(report) => {
                        state.pressure_level = Some(report.pressure_state.level);
                        latest = Some(report);
                    }
                    Err(err) => {
                        // Never report an old reading as current: with no
                        // fresh sample there is no heartbeat, and the
                        // platform sees the node go quiet.
                        latest = None;
                        state.last_error = Some("sample".to_string());
                        self.logger.warn("capacity_sample_failed", &[("error", json!(err.to_string()))])
                    }
                }
                next_sample = now + millis(ACTIVE_INTERVAL);
            }

            if let Some(report) = &latest {
                let level = report.pressure_state.level;
                // A pressure change is reported early, but never faster than
                // the platform's rate limit and never during back-off.
                // So is an agent starting on an idle machine, which would
                // otherwise wait out the rest of the idle minute.
                let changed = sent_level.is_some_and(|sent| sent != level)
                    || (report.is_active() && sent_active == Some(false));
                let early = changed
                    && schedule.failures() == 0
                    && last_send.is_none_or(|at| now.saturating_sub(at) >= millis(heartbeat::MIN_GAP));
                if now >= next_send || early {
                    if now.saturating_sub(reach_at) >= REACH_REFRESH_MS {
                        reach = (self.reach)();
                        reach_at = now;
                    }
                    state.reachable = reach.is_reachable();
                    let uptime_sec = now.saturating_sub(started_ms) / 1000;
                    // Read at every send: a grant that arrived or was dropped
                    // since the last one is reported at once.
                    // Left out for the rest of this run once the platform has
                    // refused a report that carried it: capacity reports
                    // must keep arriving whatever happens to this field.
                    let host = crate::host::report(self.paths).filter(|held| {
                        !host_refused.as_ref().is_some_and(|(refused, at)| {
                            refused == held && now.saturating_sub(*at) < HOST_REFUSED_RETRY_MS
                        })
                    });
                    let engine = self.engine.lock().map(|seen| seen.clone()).unwrap_or_default();
                    let extras = heartbeat::Extras {
                        host: host.as_ref(),
                        os_label: self.machine.os_label.as_deref(),
                        machine_type: self.machine.machine_type,
                        engine_version: engine.as_deref(),
                    };
                    let body = heartbeat::encode_body_with(uptime_sec, report, &reach, &extras)?;
                    let wall_ms = unix_ms(pacer.wall());
                    let timestamp_ms = wall_ms.saturating_add_signed(clock_offset_ms);
                    // Pacing counts from the moment the request leaves, not
                    // from the top of this loop turn: refreshing reach or
                    // sampling can take seconds, and the platform's rate
                    // limit is measured between requests.
                    // Sampling and the reach refresh above can take seconds;
                    // ask once more whether to stop before anything leaves.
                    if pacer.should_stop() {
                        continue;
                    }
                    let sent_at = pacer.now_ms();
                    let outcome =
                        heartbeat::send(&self.client, &self.identity, &self.node, &body, timestamp_ms)?;
                    last_send = Some(sent_at);
                    match &outcome {
                        Outcome::Ok { display_name, host_withdrawn } => {
                            // The owner or the platform took the grant
                            // back: this machine stops claiming it. Only
                            // the grant this very report carried.
                            if let Some(sent) = host.as_ref().filter(|_| *host_withdrawn) {
                                if crate::host::drop_grant_if_still(self.paths, sent)? {
                                    self.logger.info("host_grant_withdrawn", &[]);
                                }
                            }
                            sent_level = Some(level);
                            sent_active = Some(report.is_active());
                            state.last_ok_at = Some(rfc3339_utc(pacer.wall()));
                            state.last_ok_unix_ms = Some(wall_ms);
                            state.last_error = None;
                            self.adopt_display_name(display_name.as_deref());
                        }
                        Outcome::ClockSkew { server_time_ms } => {
                            clock_offset_ms = i64::try_from(*server_time_ms)
                                .unwrap_or(i64::MAX)
                                .saturating_sub(i64::try_from(wall_ms).unwrap_or(i64::MAX));
                            state.last_error = Some("clock_skew".to_string());
                            self.logger.warn("clock_skew", &[("offsetMs", json!(clock_offset_ms))]);
                        }
                        Outcome::Revoked => {
                            state.phase = Phase::Revoked;
                            state.last_error = Some("revoked".to_string());
                            state.write(self.paths)?;
                            self.logger.error("node_revoked", &[("nodeId", json!(self.node.node_id))]);
                            return Ok(Exit::Revoked);
                        }
                        Outcome::RateLimited => state.last_error = Some("rate_limited".to_string()),
                        Outcome::Failed(code) => {
                            if let Some(sent) = host.clone().filter(|_| code == "http_400") {
                                host_refused = Some((sent, now));
                                self.logger.warn("host_report_refused", &[]);
                            }
                            state.last_error = Some(code.clone())
                        }
                    }
                    let delay = schedule.next_delay(&outcome, report.is_active(), pacer.jitter());
                    state.consecutive_failures = schedule.failures();
                    next_send = sent_at + millis(delay);
                    self.logger.debug(
                        "heartbeat",
                        &[
                            ("ok", json!(matches!(outcome, Outcome::Ok { .. }))),
                            ("error", json!(state.last_error)),
                            ("nextInMs", json!(millis(delay))),
                            ("pressure", json!(level)),
                        ],
                    );
                }
            }

            let stale = written.as_ref().is_none_or(|(last, at)| {
                *last != state_key(&state, last) || now.saturating_sub(*at) >= STATE_REFRESH_MS
            });
            if stale {
                state.write(self.paths)?;
                written = Some((state.clone(), now));
            }

            // Without a sample there is nothing to send, so only the next
            // sampling time matters (and the loop cannot spin on an overdue send).
            let wake = if latest.is_some() { next_sample.min(next_send) } else { next_sample };
            let wait = wake.saturating_sub(pacer.now_ms()).max(1);
            if !pacer.sleep(Duration::from_millis(wait)) {
                state.phase = Phase::Stopped;
                state.write(self.paths)?;
                self.logger.info("node_stopped", &[]);
                return Ok(Exit::Stopped);
            }
        }
    }

    /// The owner can rename the machine in Matrix; keep the local record in
    /// step so `status` shows the same name. Failing to save is not fatal.
    fn adopt_display_name(&mut self, display_name: Option<&str>) {
        let Some(name) = display_name.filter(|name| *name != self.node.display_name) else {
            return;
        };
        // Only rename the pairing this loop was started for: a disconnect or
        // a new pairing made meanwhile must not be written over.
        if !matches!(NodeRecord::load(self.paths), Ok(Some(saved)) if saved == self.node) {
            return;
        }
        let renamed = NodeRecord { display_name: name.to_string(), ..self.node.clone() };
        match renamed.save(self.paths) {
            Ok(()) => self.node = renamed,
            Err(err) => self.logger.warn("rename_not_saved", &[("error", json!(err.to_string()))]),
        }
    }
}

/// `state` with the fields that tick on every successful heartbeat copied
/// from `last`, so a healthy node rewrites its state file only on the
/// refresh interval, not every 15 seconds.
fn state_key(state: &RunState, last: &RunState) -> RunState {
    RunState { last_ok_at: last.last_ok_at.clone(), last_ok_unix_ms: last.last_ok_unix_ms, ..state.clone() }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

pub fn unix_ms(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
}

pub const REVOKED_MESSAGE: &str = "This machine was removed from your Matrix, so matrix-node stopped. \
     Run `matrix-node disconnect --yes --local`, then `matrix-node pair` to add it again.";

/// `matrix-node run`: checks that this machine is paired and not already
/// running, then runs the loop until a signal or a revocation.
/// Holds this machine awake while it is plugged in, if the owner asked for
/// that. The setting is read again at every sample, so switching it with
/// `matrix-node power` reaches a node that is already running.
fn keep_awake(paths: &NodePaths) -> Box<dyn FnMut(bool) -> bool> {
    use crate::power::{KeepAwake, Method, SystemInhibitor};
    let paths = paths.clone();
    let enabled =
        move || crate::config::Config::load(&paths, &|_| None).is_ok_and(|config| config.keep_awake_on_ac);
    let method = Method::detect(std::env::consts::OS, crate::hostinfo::running_in_wsl());
    let mut awake = KeepAwake::new(Box::new(enabled), Box::new(SystemInhibitor::new(method)));
    Box::new(move |on_ac| awake.update(on_ac))
}

pub fn run_command(ctx: &crate::cli::Context<'_, '_>) -> Result<()> {
    let env = ctx.env;
    // The lock comes first, before the pairing and the key are read. A
    // disconnect takes the same lock before it deletes them, so it can
    // never remove credentials that a starting node has already loaded.
    let Some(_lock) = try_lock(&ctx.paths)? else {
        return Err(Error::local(
            "matrix-node is already running for this user. Check it with `matrix-node status`.",
        ));
    };
    // An unpaired machine has nothing to run. Under a service manager this
    // must end like a revocation (no restart), or a disconnected machine
    // would be restarted every few seconds for ever.
    let Some(node) = NodeRecord::load(&ctx.paths)? else {
        if env(crate::service::SERVICE_ENV).as_deref() == Some("launchd") {
            return Ok(());
        }
        return Err(Error::Revoked(
            "This machine is not paired yet. Run `matrix-node pair` first.".to_string(),
        ));
    };
    // An administrator has switched remote access off for this machine.
    // Like an unpaired machine, the node must stop and stay stopped: a
    // service manager restarting it every few seconds would change nothing.
    if let Err(blocked) = crate::policy::load(env).check(crate::policy::Action::RemoteAccess) {
        ctx.logger.error("device_policy_blocks_run", &[("reason", serde_json::json!(blocked.to_string()))]);
        // Nothing of this node's may stay reachable either.
        crate::tailscale::stop_left_over_daemon(&ctx.paths);
        if env(crate::service::SERVICE_ENV).as_deref() == Some("launchd") {
            return Ok(());
        }
        return Err(Error::Revoked(blocked.to_string()));
    }
    let identity = Identity::load(&ctx.paths)?.ok_or_else(|| {
        Error::local(
            "This machine's key is missing. Run `matrix-node disconnect --yes --local`, then `matrix-node pair`.",
        )
    })?;
    // Matrix on this machine asks the running node what it is bound to.
    // The node's own work does not depend on being asked, so a socket that
    // cannot be opened is reported and the node carries on.
    let mut pacer = SystemPacer::install();
    let computer_live = crate::computer::profile::Live::default();
    let computer_socket = match crate::computer::server::start_for_node(&ctx.paths, computer_live.clone()) {
        Ok(server) => Some(server),
        Err(err) => {
            ctx.logger.warn("computer_socket_unavailable", &[("reason", serde_json::json!(err.to_string()))]);
            None
        }
    };
    let _computer = if computer_socket.is_some() {
        match crate::computer::profile::Worker::start(ctx.paths.clone(), computer_live) {
            Ok(worker) => worker,
            Err(err) => {
                ctx.logger.warn("computer_runtime_unavailable", &[("reason", json!(err.to_string()))]);
                None
            }
        }
    } else {
        None
    };
    let arch = crate::hostinfo::arch_name(std::env::consts::ARCH);
    let mut herdr_core = crate::herdr::Upkeep::new(&ctx.paths, env);
    let mut tailscale = crate::tailscale::Upkeep::new(&ctx.paths, env);
    let mut host = crate::host::Upkeep::new(&ctx.paths);
    let reach_paths = ctx.paths.clone();
    let mut tailscale_up: Option<bool> = None;
    let logger = ctx.logger;
    let engine = std::sync::Arc::new(std::sync::Mutex::new(None));
    let engine_seen = std::sync::Arc::clone(&engine);
    let mut daemon = Daemon {
        paths: &ctx.paths,
        client: PlatformClient::new(&node.platform_url),
        node,
        identity,
        monitor: Monitor::new(crate::capacity::system_sampler(&ctx.paths.config_dir), arch)
            .with_keep_awake(keep_awake(&ctx.paths)),
        reach: Box::new(move || crate::reach::collect(&reach_paths, env)),
        chores: Some(Box::new(move |now_ms| {
            if let Some(state) = herdr_core.tick(now_ms) {
                logger.info("herdr_core", &[("state", serde_json::json!(state))]);
                // A newer core left running after a roll-back is still
                // the engine this machine runs.
                let running = match &state {
                    crate::herdr::CoreState::Running { version }
                    | crate::herdr::CoreState::OtherVersion { version } => Some(version.clone()),
                    _ => None,
                };
                if let Ok(mut seen) = engine_seen.lock() {
                    *seen = running;
                }
            }
            if let Some(outcome) = host.tick() {
                logger.info("host_grant", &[("outcome", serde_json::json!(format!("{outcome:?}")))]);
            }
            let up = tailscale.tick();
            let changed = tailscale_up != Some(up);
            tailscale_up = Some(up);
            changed
        })),
        machine: crate::machine::Machine::collect(),
        engine,
        logger: ctx.logger,
    };
    match daemon.run(&mut pacer)? {
        Exit::Stopped => Ok(()),
        // launchd restarts an agent on any failure exit and has no way to
        // exempt one status, so under launchd a revocation ends with success.
        // The state file still records it for `status` and `health`.
        Exit::Revoked if env(crate::service::SERVICE_ENV).as_deref() == Some("launchd") => Ok(()),
        Exit::Revoked => Err(Error::Revoked(REVOKED_MESSAGE.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(root: &std::path::Path) -> NodePaths {
        NodePaths {
            config_dir: root.join("config"),
            state_dir: root.join("state"),
            bin_dir: root.join("bin"),
        }
    }

    #[test]
    fn the_lock_admits_one_holder_and_frees_on_drop() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert!(!is_running(&paths).unwrap());
        assert!(!paths.state_dir.exists(), "asking must not create the state directory");
        let lock = try_lock(&paths).unwrap().expect("first holder");
        assert!(try_lock(&paths).unwrap().is_none());
        assert!(is_running(&paths).unwrap());
        // Like a child before exec, another descriptor still points at
        // the same open file description when the node releases its lock.
        let inherited = lock.file.try_clone().unwrap();
        drop(lock);
        assert!(!is_running(&paths).unwrap());
        assert!(try_lock(&paths).unwrap().is_some());
        drop(inherited);
    }

    #[test]
    fn state_round_trips_and_garbage_reads_as_absent() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert_eq!(RunState::read(&paths).unwrap(), None);
        fsutil::ensure_private_dir(&paths.state_dir).unwrap();
        let state = RunState {
            phase: Phase::Running,
            pid: 7,
            version: "0.1.0".into(),
            started_at: "2026-12-08T18:00:05.123Z".into(),
            last_ok_at: None,
            last_ok_unix_ms: Some(5),
            consecutive_failures: 2,
            last_error: Some("network".into()),
            pressure_level: Some(PressureLevel::Pressured),
            reachable: true,
        };
        state.write(&paths).unwrap();
        assert_eq!(RunState::read(&paths).unwrap(), Some(state));
        std::fs::write(paths.state_file(), "{half").unwrap();
        assert_eq!(RunState::read(&paths).unwrap(), None);
    }

    #[test]
    fn only_meaningful_changes_count_for_the_state_file() {
        let base = RunState {
            phase: Phase::Running,
            pid: 7,
            version: "0.1.0".into(),
            started_at: "t".into(),
            last_ok_at: Some("a".into()),
            last_ok_unix_ms: Some(1),
            consecutive_failures: 0,
            last_error: None,
            pressure_level: Some(PressureLevel::Ok),
            reachable: true,
        };
        let ticked = RunState { last_ok_at: Some("b".into()), last_ok_unix_ms: Some(2), ..base.clone() };
        assert_eq!(state_key(&ticked, &base), base, "a newer success alone is not a change");
        let failing = RunState { consecutive_failures: 1, last_error: Some("network".into()), ..ticked };
        assert_ne!(state_key(&failing, &base), base);
    }
}
