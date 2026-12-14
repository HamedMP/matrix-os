//! herdr-core, the terminal engine a compute node runs its sessions in
//! (spec 2798 §3.2 "What Matrix Installs", §3.3 readiness check 3).
//!
//! matrix-node fetches one pinned herdr-core release, checks it against a
//! SHA-256 compiled into this binary, and keeps it running as the owner's
//! own process. Terminals live in herdr-core, not in matrix-node, so they
//! survive a matrix-node restart or update. When a matrix-node update pins
//! a newer herdr-core, the running older core is asked for a planned
//! restart: it saves every screen, leaves the programs running, and the
//! new core adopts them.

pub mod client;

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::http::PlatformClient;
use crate::paths::NodePaths;

/// The herdr-core release this matrix-node works with.
pub const PINNED_VERSION: &str = "0.1.23";
const RELEASE_HOST: &str = "https://releases.herdr.dev";
/// The session name of the node's own core. The user's own herdr, if they
/// run one, uses other names and other directories and is never touched.
const SESSION: &str = "mx";
/// The longest socket herdr-core creates is `<session>.holder.<8 hex>.sock`.
const LONGEST_SOCKET_NAME: &str = "mx.holder.00000000.sock";
const SOCKET_PATH_LIMIT: usize = 100;

const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const DIAL_TIMEOUT: Duration = Duration::from_secs(3);
const START_TIMEOUT: Duration = Duration::from_secs(5);
const HANDOVER_TIMEOUT: Duration = Duration::from_secs(10);
/// A core that keeps dying is not started for ever.
const MAX_STARTS: u32 = 3;
const START_WINDOW_MS: u64 = 5 * 60 * 1000;

/// (operating system, CPU, archive path, SHA-256 of the archive), from
/// `desktop/herdr-core.json`. herdr-core publishes no 32-bit ARM build.
const PINS: [(&str, &str, &str, &str); 4] = [
    (
        "macos",
        "aarch64",
        "/core/0.1.23/herdr-core-macos-aarch64.tar.gz",
        "42627cb9328d181b80aaa82f64e4f404fd7df12f9f8c723269d7208d5ea76d09",
    ),
    (
        "macos",
        "x86_64",
        "/core/0.1.23/herdr-core-macos-x86_64.tar.gz",
        "e0fb56a1ed6209bfff082ad78344e2b5847fbe3122db55df355d5bbb4c2a8e33",
    ),
    (
        "linux",
        "aarch64",
        "/core/0.1.23/herdr-core-linux-aarch64.tar.gz",
        "7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d",
    ),
    (
        "linux",
        "x86_64",
        "/core/0.1.23/herdr-core-linux-x86_64.tar.gz",
        "c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d",
    ),
];

/// One herdr-core release for one kind of machine.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub version: String,
    pub base_url: String,
    pub path: String,
    pub sha256: String,
}

/// The pinned release for this machine, or `None` when herdr-core has no
/// build for it (32-bit ARM).
pub fn pin(env: EnvLookup<'_>) -> Option<Pin> {
    #[cfg(debug_assertions)]
    if let Some(raw) = env("MATRIX_NODE_HERDR_CORE_PIN") {
        // Tests only: a release build takes the release and its checksum
        // from this binary and from nowhere else.
        return serde_json::from_str(&raw).ok();
    }
    #[cfg(not(debug_assertions))]
    let _ = env;
    pin_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn pin_for(os: &str, arch: &str) -> Option<Pin> {
    PINS.iter().find(|(pin_os, pin_arch, _, _)| *pin_os == os && *pin_arch == arch).map(
        |(_, _, path, sha256)| Pin {
            version: PINNED_VERSION.to_string(),
            base_url: RELEASE_HOST.to_string(),
            path: (*path).to_string(),
            sha256: (*sha256).to_string(),
        },
    )
}

/// Where the node's own core lives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CorePaths {
    /// `~/.local/share/matrix-node/herdr-core/herdr-core`.
    pub binary: PathBuf,
    /// The core's private home under the node's state directory.
    pub home: PathBuf,
}

