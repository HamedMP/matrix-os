//! Starting one gateway under the local launch contract
//! (`handoff/matrix-node-2800-launch-contract.md`): the supervisor lock
//! and record, the allow-listed environment, the private socket, the
//! bootstrap descriptor, the bearer claim, health, and stopping.
//!
//! Nothing here chooses what program the gateway is or what identity it
//! gets. The computer profile hands both in before launch.

use std::ffi::OsString;
use std::fs::File;
use std::io::Write;
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::json;
use zeroize::Zeroizing;

use super::uds_http;
use crate::error::{Error, Result};
use crate::fsutil;

/// The descriptor number the gateway finds its bootstrap end on.
pub const BOOTSTRAP_FD: i32 = 3;
/// The exit code that means "do not start me again as I am".
pub const EXIT_DO_NOT_RESTART: i32 = 3;
/// `MATRIX_FILES_EXCLUDE` carries at most this many paths.
pub const MAX_FILES_EXCLUDE: usize = 64;
/// A secret or bearer: 32 random bytes as unpadded base64url.
const TOKEN_CHARS: usize = 43;
/// The longest socket path the system accepts, its final NUL excluded.
const MAX_SOCKET_PATH: usize = if cfg!(target_os = "linux") { 107 } else { 103 };
const POLL: Duration = Duration::from_millis(100);

/// The per-account folder the gateway keeps its data in (2800 §4.1, Linux).
pub fn gateway_home(account_home: &Path) -> PathBuf {
    account_home.join(".local/share/matrix/home")
}

pub fn socket_path(home: &Path) -> PathBuf {
    home.join("run").join("gateway.sock")
}

fn lock_file(home: &Path) -> PathBuf {
    home.join(".supervisor.lock")
}

pub fn record_file(home: &Path) -> PathBuf {
    home.join(".supervisor.json")
}

/// Makes `home` and its `run` folder, private to this account, and
/// refuses a home another account could replace.
pub fn prepare_home(home: &Path, uid: u32) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    if !home.is_absolute() {
        return Err(Error::local("The Matrix data folder must be an absolute path."));
    }
    if let Some(parent) = home.parent() {
        use std::os::unix::fs::DirBuilderExt;
        // Folders made on the way are never group or other writable,
        // whatever the umask: one that is would let another account
        // replace the home below it.
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o755)
            .create(parent)
            .map_err(|err| Error::io("create", parent, err))?;
    }
    for dir in [home.to_path_buf(), home.join("run")] {
        fsutil::ensure_private_dir(&dir)?;
        let meta = std::fs::symlink_metadata(&dir).map_err(|err| Error::io("inspect", &dir, err))?;
        if !meta.is_dir() || meta.uid() != uid || meta.mode() & 0o077 != 0 {
            return Err(Error::local(format!(
                "{} must be a folder of your own that no other account can open.",
                dir.display()
            )));
        }
    }
    if !fsutil::dir_is_unreplaceable(home, uid) {
        return Err(Error::local(format!(
            "{} or a folder above it can be changed by other accounts on this machine, so Matrix will not \
             keep this computer's data there. Remove group and other write access from those folders.",
            home.display()
        )));
    }
    let socket = socket_path(home);
    if socket.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(Error::local(format!(
            "{} is longer than the {MAX_SOCKET_PATH} bytes a socket path may have on this system.",
            socket.display()
        )));
    }
    Ok(())
}

/// Who supervises the gateway in a home (`.supervisor.json`). Never a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupervisorRecord {
    pub version: u32,
    pub supervisor: String,
    pub state: String,
    pub pid: u32,
    pub started_at: String,
    pub socket: PathBuf,
}

/// `state` is `starting` until the gateway is ready, `running` while it
/// is, and `stopped` once this supervisor has ended it. Whether a
/// supervisor is there at all is told by the lock, never by this file.
fn write_record(home: &Path, state: &str) -> Result<()> {
    let record = SupervisorRecord {
        version: 1,
        supervisor: "matrix-node".into(),
        state: state.into(),
        pid: std::process::id(),
        started_at: crate::log::rfc3339_utc(std::time::SystemTime::now()),
        socket: socket_path(home),
    };
    let mut bytes = serde_json::to_vec_pretty(&record)
        .map_err(|err| Error::local(format!("Could not encode the supervisor record: {err}")))?;
    bytes.push(b'\n');
    fsutil::write_private_atomic(&record_file(home), &bytes)
}