impl CorePaths {
    /// `binary` is where install recorded the core, when it did.
    pub fn resolve(paths: &NodePaths, env: EnvLookup<'_>, recorded: Option<&Path>) -> Result<CorePaths> {
        let binary = match recorded {
            Some(binary) => binary.to_path_buf(),
            None => default_binary(env)?,
        };
        Ok(CorePaths { binary, home: paths.state_dir.join("herdr") })
    }

    fn runtime_dir(&self) -> PathBuf {
        self.home.join("run")
    }

    pub fn socket(&self) -> PathBuf {
        self.runtime_dir().join("herdr-core").join(format!("{SESSION}.sock"))
    }

    /// The environment the core runs in. Everything it writes stays under
    /// its own home.
    fn env(&self) -> Vec<(&'static str, PathBuf)> {
        vec![
            ("HC_SESSION", PathBuf::from(SESSION)),
            ("XDG_RUNTIME_DIR", self.runtime_dir()),
            ("XDG_STATE_HOME", self.home.join("state")),
            ("XDG_CONFIG_HOME", self.home.join("config")),
        ]
    }

    fn prepare(&self) -> Result<()> {
        let longest = self.runtime_dir().join("herdr-core").join(LONGEST_SOCKET_NAME);
        if longest.as_os_str().len() > SOCKET_PATH_LIMIT {
            return Err(Error::local(format!(
                "{} is too long a path for terminal sockets. Set MATRIX_NODE_STATE_DIR to a shorter directory \
                 and run `matrix-node install` again.",
                self.runtime_dir().display()
            )));
        }
        for dir in [self.home.clone(), self.runtime_dir(), self.home.join("state"), self.home.join("config")]
        {
            fsutil::ensure_private_dir(&dir)?;
        }
        Ok(())
    }
}

fn default_binary(env: EnvLookup<'_>) -> Result<PathBuf> {
    let data = match env("XDG_DATA_HOME").filter(|value| Path::new(value).is_absolute()) {
        Some(data) => PathBuf::from(data),
        None => PathBuf::from(env("HOME").filter(|home| Path::new(home).is_absolute()).ok_or_else(|| {
            Error::local("HOME is not set, so matrix-node cannot tell where to keep herdr-core.")
        })?)
        .join(".local/share"),
    };
    Ok(data.join("matrix-node").join("herdr-core").join("herdr-core"))
}

/// Downloads the pinned release, checks it, and puts its `herdr-core`
/// binary at `dest`. Returns the SHA-256 of the installed binary. Nothing
/// is left at `dest` unless the archive matched the pinned checksum.
pub fn fetch(pin: &Pin, dest: &Path) -> Result<String> {
    let dir = dest.parent().ok_or_else(|| Error::local("herdr-core has no directory to install into."))?;
    if let Some(parent) = dir.parent() {
        fsutil::ensure_private_dir(parent)?;
    }
    fsutil::ensure_private_dir(dir)?;
    // A program is verified here and run from here later: nobody else may
    // be able to swap it, or this directory, in between.
    if !fsutil::dir_is_unreplaceable(dir, crate::privilege::current_uid()) {
        return Err(Error::local(format!(
            "{} is under a directory other users can write to, so herdr-core was not installed there.",
            dir.display()
        )));
    }
    // Scratch files live in a directory of their own, so nothing that
    // was already beside the binary is ever removed.
    let staging = dir.join(".matrix-node-herdr.staging");
    let archive = staging.join("download");
    let unpacked = staging.join("herdr-core");
    let cleanup = || {
        // Only inside a real directory of ours: a link at that path is
        // never followed.
        if fsutil::is_real_dir(&staging) {
            let _ = fsutil::remove_file_if_exists(&archive);
            let _ = fsutil::remove_file_if_exists(&unpacked);
            let _ = std::fs::remove_dir(&staging);
        }
    };
    cleanup();
    fsutil::ensure_private_dir(&staging)?;
    let result = (|| -> Result<String> {
        let client = PlatformClient::new(&pin.base_url);
        let fetched = client.download(&pin.path, &archive, MAX_ARCHIVE_BYTES)?;
        if fetched.status != 200 {
            return Err(Error::remote(format!(
                "herdr-core {} could not be downloaded (HTTP {}). Nothing was installed.",
                pin.version, fetched.status
            )));
        }
        if !fetched.sha256.eq_ignore_ascii_case(&pin.sha256) {
            return Err(Error::remote(format!(
                "The herdr-core {} download does not match its expected checksum, so it was not installed.",
                pin.version
            )));
        }
        let file = std::fs::File::open(&archive).map_err(|err| Error::io("read", &archive, err))?;
        crate::updater::extract_named(file, "herdr-core", &unpacked).map_err(|_| {
            Error::remote(format!(
                "The herdr-core {} download is not a usable package, so it was not installed.",
                pin.version
            ))
        })?;
        let sha256 = fsutil::sha256_file(&unpacked)?;
        std::fs::rename(&unpacked, dest).map_err(|err| Error::io("install", dest, err))?;
        Ok(sha256)
    })();
    cleanup();
    result
}

/// What is at the node's core socket.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum CoreState {
    /// The pinned core is running.
    Running { version: String },
    /// herdr-core is not installed on this machine.
    NotInstalled,
    /// Installed, and nothing is running.
    Stopped,
    /// A core of another version that is not ours to restart (newer, or
    /// unknown). Left alone.
    OtherVersion { version: String },
    /// Something that is not a core answers on the socket. Left alone.
    Unknown,
    /// The core does not stay up; it is not started again for a while.
    Failing,
    /// The node runs under a service definition from an older matrix-node,
    /// one that takes everything the node started down with it. The core
    /// is not started until `matrix-node install` has rewritten it.
    ServiceOutdated,
}

impl CoreState {
    pub fn to_text(&self) -> String {
        match self {
            CoreState::Running { version } => format!("herdr-core {version} is running."),
            CoreState::NotInstalled => {
                "herdr-core is not installed. Run `matrix-node install` to fetch it.".to_string()
            }
            CoreState::Stopped => "herdr-core is installed and not running. The node starts it.".to_string(),
            CoreState::OtherVersion { version } => format!(
                "herdr-core {version} is running; this matrix-node works with {PINNED_VERSION}. It was left alone."
            ),
            CoreState::Unknown => {
                "Something that is not herdr-core answers on its socket. It was left alone.".to_string()
            }
            CoreState::ServiceOutdated => {
                "herdr-core is waiting: this machine's matrix-node service was set up by an older version, and \
                 stopping it would close your terminals. Run `matrix-node install` once to update it."
                    .to_string()
            }
            CoreState::Failing => "herdr-core keeps stopping. See its log, then run `matrix-node start`.".to_string(),
        }
    }
}

/// What install knows about the core it put on this machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreRecord {
    pub file: PathBuf,
    /// SHA-256 of the installed binary: the proof that the file is ours.
    pub sha256: String,
    pub version: String,
}

/// Brings the installed core to the pinned release. Returns the record to
/// keep and, when the core is not there afterwards, a note for the owner.
/// Never fatal: a node without terminals still pairs and reports capacity.
pub fn install(env: EnvLookup<'_>, previous: Option<&CoreRecord>) -> (Option<CoreRecord>, Option<String>) {
    let keep = previous.cloned();
    let Some(pin) = pin(env) else {
        return (
            keep,
            Some(
                "herdr-core has no build for this kind of machine (32-bit ARM, for example), so terminals are \
                 not available here. Pairing and capacity reporting work."
                    .to_string(),
            ),
        );
    };
    let file = match previous {
        Some(previous) => previous.file.clone(),
        None => match default_binary(env) {
            Ok(file) => file,
            Err(err) => return (keep, Some(err.to_string())),
        },
    };
    let found = match std::fs::symlink_metadata(&file) {
        Ok(_) => fsutil::sha256_file(&file).ok().or(Some(String::new())),
        Err(_) => None,
    };
    match (&found, previous) {
        // Ours, and already the pinned release.
        (Some(found), Some(previous)) if *found == previous.sha256 && previous.version == pin.version => {
            return (keep, None)
        }
        // Ours, of another release: replace it below.
        (Some(found), Some(previous)) if *found == previous.sha256 => {}
        (None, _) => {}
        // Something this installation did not put there.
        (Some(_), _) => {
            return (
                keep,
                Some(format!(
                    "{} already exists and was not installed by matrix-node, so it was left alone and \
                     herdr-core was not installed.",
                    file.display()
                )),
            )
        }
    }
    match fetch(&pin, &file) {
        Ok(sha256) => (Some(CoreRecord { file, sha256, version: pin.version }), None),
        Err(err) => (
            keep,
            Some(format!(
                "{err} Terminals are unavailable until `matrix-node install` can fetch herdr-core."
            )),
        ),
    }
}