/// What to start and what to hand it.
#[derive(Debug, Clone)]
pub struct Launch {
    pub program: PathBuf,
    /// Never a secret and never user data.
    pub args: Vec<OsString>,
    /// Prepared with `prepare_home`.
    pub home: PathBuf,
    /// The account's real home, from the account database and never from
    /// this process's own `HOME`. It becomes the gateway's `HOME`: what
    /// the gateway starts (harness programs, git, terminals) reads it.
    pub account_home: PathBuf,
    /// Line 2 of the bootstrap descriptor: one JSON object.
    pub identity: serde_json::Value,
    /// Both harness homes or neither (2798 §3.5.2).
    pub harness_homes: Option<[(&'static str, PathBuf); 2]>,
    pub files_root: Option<PathBuf>,
    pub files_exclude: Vec<PathBuf>,
    /// The supervisor's own `PATH`, `LANG`, `LC_*` and `TMPDIR`.
    pub inherited: Vec<(String, String)>,
}

/// The few variables of the supervisor's own that a gateway may see.
pub fn inheritable(vars: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    vars.filter(|(name, value)| {
        !value.is_empty() && (matches!(name.as_str(), "PATH" | "LANG" | "TMPDIR") || name.starts_with("LC_"))
    })
    .collect()
}

/// The gateway's whole environment. Nothing else is passed on.
pub fn child_env(launch: &Launch) -> Result<Vec<(OsString, OsString)>> {
    let mut env: Vec<(OsString, OsString)> = inheritable(launch.inherited.iter().cloned())
        .into_iter()
        .map(|(k, v)| (k.into(), v.into()))
        .collect();
    let mut set = |name: &str, value: OsString| env.push((name.into(), value));
    if !launch.account_home.is_absolute() {
        return Err(Error::local("The account's home folder must be an absolute path."));
    }
    set("HOME", launch.account_home.clone().into());
    set("MATRIX_PROFILE", "local".into());
    set("MATRIX_HOME", launch.home.clone().into());
    set("MATRIX_SOCKET", socket_path(&launch.home).into());
    set("MATRIX_BOOTSTRAP_FD", BOOTSTRAP_FD.to_string().into());
    set("MATRIX_SUPERVISOR", "matrix-node".into());
    if let Some(homes) = &launch.harness_homes {
        for (name, path) in homes {
            set(name, path.clone().into());
        }
    }
    if let Some(root) = &launch.files_root {
        set("MATRIX_FILES_ROOT", root.clone().into());
    }
    if !launch.files_exclude.is_empty() {
        let usable = launch.files_exclude.len() <= MAX_FILES_EXCLUDE
            && launch.files_exclude.iter().all(|path| path.is_absolute());
        // A list the gateway would misread must not be sent shortened:
        // a dropped path is a folder Files would then show.
        let joined =
            usable.then(|| std::env::join_paths(&launch.files_exclude).ok()).flatten().ok_or_else(|| {
                Error::local("The folders to keep out of Files cannot be passed to the gateway as they are.")
            })?;
        set("MATRIX_FILES_EXCLUDE", joined);
    }
    Ok(env)
}

/// One past the highest descriptor number this process may have open,
/// read before the fork. Bounded, so a limit of "unlimited" cannot turn
/// the child's walk over the numbers into a very long one.
fn descriptor_limit() -> i32 {
    const AT_LEAST: i32 = 1024;
    const AT_MOST: i32 = 1 << 20;
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: `limit` is valid for the call.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return AT_LEAST;
    }
    i32::try_from(limit.rlim_cur).unwrap_or(AT_MOST).clamp(AT_LEAST, AT_MOST)
}

/// Marks every descriptor above the bootstrap one to close at the exec,
/// so the gateway starts with 0 to 3 and nothing this process was itself
/// handed by whoever started it. They are marked, not closed: the
/// standard library reports a failed exec over a descriptor of its own.
///
/// # Safety
/// Only for the child between fork and exec.
unsafe fn close_the_rest_on_exec(limit: i32) {
    let first = BOOTSTRAP_FD + 1;
    #[cfg(target_os = "linux")]
    {
        // CLOSE_RANGE_CLOEXEC, Linux 5.11 and later.
        const CLOSE_ON_EXEC: libc::c_uint = 1 << 2;
        // SAFETY: a system call that takes three integers.
        if unsafe {
            libc::syscall(libc::SYS_close_range, first as libc::c_uint, libc::c_uint::MAX, CLOSE_ON_EXEC)
        } == 0
        {
            return;
        }
    }
    // Older kernels and other systems: every number this process may
    // have open. One that is not open is skipped by the failed call.
    for fd in first..limit {
        // SAFETY: `fcntl` on a number; it touches no memory.
        unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFD);
            if flags >= 0 {
                libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
            }
        }
    }
}

/// How long each step of a start may take.
#[derive(Debug, Clone, Copy)]
pub struct Waits {
    /// From spawn until the bearer is claimed.
    pub claim: Duration,
    /// In `starting` after the claim.
    pub starting: Duration,
    /// In `migrating`.
    pub migrating: Duration,
    /// After asking the gateway to stop, before it is killed.
    pub stop: Duration,
}

impl Default for Waits {
    fn default() -> Waits {
        Waits {
            claim: Duration::from_secs(10),
            starting: Duration::from_secs(20),
            migrating: Duration::from_secs(600),
            stop: Duration::from_secs(5),
        }
    }
}

/// The longest the gateway accepts to wait for its work.
pub const MAX_QUIESCE_WAIT: Duration = Duration::from_secs(300);

/// Why the gateway is asked to stop taking work.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuiesceReason {
    Handover,
    Restart,
    Link,
    Stop,
}

impl QuiesceReason {
    fn as_str(self) -> &'static str {
        match self {
            QuiesceReason::Handover => "handover",
            QuiesceReason::Restart => "restart",
            QuiesceReason::Link => "link",
            QuiesceReason::Stop => "stop",
        }
    }
}

/// What the gateway does with work still running when the wait is over.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnTimeout {
    /// Say so and keep it running.
    Report,
    /// Mark it interrupted, to be recovered later.
    Interrupt,
}

impl OnTimeout {
    fn as_str(self) -> &'static str {
        match self {
            OnTimeout::Report => "report",
            OnTimeout::Interrupt => "interrupt",
        }
    }
}

/// The gateway's answer to a quiesce.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Quiesce {
    /// Nothing is running any more; `interrupted` pieces of work were cut short.
    Quiesced { interrupted: u64 },
    /// Work is still running. `None` when the gateway could not count
    /// it, which never means none.
    Busy { active: Option<u64> },
}

/// How a gateway ended, as its supervisor must read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ended {
    /// Exit 0: it was asked to stop, or its supervisor went away.
    Stopped,
    /// Exit 3: starting it again as it is cannot help.
    DoNotRestart,
    /// Any other end, a signal included.
    Crashed,
}

pub fn classify(status: ExitStatus) -> Ended {
    match status.code() {
        Some(0) => Ended::Stopped,
        Some(EXIT_DO_NOT_RESTART) => Ended::DoNotRestart,
        _ => Ended::Crashed,
    }
}

/// The pause before restart number `failures` (from 1) after a crash:
/// 1, 2, 4, 8, 16 s. `None` after five crashes in a row: stop and show it.
pub fn restart_pause(failures: u32) -> Option<Duration> {
    (1..=5).contains(&failures).then(|| Duration::from_secs(1 << (failures - 1)))
}

#[derive(Debug)]
pub enum StartError {
    Cancelled,
    /// Another supervisor holds this home.
    AlreadySupervised,
    /// The gateway ended before it was ready.
    Ended(Ended),
    /// It did not get to `ready` in the time allowed; it was stopped.
    NotReady(&'static str),
    Local(Error),
}

impl From<Error> for StartError {
    fn from(err: Error) -> StartError {
        StartError::Local(err)
    }
}

/// What `GET /health` says.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Health {
    pub state: String,
    #[serde(default)]
    pub version: Option<String>,
}

/// A gateway this process started and holds the lock for.
pub struct Supervised {
    child: Child,
    /// Our end of the bootstrap pair. Closing it tells the gateway its
    /// supervisor is gone.
    bootstrap: Option<UnixStream>,
    bearer: Zeroizing<String>,
    home: PathBuf,
    _lock: File,
}