/// Removes the core install put here, if it is still that file. Returns a
/// note when something else is at its path.
pub fn uninstall(record: &CoreRecord) -> Result<Option<String>> {
    let note = match std::fs::symlink_metadata(&record.file) {
        Err(_) => None,
        Ok(_) if fsutil::sha256_file(&record.file).is_ok_and(|found| found == record.sha256) => {
            fsutil::remove_file_if_exists(&record.file)?;
            None
        }
        Ok(_) => Some(format!(
            "{} was not installed by matrix-node, so it was left in place.",
            record.file.display()
        )),
    };
    // Only removed when nothing else is in them.
    if let Some(dir) = record.file.parent() {
        let _ = std::fs::remove_dir(dir);
        if let Some(parent) = dir.parent() {
            let _ = std::fs::remove_dir(parent);
        }
    }
    Ok(note)
}

/// The chore a running node does about once a minute: after a matrix-node
/// update that pins a newer core, fetch it; then make sure the pinned core
/// is up, handing an older one over. Returns the state when it changed.
pub struct Upkeep<'a> {
    paths: NodePaths,
    env: EnvLookup<'a>,
    keeper: Option<(CoreRecord, Keeper)>,
    last: Option<CoreState>,
    /// Ticks until the next fetch attempt.
    fetch_wait: u32,
}

/// About an hour of once-a-minute ticks.
const FETCH_RETRY_TICKS: u32 = 60;