fn is_token(text: &str) -> bool {
    text.len() == TOKEN_CHARS && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn new_secret() -> Result<Zeroizing<String>> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    getrandom::fill(bytes.as_mut_slice())
        .map_err(|err| Error::local(format!("The system random source failed ({err}).")))?;
    Ok(Zeroizing::new(URL_SAFE_NO_PAD.encode(bytes.as_slice())))
}

/// Starts the gateway and returns once it reports `ready`.
pub fn start(launch: &Launch, waits: &Waits) -> std::result::Result<Supervised, StartError> {
    start_until(launch, waits, &|| false)
}

pub(super) fn start_until(
    launch: &Launch,
    waits: &Waits,
    cancelled: &dyn Fn() -> bool,
) -> std::result::Result<Supervised, StartError> {
    if cancelled() {
        return Err(StartError::Cancelled);
    }
    prepare_home(&launch.home, crate::privilege::current_uid())?;
    // A few short retries: a child this process forks for something else
    // holds a copy of a lock just released until it reaches its exec, and
    // that instant must not read as another supervisor.
    let Some(lock) = fsutil::flock_to_own(&lock_file(&launch.home))? else {
        return Err(StartError::AlreadySupervised);
    };
    // A socket left by a gateway that is gone would keep the new one from
    // listening; one that still answers is somebody else's and stops the start.
    super::server::clear_stale(&socket_path(&launch.home))?;
    write_record(&launch.home, "starting")?;
    let env = child_env(launch)?;
    let secret = new_secret()?;

    let (mut ours, theirs) = UnixStream::pair()
        .map_err(|err| Error::local(format!("Could not make the bootstrap pair: {err}")))?;
    let theirs_fd = theirs.as_raw_fd();
    let descriptor_limit = descriptor_limit();
    let mut command = Command::new(&launch.program);
    command
        .args(&launch.args)
        .env_clear()
        .envs(env)
        .current_dir(&launch.home)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // SAFETY: only `dup2`, `fcntl` and the `close_range` system call run
    // between fork and exec, all async-signal-safe; `theirs_fd` stays
    // open in the parent until after the spawn.
    unsafe {
        command.pre_exec(move || {
            if theirs_fd == BOOTSTRAP_FD {
                // Already in place: only let it survive the exec.
                let flags = libc::fcntl(BOOTSTRAP_FD, libc::F_GETFD);
                if flags < 0 || libc::fcntl(BOOTSTRAP_FD, libc::F_SETFD, flags & !libc::FD_CLOEXEC) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
            } else if libc::dup2(theirs_fd, BOOTSTRAP_FD) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            close_the_rest_on_exec(descriptor_limit);
            Ok(())
        });
    }
    let child = command.spawn().map_err(|err| Error::io("start", &launch.program, err))?;
    drop(theirs);
    let mut started = Supervised {
        child,
        bootstrap: None,
        bearer: Zeroizing::new(String::new()),
        home: launch.home.clone(),
        _lock: lock,
    };

    let lines = Zeroizing::new(format!("{}\n{}\n", secret.as_str(), launch.identity));
    let handed =
        ours.set_write_timeout(Some(Duration::from_secs(5))).and_then(|()| ours.write_all(lines.as_bytes()));
    started.bootstrap = Some(ours);
    if handed.is_err() {
        // It ended, or never read: its exit says which.
        return Err(started.give_up(waits, "bootstrap"));
    }

    // Claim the bearer as soon as the gateway listens.
    let claim_by = Instant::now() + waits.claim;
    let socket = socket_path(&launch.home);
    let gateway = started.child.id();
    let body = Zeroizing::new(json!({"secret": secret.as_str()}).to_string());
    let claimed = loop {
        if cancelled() {
            started.stop(waits.stop);
            return Err(StartError::Cancelled);
        }
        if let Some(status) = started.try_exit() {
            return Err(started.ended(status));
        }
        // Only to the gateway this call started: the secret is never
        // written to another process that got to the socket first.
        match uds_http::request(&socket, gateway, "POST", "/bootstrap", None, Some(body.as_bytes())) {
            Ok(reply) if reply.status == 200 => break Some(reply.body),
            // Listening, and it refused the one secret it was given.
            Ok(_) => break None,
            // Not listening yet, or not the gateway.
            Err(_) if Instant::now() < claim_by => std::thread::sleep(POLL),
            Err(_) => break None,
        }
    };
    #[derive(Deserialize)]
    struct Claimed {
        bearer: String,
    }
    let bearer = claimed
        .map(Zeroizing::new)
        .and_then(|body| serde_json::from_slice::<Claimed>(&body).ok())
        .map(|claimed| Zeroizing::new(claimed.bearer))
        .filter(|bearer| is_token(bearer));
    let Some(bearer) = bearer else {
        return Err(started.give_up(waits, "claim"));
    };
    started.bearer = bearer;

    let mut by = Instant::now() + waits.starting;
    let mut migrating_by: Option<Instant> = None;
    loop {
        if cancelled() {
            started.stop(waits.stop);
            return Err(StartError::Cancelled);
        }
        if let Some(status) = started.try_exit() {
            return Err(started.ended(status));
        }
        match started.health().map(|health| health.state) {
            Some(state) if state == "ready" => {
                write_record(&launch.home, "running")?;
                return Ok(started);
            }
            Some(state) if state == "migrating" => {
                // Updating the data may take long, once.
                by = *migrating_by.get_or_insert(Instant::now() + waits.migrating);
            }
            _ => {}
        }
        if Instant::now() >= by {
            return Err(started.give_up(waits, if migrating_by.is_some() { "migrating" } else { "starting" }));
        }
        std::thread::sleep(POLL);
    }
}