impl<'a> Upkeep<'a> {
    pub fn new(paths: &NodePaths, env: EnvLookup<'a>) -> Upkeep<'a> {
        Upkeep { paths: paths.clone(), env, keeper: None, last: None, fetch_wait: 0 }
    }

    pub fn tick(&mut self, now_ms: u64) -> Option<CoreState> {
        let state = self.run(now_ms).unwrap_or(CoreState::Failing);
        if self.last.as_ref() == Some(&state) {
            return None;
        }
        self.last = Some(state.clone());
        Some(state)
    }

    fn run(&mut self, now_ms: u64) -> Result<CoreState> {
        use crate::install::InstallRecord;
        // Desktop owns its terminal socket and keeps existing sessions attached.
        if (self.env)("MATRIX_NODE_DESKTOP").as_deref() == Some("1") {
            return Ok(CoreState::NotInstalled);
        }
        let Some(record) = InstallRecord::load(&self.paths)? else {
            return Ok(CoreState::NotInstalled);
        };
        // Terminals must outlive a stop of the node. A unit or plist written
        // before matrix-node carried a terminal engine does not allow that,
        // so under one the core is not started at all.
        if !service_keeps_children(&record) || !systemd_really_keeps_children(&record) {
            return Ok(CoreState::ServiceOutdated);
        }
        let mut core = record.herdr_core.clone();
        // Fetch when the pinned release is not what is installed: after a
        // matrix-node update that pins a newer core, on a node installed
        // before matrix-node carried one, or after an install that could
        // not reach the release host. Failed attempts are an hour apart.
        let missing =
            core.as_ref().is_none_or(|core| !fsutil::regular_file_exists(&core.file).unwrap_or(true));
        let outdated = pin(self.env)
            .is_some_and(|pin| missing || core.as_ref().is_some_and(|core| core.version != pin.version));
        self.fetch_wait = self.fetch_wait.saturating_sub(1);
        if outdated && self.fetch_wait == 0 {
            self.fetch_wait = FETCH_RETRY_TICKS;
            // The install record changes, so this takes the same lock the
            // setup commands take. If one of them is running, next time.
            if let Some(_lock) = fsutil::try_flock(&self.paths.lifecycle_lock_file())? {
                if let Some(mut fresh) = InstallRecord::load(&self.paths)? {
                    let (updated, _) = install(self.env, fresh.herdr_core.as_ref());
                    if updated != fresh.herdr_core {
                        fresh.herdr_core = updated.clone();
                        fresh.save(&self.paths)?;
                    }
                    core = updated;
                }
            }
        }
        let Some(core) = core else {
            return Ok(CoreState::NotInstalled);
        };
        if self.keeper.as_ref().is_none_or(|(known, _)| *known != core) {
            let core_paths = CorePaths::resolve(&self.paths, self.env, Some(&core.file))?;
            let keeper =
                Keeper::new(core_paths, &core.version, Box::new(SystemStarter)).requiring(&core.sha256);
            self.keeper = Some((core, keeper));
        }
        match &mut self.keeper {
            Some((_, keeper)) => keeper.ensure(now_ms),
            None => Ok(CoreState::NotInstalled),
        }
    }
}

/// True when stopping the node's service leaves the programs it started
/// alone: the built-in supervisor always does; a systemd unit or launchd
/// plist does when it says so.
pub fn service_keeps_children(record: &crate::install::InstallRecord) -> bool {
    use crate::service::Manager;
    let marker = match record.manager {
        Manager::Builtin => return true,
        Manager::Systemd => "\nKillMode=process\n",
        Manager::Launchd => "<key>AbandonProcessGroup</key><true/>",
    };
    record.service_file.as_ref().is_some_and(|file| {
        std::fs::symlink_metadata(file).is_ok_and(|meta| meta.is_file() && meta.len() <= 64 * 1024)
            && std::fs::read_to_string(file).is_ok_and(|text| text.contains(marker))
    })
}

/// A drop-in can override what the unit file says. Under systemd, the
/// manager is asked what it will really do when the service stops.
fn systemd_really_keeps_children(record: &crate::install::InstallRecord) -> bool {
    if record.manager != crate::service::Manager::Systemd {
        return true;
    }
    let mut show = std::process::Command::new("systemctl");
    show.args(["--user", "show", crate::service::SYSTEMD_UNIT, "--property=KillMode", "--value"]);
    crate::exec::run_with_timeout(&mut show, Duration::from_secs(5))
        .is_ok_and(|output| output.success && output.stdout.trim() == "process")
}

/// `matrix-node herdr-core [--json]`: what is installed and running.
pub fn command(
    paths: &NodePaths,
    env: EnvLookup<'_>,
    json: bool,
    out: &mut dyn std::io::Write,
) -> Result<()> {
    let record = crate::install::InstallRecord::load(paths)?.and_then(|record| record.herdr_core);
    let state = match &record {
        None => CoreState::NotInstalled,
        Some(record) => inspect(&CorePaths::resolve(paths, env, Some(&record.file))?, &record.version)?,
    };
    let text = if json {
        let mut text = serde_json::to_string_pretty(&state)
            .map_err(|err| Error::local(format!("Could not encode the herdr-core state: {err}")))?;
        text.push('\n');
        text
    } else {
        format!("{}\n", state.to_text())
    };
    out.write_all(text.as_bytes()).map_err(|err| Error::local(format!("Could not write output: {err}")))
}

/// Looks, and changes nothing.
pub fn inspect(core: &CorePaths, pinned: &str) -> Result<CoreState> {
    if !fsutil::regular_file_exists(&core.binary)? {
        return Ok(CoreState::NotInstalled);
    }
    Ok(match client::dial(&core.socket(), DIAL_TIMEOUT)? {
        client::Dial::NoCore => CoreState::Stopped,
        client::Dial::NotACore => CoreState::Unknown,
        client::Dial::Core(connection) if connection.hello.version == pinned => {
            CoreState::Running { version: connection.hello.version }
        }
        client::Dial::Core(connection) => CoreState::OtherVersion { version: connection.hello.version },
    })
}

/// Starts a core. Injected so tests need no real herdr-core.
pub trait Starter {
    fn start(&mut self, core: &CorePaths) -> Result<()>;
}

/// Runs `herdr-core server start`, which returns once the detached core is up.
pub struct SystemStarter;

impl Starter for SystemStarter {
    fn start(&mut self, core: &CorePaths) -> Result<()> {
        let mut command = std::process::Command::new(&core.binary);
        command.args(["server", "start"]);
        for (name, value) in core.env() {
            command.env(name, value);
        }
        // The core must not carry this node's own settings into the
        // shells it starts.
        for name in [
            "MATRIX_NODE_CONFIG_DIR",
            "MATRIX_NODE_STATE_DIR",
            "MATRIX_NODE_BIN_DIR",
            "MATRIX_NODE_SUPERVISED",
            // Nor may an inherited herdr setting point the node's core at
            // the owner's own herdr.
            "HC_SOCKET",
            "HC_SCOPE",
            "HC_TERMINAL_ID",
            "HC_TERMINAL_SOCKET",
        ] {
            command.env_remove(name);
        }
        match crate::exec::run_with_timeout(&mut command, START_TIMEOUT) {
            Ok(output) if output.success => Ok(()),
            _ => Err(Error::local("herdr-core could not be started.")),
        }
    }
}

/// Keeps the node's core running, and hands an older one over to the
/// pinned version.
pub struct Keeper {
    core: CorePaths,
    pinned: String,
    starter: Box<dyn Starter>,
    starts: Vec<u64>,
    /// SHA-256 the binary must have to be started: the one install recorded.
    expected_sha256: Option<String>,
}

impl Keeper {
    pub fn new(core: CorePaths, pinned: &str, starter: Box<dyn Starter>) -> Keeper {
        Keeper { core, pinned: pinned.to_string(), starter, starts: Vec::new(), expected_sha256: None }
    }