impl Supervised {
    /// The bearer for this start. Lives in memory only.
    pub fn bearer(&self) -> &str {
        &self.bearer
    }

    pub fn socket(&self) -> PathBuf {
        socket_path(&self.home)
    }

    /// `None` when the gateway does not answer with a health object.
    pub fn health(&self) -> Option<Health> {
        let reply = uds_http::request_within(
            &self.socket(),
            self.child.id(),
            "GET",
            "/health",
            None,
            None,
            Duration::from_secs(1),
        )
        .ok()?;
        (reply.status == 200).then(|| serde_json::from_slice(&reply.body).ok()).flatten()
    }

    /// How the gateway ended, if it has.
    pub fn try_exit(&mut self) -> Option<Ended> {
        // A status that cannot be read is treated as still running; the
        // next check or the stop will settle it.
        self.child.try_wait().ok().flatten().map(classify)
    }

    /// Asks the gateway to stop taking new work and to wait up to `wait`
    /// for what is running (2800 quiesce). It keeps running either way:
    /// stopping it is a separate step. `None` when it gave no usable
    /// answer; what to do then is the caller's decision.
    pub fn quiesce(&self, reason: QuiesceReason, wait: Duration, on_timeout: OnTimeout) -> Option<Quiesce> {
        let wait = wait.min(MAX_QUIESCE_WAIT);
        let body = json!({
            "reason": reason.as_str(),
            "waitMs": u64::try_from(wait.as_millis()).unwrap_or(0),
            "onTimeout": on_timeout.as_str(),
        })
        .to_string();
        let reply = uds_http::request_within(
            &self.socket(),
            self.child.id(),
            "POST",
            "/supervisor/quiesce",
            Some(self.bearer()),
            Some(body.as_bytes()),
            // The gateway answers when its wait is over; allow for the trip.
            wait + Duration::from_secs(1),
        )
        .ok()
        .filter(|reply| reply.status == 200)?;
        #[derive(Deserialize)]
        struct Said {
            state: String,
            #[serde(default)]
            interrupted: Option<u64>,
            #[serde(default)]
            active: Option<u64>,
        }
        let said: Said = serde_json::from_slice(&reply.body).ok()?;
        match said.state.as_str() {
            "quiesced" => Some(Quiesce::Quiesced { interrupted: said.interrupted.unwrap_or(0) }),
            "busy" => Some(Quiesce::Busy { active: said.active }),
            _ => None,
        }
    }