    /// Only ever start the binary with this SHA-256, from a directory
    /// nobody else can write on the way to.
    pub fn requiring(mut self, sha256: &str) -> Keeper {
        self.expected_sha256 = Some(sha256.to_string());
        self
    }

    /// Refuses a binary that is not the one install verified and recorded.
    fn check_binary(&self) -> Result<()> {
        let Some(expected) = &self.expected_sha256 else {
            return Ok(());
        };
        let safe_place = self
            .core
            .binary
            .parent()
            .is_some_and(|dir| fsutil::dir_is_unreplaceable(dir, crate::privilege::current_uid()));
        if safe_place && fsutil::sha256_file(&self.core.binary).is_ok_and(|found| found == *expected) {
            return Ok(());
        }
        Err(Error::local(format!(
            "{} is not the herdr-core matrix-node installed, so it was not started. Run `matrix-node install`.",
            self.core.binary.display()
        )))
    }

    /// Brings the pinned core up if it is not. `now_ms` is a monotonic clock.
    ///
    /// Only "nothing is listening" and "an older core of the same line" are
    /// answered by starting a core. A core that is newer, or anything else
    /// on the socket, is reported as it is and never restarted over.
    pub fn ensure(&mut self, now_ms: u64) -> Result<CoreState> {
        let state = inspect(&self.core, &self.pinned)?;
        let handover = match &state {
            CoreState::Stopped => false,
            CoreState::OtherVersion { version } if client::is_older_same_line(version, &self.pinned) => true,
            _ => return Ok(state),
        };
        self.starts.retain(|started| now_ms.saturating_sub(*started) < START_WINDOW_MS);
        if self.starts.len() as u32 >= MAX_STARTS {
            return Ok(if handover { state } else { CoreState::Failing });
        }
        self.core.prepare()?;
        if handover {
            // The older core saves its terminals and goes; the programs in
            // them keep running and the pinned core adopts them.
            let connection = match client::dial(&self.core.socket(), DIAL_TIMEOUT)? {
                client::Dial::Core(connection)
                    if connection.hello.methods.iter().any(|method| method == "server.restart") =>
                {
                    connection
                }
                // Changed under us, or too old to hand over: leave it.
                _ => return Ok(state),
            };
            self.starts.push(now_ms);
            if connection.restart(HANDOVER_TIMEOUT) != client::Restart::Stopped {
                return inspect(&self.core, &self.pinned);
            }
        } else {
            self.starts.push(now_ms);
        }
        self.check_binary()?;
        self.starter.start(&self.core)?;
        inspect(&self.core, &self.pinned)
    }
}

#[cfg(test)]
mod tests;