    /// Lets a quiesced gateway take work again. True when it said it is ready.
    pub fn resume(&self) -> bool {
        uds_http::request(
            &self.socket(),
            self.child.id(),
            "POST",
            "/supervisor/resume",
            Some(self.bearer()),
            Some(b"{}"),
        )
        .is_ok_and(|reply| reply.status == 200)
    }

    /// Asks the gateway to stop by closing the bootstrap end, waits, and
    /// kills it if it has not gone.
    pub fn stop(mut self, wait: Duration) -> Ended {
        self.end(wait)
    }

    /// The gateway's process, the only one requests may be sent to.
    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Notes in the record that the gateway is no longer running. Best
    /// effort: the lock, not the record, says whether anyone supervises.
    fn mark_stopped(&self) {
        let _ = write_record(&self.home, "stopped");
    }

    fn ended(&self, how: Ended) -> StartError {
        self.mark_stopped();
        StartError::Ended(how)
    }

    fn end(&mut self, wait: Duration) -> Ended {
        drop(self.bootstrap.take());
        let by = Instant::now() + wait;
        loop {
            if let Some(ended) = self.try_exit() {
                self.mark_stopped();
                return ended;
            }
            if Instant::now() >= by {
                // Either can fail only if it is already gone.
                let _ = self.child.kill();
                let _ = self.child.wait();
                self.mark_stopped();
                return Ended::Crashed;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn give_up(&mut self, waits: &Waits, step: &'static str) -> StartError {
        match self.try_exit() {
            Some(ended) => self.ended(ended),
            None => {
                self.end(waits.stop);
                StartError::NotReady(step)
            }
        }
    }
}

impl Drop for Supervised {
    fn drop(&mut self) {
        // A gateway must not outlive the supervisor that holds its lock.
        if self.child.try_wait().ok().flatten().is_none() {
            self.end(Duration::from_secs(5));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn launch(home: &Path) -> Launch {
        Launch {
            program: "/usr/bin/node".into(),
            args: vec!["gateway.mjs".into()],
            home: home.to_path_buf(),
            account_home: "/home/u".into(),
            identity: json!({"ownerId": "local-00000000-0000-4000-8000-000000000000", "runtimeSlot": "local"}),
            harness_homes: None,
            files_root: None,
            files_exclude: Vec::new(),
            inherited: Vec::new(),
        }
    }

    fn names(env: &[(OsString, OsString)]) -> Vec<String> {
        let mut names: Vec<String> =
            env.iter().map(|(name, _)| name.to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    fn value(env: &[(OsString, OsString)], name: &str) -> Option<String> {
        env.iter().find(|(key, _)| key == name).map(|(_, value)| value.to_string_lossy().into_owned())
    }

    #[test]
    fn the_gateway_gets_the_allow_list_and_nothing_of_the_supervisors_own() {
        let home = Path::new("/home/u/.local/share/matrix/home");
        let mut launch = launch(home);
        launch.inherited = inheritable(
            [
                ("PATH", "/usr/bin"),
                ("LANG", "en_US.UTF-8"),
                ("LC_ALL", "C"),
                ("TMPDIR", "/tmp"),
                ("HOME", "/somewhere/else"),
                ("MATRIX_AUTH_TOKEN", "secret"),
                ("MATRIX_SELF_HOSTED", "1"),
                ("NODE_OPTIONS", "--require /tmp/x.js"),
                ("LD_PRELOAD", "/tmp/x.so"),
                ("LANGUAGE", ""),
            ]
            .into_iter()
            .map(|(name, value)| (name.to_string(), value.to_string())),
        );
        let env = child_env(&launch).unwrap();
        assert_eq!(
            names(&env),
            [
                "HOME",
                "LANG",
                "LC_ALL",
                "MATRIX_BOOTSTRAP_FD",
                "MATRIX_HOME",
                "MATRIX_PROFILE",
                "MATRIX_SOCKET",
                "MATRIX_SUPERVISOR",
                "PATH",
                "TMPDIR"
            ]
        );
        // The account's home, not the one the supervisor happened to run with.
        assert_eq!(value(&env, "HOME").as_deref(), Some("/home/u"));
        let mut relative = launch.clone();
        relative.account_home = "home/u".into();
        assert!(child_env(&relative).is_err());
        assert_eq!(value(&env, "MATRIX_PROFILE").as_deref(), Some("local"));
        assert_eq!(value(&env, "MATRIX_SUPERVISOR").as_deref(), Some("matrix-node"));
        assert_eq!(value(&env, "MATRIX_BOOTSTRAP_FD").as_deref(), Some("3"));
        assert_eq!(
            value(&env, "MATRIX_SOCKET").as_deref(),
            Some("/home/u/.local/share/matrix/home/run/gateway.sock")
        );
    }

    #[test]
    fn harness_homes_and_files_settings_are_passed_only_when_given() {
        let mut launch = launch(Path::new("/h"));
        launch.harness_homes = Some([
            (crate::harness_home::NATIVE_HOME_ENV, "/home/u".into()),
            (crate::harness_home::MANAGED_HOME_ENV, "/home/u/.local/state/matrix-node/harness-home".into()),
        ]);
        launch.files_root = Some("/home/u".into());
        launch.files_exclude = vec!["/data/node-config".into(), "/data/node-state".into()];
        let env = child_env(&launch).unwrap();
        assert_eq!(value(&env, "MATRIX_NATIVE_HARNESS_HOME").as_deref(), Some("/home/u"));
        assert!(value(&env, "MATRIX_MANAGED_HARNESS_HOME").is_some());
        assert_eq!(value(&env, "MATRIX_FILES_ROOT").as_deref(), Some("/home/u"));
        assert_eq!(
            value(&env, "MATRIX_FILES_EXCLUDE").as_deref(),
            Some("/data/node-config:/data/node-state")
        );
    }

    #[test]
    fn an_exclusion_list_the_gateway_would_misread_stops_the_start() {
        for bad in [
            vec![PathBuf::from("relative/dir")],
            vec![PathBuf::from("/with:colon")],
            (0..=MAX_FILES_EXCLUDE).map(|n| PathBuf::from(format!("/d/{n}"))).collect(),
        ] {
            let mut launch = launch(Path::new("/h"));
            launch.files_exclude = bad.clone();
            assert!(child_env(&launch).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_descriptor_walk_covers_this_process_and_stays_bounded() {
        let limit = descriptor_limit();
        assert!((1024..=1 << 20).contains(&limit), "{limit}");
        // SAFETY: duplicates this process's own standard error, then closes the copy.
        let open = unsafe { libc::dup(2) };
        assert!(open < limit);
        unsafe { libc::close(open) };
    }

    #[test]
    fn exits_and_restart_pauses_follow_the_contract() {
        use std::os::unix::process::ExitStatusExt;
        assert_eq!(classify(ExitStatus::from_raw(0)), Ended::Stopped);
        assert_eq!(classify(ExitStatus::from_raw(3 << 8)), Ended::DoNotRestart);
        assert_eq!(classify(ExitStatus::from_raw(1 << 8)), Ended::Crashed);
        assert_eq!(classify(ExitStatus::from_raw(libc::SIGKILL)), Ended::Crashed);
        let pauses: Vec<Option<u64>> =
            (0..=6).map(|failures| restart_pause(failures).map(|pause| pause.as_secs())).collect();
        assert_eq!(pauses, [None, Some(1), Some(2), Some(4), Some(8), Some(16), None]);
    }

    #[test]
    fn a_home_others_could_open_or_a_socket_path_too_long_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let uid = crate::privilege::current_uid();

        let home = root.path().join("a/home");
        prepare_home(&home, uid).unwrap();
        for dir in [home.clone(), home.join("run")] {
            assert_eq!(std::fs::metadata(dir).unwrap().permissions().mode() & 0o777, 0o700);
        }
        // Someone else's, as far as this check is told.
        assert!(prepare_home(&home, uid + 1).is_err());
        assert!(prepare_home(Path::new("relative/home"), uid).is_err());

        let deep = root.path().join("x".repeat(120)).join("home");
        let err = prepare_home(&deep, uid).unwrap_err().to_string();
        assert!(err.contains("socket path"), "{err}");

        // A folder above the home that the group can write to.
        let loose = root.path().join("loose");
        std::fs::create_dir(&loose).unwrap();
        std::fs::set_permissions(&loose, std::fs::Permissions::from_mode(0o770)).unwrap();
        assert!(prepare_home(&loose.join("home"), uid).is_err());
    }
}
