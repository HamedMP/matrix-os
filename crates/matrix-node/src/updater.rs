//! Signed self-update with rollback (spec 2798 §3.4 "Update Channels &
//! Safe Self-Update").
//!
//! Trust chain: the release workflow signs `manifest.json` with an offline
//! Ed25519 key whose public half is compiled into this binary. The manifest
//! names one archive per target with its SHA-256. Nothing is unpacked, run
//! or swapped until both checks pass, and a version is only ever accepted
//! if it is newer than the one running, so an old signed manifest cannot
//! be replayed to downgrade a node.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use serde_json::json;

use crate::cli::{print, Context};
use crate::config::{normalize_platform_url, Channel, Config};
use crate::daemon::{self, Phase, RunState};
use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::exec::run_with_timeout;
use crate::fsutil;
use crate::http::{Method, PlatformClient};
use crate::install::InstallRecord;
use crate::paths::NodePaths;
use crate::service::{self, Manager, ServiceEnv, SystemRunner};
pub use crate::version::Version;
use crate::{privilege, supervise};

pub const DEFAULT_RELEASE_URL: &str = "https://releases.matrix-os.com/node";
/// Prefixed to the manifest bytes before signing, so a release signature
/// can never be mistaken for a signature over anything else.
pub const RELEASE_SIGNING_DOMAIN: &[u8] = b"matrix-node-release-v1\n";
pub const DEFAULT_HEALTH_WAIT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30);
const SELF_CHECK_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_BINARY_BYTES: u64 = 128 * 1024 * 1024;
const HEALTH_POLL: Duration = Duration::from_millis(250);

/// The key that verifies updates in development builds only. Its private
/// half is public by design (the seed below), so it is compiled out of
/// release builds, which accept nothing but the real release key.
#[cfg(debug_assertions)]
pub const DEV_RELEASE_SEED: [u8; 32] = *b"matrix-node dev release key 0001";

/// The Ed25519 key updates must be signed with: the one stamped in at build
/// time (`MATRIX_NODE_RELEASE_PUBKEY`, base64url), or the development key in
/// debug builds. A release build without a stamped key cannot update.
pub fn release_key() -> Option<VerifyingKey> {
    if let Some(encoded) = option_env!("MATRIX_NODE_RELEASE_PUBKEY").filter(|value| !value.is_empty()) {
        let bytes: [u8; 32] = URL_SAFE_NO_PAD.decode(encoded).ok()?.try_into().ok()?;
        return VerifyingKey::from_bytes(&bytes).ok();
    }
    dev_release_key()
}

#[cfg(debug_assertions)]
fn dev_release_key() -> Option<VerifyingKey> {
    Some(ed25519_dalek::SigningKey::from_bytes(&DEV_RELEASE_SEED).verifying_key())
}

#[cfg(not(debug_assertions))]
fn dev_release_key() -> Option<VerifyingKey> {
    None
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub version: String,
    pub channel: Channel,
    /// Keyed by Rust target triple.
    pub targets: BTreeMap<String, Artifact>,
    /// The gateway bundle this release offers to full computers, if any.
    /// Covered by the same signature as everything else in the manifest.
    #[serde(default)]
    pub gateway: Option<GatewayOffer>,
}

/// A gateway bundle version with one archive per kind of machine.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayOffer {
    pub version: String,
    /// Keyed by `linux-x64` or `linux-arm64`. A machine with no entry is
    /// offered no gateway.
    #[serde(default)]
    pub targets: BTreeMap<String, Artifact>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    /// Path under the channel directory: `<version>/matrix-node-<target>.tar.gz`.
    pub url: String,
    /// Lowercase hex SHA-256 of the archive.
    pub sha256: String,
    pub size: u64,
}

/// What to download, once a manifest has been verified and found newer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Selected {
    pub version: String,
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

/// Checks the signature over the exact manifest bytes, then parses them.
/// Parsing never happens on unverified input.
pub fn verify_manifest(bytes: &[u8], signature: &str, key: &VerifyingKey) -> Result<Manifest> {
    let refuse = || {
        Error::remote(
            "The update's signature is not valid, so it was not installed. Nothing on this machine changed.",
        )
    };
    let signature: [u8; 64] =
        STANDARD.decode(signature.trim()).map_err(|_| refuse())?.try_into().map_err(|_| refuse())?;
    let mut message = RELEASE_SIGNING_DOMAIN.to_vec();
    message.extend_from_slice(bytes);
    key.verify_strict(&message, &Signature::from_bytes(&signature)).map_err(|_| refuse())?;
    serde_json::from_slice(bytes).map_err(|_| {
        Error::remote("The update manifest is signed but not readable by this version of matrix-node.")
    })
}

/// Decides whether `manifest` offers something to install on this machine.
/// `Ok(None)` means this node is already at or beyond that version.
pub fn select(
    manifest: &Manifest,
    channel: Channel,
    target: &str,
    current: &str,
) -> Result<Option<Selected>> {
    if manifest.channel != channel {
        return Err(Error::remote(format!(
            "The update manifest is for the {} channel, not {}. Nothing was installed.",
            manifest.channel.as_str(),
            channel.as_str()
        )));
    }
    let malformed = || Error::remote("The update manifest is malformed. Nothing was installed.");
    let offered = Version::parse(&manifest.version).ok_or_else(malformed)?;
    let running = Version::parse(current).ok_or_else(|| {
        Error::local(format!("This build has an unusual version ({current}) and cannot compare updates."))
    })?;
    if offered <= running {
        return Ok(None);
    }
    let artifact = manifest.targets.get(target).ok_or_else(|| {
        Error::remote(format!("matrix-node {} has no build for this machine ({target}).", manifest.version))
    })?;
    // The only path accepted is the one the layout dictates, so a manifest
    // cannot point the download anywhere else.
    let expected_path = format!("{}/matrix-node-{target}.tar.gz", manifest.version);
    let sha_ok = artifact.sha256.len() == 64
        && artifact.sha256.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if artifact.url != expected_path || !sha_ok || artifact.size == 0 || artifact.size > MAX_ARCHIVE_BYTES {
        return Err(malformed());
    }
    Ok(Some(Selected {
        version: manifest.version.clone(),
        path: expected_path,
        sha256: artifact.sha256.clone(),
        size: artifact.size,
    }))
}

/// Validates the release base URL: an `https` origin (or loopback `http`)
/// plus an optional plain path.
pub fn normalize_release_url(input: &str) -> Result<String> {
    let scheme_end = input.find("://").map(|at| at + 3).unwrap_or(0);
    let (origin, path) = match input[scheme_end..].find('/') {
        Some(at) => input.split_at(scheme_end + at),
        None => (input, ""),
    };
    let origin = normalize_platform_url(origin).map_err(|_| {
        Error::local(
            "MATRIX_NODE_RELEASE_URL must be an https:// URL such as https://releases.matrix-os.com/node.",
        )
    })?;
    let path = path.trim_end_matches('/');
    let plain = path.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-'));
    if !plain || path.contains("..") || path.contains("//") {
        return Err(Error::local("MATRIX_NODE_RELEASE_URL has a path matrix-node does not accept."));
    }
    Ok(format!("{origin}{path}"))
}

/// Reads at most `left` bytes and fails, rather than quietly ending, when
/// the source holds more. A plain `take` would report a clean end of file
/// at the cap and let an oversized stream pass as complete.
pub(crate) struct Capped<R> {
    pub(crate) inner: R,
    pub(crate) left: u64,
}

impl<R: Read> Read for Capped<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.left == 0 {
            let mut probe = [0u8; 1];
            return match self.inner.read(&mut probe)? {
                0 => Ok(0),
                _ => Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "archive is larger than allowed",
                )),
            };
        }
        let want = buf.len().min(usize::try_from(self.left).unwrap_or(usize::MAX));
        let read = self.inner.read(&mut buf[..want])?;
        self.left -= read as u64;
        Ok(read)
    }
}

/// Pulls the single `matrix-node` file out of a `.tar.gz` stream into `dest`
/// (created new, `0755`). Every other entry is ignored and nothing is ever
/// written to a path taken from the archive.
pub fn extract_binary(archive: impl Read, dest: &Path) -> Result<()> {
    extract_named(archive, "matrix-node", dest)
}

/// The same for a single file called `name` at the top of the archive.
pub fn extract_named(archive: impl Read, name: &str, dest: &Path) -> Result<()> {
    extract_named_within(archive, name, dest, MAX_BINARY_BYTES)
}

/// The same with the largest size the file may have. Twice that is the
/// most the whole archive may unpack to.
pub fn extract_named_within(archive: impl Read, name: &str, dest: &Path, max_file_bytes: u64) -> Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let unusable =
        || Error::remote("The update archive is not a valid matrix-node package. Nothing was installed.");
    // Bound the total bytes decompressed, so a crafted archive cannot make
    // the node spin through gigabytes of padding.
    let decoder = Capped { inner: flate2::read::GzDecoder::new(archive), left: max_file_bytes * 2 };
    let mut tar = tar::Archive::new(decoder);
    let mut found = false;
    // The whole archive is read, so a truncated stream, a bad gzip trailer
    // or a second `matrix-node` member is caught even after the first one
    // unpacked cleanly. On any such fault the unpacked file is removed.
    let outcome = (|| -> Result<()> {
        for entry in tar.entries().map_err(|_| unusable())? {
            let mut entry = entry.map_err(|_| unusable())?;
            let named_like_binary =
                entry.path().is_ok_and(|path| path == Path::new(name) || path == Path::new(".").join(name));
            if !named_like_binary {
                continue;
            }
            let size = entry.size();
            if found || !entry.header().entry_type().is_file() || size == 0 || size > max_file_bytes {
                return Err(unusable());
            }
            let mut out = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o755)
                .open(dest)
                .map_err(|err| Error::io("create", dest, err))?;
            found = true;
            let copied = std::io::copy(&mut entry.by_ref().take(max_file_bytes), &mut out)
                .and_then(|copied| out.flush().map(|()| copied))
                .and_then(|copied| out.sync_all().map(|()| copied))
                .map_err(|err| Error::io("unpack", dest, err))?;
            if copied != size {
                return Err(unusable());
            }
        }
        Ok(())
    })();
    // tar stops at its end marker; read on to the end of the gzip stream so
    // its length and checksum trailer are verified too.
    let outcome = outcome.and_then(|()| {
        std::io::copy(&mut tar.into_inner(), &mut std::io::sink()).map(|_| ()).map_err(|_| unusable())
    });
    match outcome {
        Ok(()) if found => Ok(()),
        other => {
            if found {
                // Never leave a file from a faulty archive where it could be run.
                let _ = std::fs::remove_file(dest);
            }
            other.and(Err(unusable()))
        }
    }
}

/// How the running node relates to a service manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Running {
    No,
    /// Started by hand in a terminal: we cannot restart it for the owner.
    Unmanaged,
    Managed,
}

/// Restarting the node and judging its health, behind a trait so the
/// swap-and-rollback logic is tested without a real service.
pub trait ServiceControl {
    fn running(&mut self) -> Result<Running>;
    fn restart(&mut self) -> Result<()>;
    /// True once a node of `version` is up and reporting within `wait`.
    fn wait_healthy(&mut self, version: &str, wait: Duration) -> Result<bool>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Swapped {
    /// No node was running: the new binary is used on the next start.
    NotRunning,
    /// A node runs in a terminal and must be restarted by the owner.
    RestartByHand,
    Restarted,
    /// The new version did not come up, and the old binary is back in
    /// place. Carries the message for the owner.
    RolledBack(String),
}

fn replace(from: &Path, to: &Path) -> Result<()> {
    std::fs::rename(from, to).map_err(|err| Error::io("replace", to, err))
}

/// Swaps the staged binary in. Only once the new version has qualified does
/// the old one become `.matrix-node.prev`; until then it is held as a
/// separate recovery copy, so a failed attempt restores it and leaves the
/// existing rollback copy untouched.
pub fn swap_and_verify(
    paths: &NodePaths,
    version: &str,
    control: &mut dyn ServiceControl,
    wait: Duration,
) -> Result<Swapped> {
    let (binary, staged) = (paths.binary(), paths.staged_binary());
    let (previous, recover) = (paths.previous_binary(), paths.recovery_binary());
    let running = control.running()?;
    // Copy, not rename, so there is no moment without an installed binary.
    // The copy is created exclusively: a leftover or planted file at that
    // path is removed, never written through.
    fsutil::remove_file_if_exists(&recover)?;
    fsutil::copy_exclusive(&binary, &recover, 0o755)?;
    replace(&staged, &binary)?;
    let failure = match running {
        Running::No | Running::Unmanaged => None,
        Running::Managed => match control.restart().and_then(|()| control.wait_healthy(version, wait)) {
            Ok(true) => None,
            Ok(false) => Some(format!("did not come up healthy within {} s", wait.as_secs())),
            Err(err) => Some(format!("could not be restarted ({err})")),
        },
    };
    match failure {
        None => {
            replace(&recover, &previous)?;
            Ok(match running {
                Running::No => Swapped::NotRunning,
                Running::Unmanaged => Swapped::RestartByHand,
                Running::Managed => Swapped::Restarted,
            })
        }
        Some(reason) => {
            replace(&recover, &binary)?;
            let restored = control.restart();
            Ok(Swapped::RolledBack(format!(
                "matrix-node {version} {reason}, so the previous version was put back{}. Nothing else changed.",
                if restored.is_ok() { "" } else { ", but it needs `matrix-node start` to run again" }
            )))
        }
    }
}

/// A heartbeat acknowledged this recently shows the platform is reachable,
/// whatever the node's very last attempt did.
const RECENT_REPORT_MS: u64 = 10 * 60 * 1000;

/// The real [`ServiceControl`]: the installed service and the state file.
pub struct SystemControl<'a> {
    paths: &'a NodePaths,
    env: EnvLookup<'a>,
    manager: Manager,
    old_pid: Option<u32>,
    /// The new version must have a heartbeat acknowledged to count as healthy.
    must_report: bool,
}

impl<'a> SystemControl<'a> {
    /// `manager` is the one the install record names.
    pub fn new(paths: &'a NodePaths, env: EnvLookup<'a>, manager: Manager) -> Self {
        SystemControl { paths, env, manager, old_pid: None, must_report: true }
    }

    /// True when the platform this node is paired with answers at all.
    fn platform_answers(&self) -> bool {
        match crate::node::NodeRecord::load(self.paths) {
            Ok(Some(node)) => PlatformClient::new(&node.platform_url).answers("/"),
            // Unpaired or unreadable: the node cannot report whatever the
            // version, so reporting is not what decides health.
            _ => false,
        }
    }
}

impl ServiceControl for SystemControl<'_> {
    fn running(&mut self) -> Result<Running> {
        if !daemon::is_running(self.paths)? {
            // Between restart attempts no node holds the lock, but a live
            // supervisor will start the new binary any moment: that update
            // must still be restarted and checked, not waved through.
            let supervised = self.manager == Manager::Builtin && supervise::is_running(self.paths)?;
            return Ok(if supervised { Running::Managed } else { Running::No });
        }
        let state = RunState::read(self.paths)?;
        self.old_pid = state.as_ref().map(|state| state.pid);
        let now = daemon::unix_ms(std::time::SystemTime::now());
        let recently_acknowledged = state
            .and_then(|state| state.last_ok_unix_ms)
            .is_some_and(|at| now.saturating_sub(at) <= RECENT_REPORT_MS);
        // With no recent acknowledgment, ask the platform directly. Only if
        // it really cannot be reached is the new version excused from
        // proving it can report.
        self.must_report = recently_acknowledged || self.platform_answers();
        let managed = match self.manager {
            // The install record says a service manager owns the node.
            Manager::Systemd | Manager::Launchd => true,
            Manager::Builtin => supervise::is_running(self.paths)?,
        };
        Ok(if managed { Running::Managed } else { Running::Unmanaged })
    }

    fn restart(&mut self) -> Result<()> {
        let mut runner = SystemRunner;
        let mut service = ServiceEnv {
            paths: self.paths,
            env: self.env,
            uid: privilege::current_uid(),
            runner: &mut runner,
        };
        // A release that exits with success before it is healthy takes the
        // built-in supervisor down with it (that is how a node stops for
        // good). Nothing is left to ask for a restart, so start it again:
        // otherwise the restored version would stay offline.
        if self.manager == Manager::Builtin && !supervise::is_running(self.paths)? {
            return service::start(&mut service, self.manager);
        }
        service::restart(&mut service, self.manager)
    }

    fn wait_healthy(&mut self, version: &str, wait: Duration) -> Result<bool> {
        let deadline = Instant::now() + wait;
        loop {
            let up = daemon::is_running(self.paths)?
                && RunState::read(self.paths)?.is_some_and(|state| {
                    state.phase == Phase::Running
                        && state.version == version
                        && Some(state.pid) != self.old_pid
                        // A new version that starts but cannot report (bad
                        // signing, bad payload) is not healthy: the new
                        // process itself must have had a heartbeat
                        // acknowledged. Waived only when the platform cannot
                        // be reached at all, which is no reason to roll back.
                        && (!self.must_report || state.last_ok_at.is_some())
                });
            if up {
                return Ok(true);
            }
            if Instant::now() >= deadline {
                return Ok(false);
            }
            std::thread::sleep(HEALTH_POLL);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdateOptions {
    /// Switch to this channel and remember it.
    pub channel: Option<Channel>,
    pub wait: Duration,
}

pub(crate) fn release_base(env: EnvLookup<'_>) -> Result<String> {
    normalize_release_url(&env("MATRIX_NODE_RELEASE_URL").unwrap_or_else(|| DEFAULT_RELEASE_URL.to_string()))
}

fn fetch_text(client: &PlatformClient, path: &str) -> Result<Vec<u8>> {
    let reply = client.send(Method::Get, path, None, &[])?;
    if reply.status != 200 {
        return Err(Error::remote(format!(
            "The update server answered HTTP {} for {path}. Try again later.",
            reply.status
        )));
    }
    Ok(reply.body)
}

/// The newer of this copy's version and the installed one.
fn newest_version(own: &str, installed: &str) -> String {
    if Version::parse(installed) > Version::parse(own) {
        installed.to_string()
    } else {
        own.to_string()
    }
}

/// Runs the unpacked binary's own `self-check` and requires it to report
/// the version and target the manifest promised.
///
/// `allow_root` carries the caller's `--allow-root`: the new binary would
/// otherwise refuse to run in a root-only container and a good release
/// would be rejected.
fn self_check(unpacked: &Path, version: &str, allow_root: bool) -> Result<()> {
    let expected = format!("ok matrix-node {version} ({})", crate::TARGET);
    let mut command = Command::new(unpacked);
    command.arg("self-check");
    if allow_root {
        command.env("MATRIX_NODE_ALLOW_ROOT", "1");
    }
    match run_with_timeout(&mut command, SELF_CHECK_TIMEOUT) {
        Ok(output) if output.success && output.stdout.starts_with(&expected) => Ok(()),
        _ => Err(Error::remote(format!(
            "matrix-node {version} failed its self-check on this machine, so it was not installed. Nothing changed."
        ))),
    }
}

/// Scratch copy of the outgoing binary during a manual rollback.
const ROLLBACK_OUTGOING: &str = ".matrix-node.prev.tmp";

/// The install record, and proof that the binary at the installed path is
/// still the one it describes.
fn verified_install(paths: &NodePaths) -> Result<InstallRecord> {
    let not_installed = || {
        Error::local(format!(
            "matrix-node is not installed at {}. Run `matrix-node install` first.",
            paths.binary().display()
        ))
    };
    let record = InstallRecord::load(paths)?.ok_or_else(not_installed)?;
    if !fsutil::regular_file_exists(&paths.binary())? {
        return Err(not_installed());
    }
    // Staged, checked and swapped in this directory: nobody else may be
    // able to replace files in it meanwhile.
    fsutil::check_trusted_dir(&paths.bin_dir)?;
    let installed = fsutil::sha256_file(&paths.binary())?;
    // What the rollback slot held before any change now pending.
    let slot_before = (record.previous_sha256.clone(), record.previous_version.clone());
    let Some(mut record) = record.settled(&installed) else {
        return Err(Error::local(format!(
            "{} is not the binary matrix-node installed (it was changed or replaced), so it was left alone. \
             Run `matrix-node install` again, then retry.",
            paths.binary().display()
        )));
    };
    // The rollback slot is only ever written over if it holds a copy this
    // installation kept there. Anything else in it is the owner's.
    let found = sha_if_exists(&paths.previous_binary())?;
    if found != record.previous_sha256 {
        // An update or rollback cut short after the installed binary changed
        // leaves the slot one step behind: empty, or still holding the
        // earlier copy.
        let ours = found.is_none() || found == slot_before.0;
        if !ours {
            return Err(Error::local(format!(
                "{} exists and is not a copy matrix-node kept, so it was left alone. Move it away, then retry.",
                paths.previous_binary().display()
            )));
        }
        // Finish the move from the scratch copy that swap left behind, if
        // it is still there; otherwise record what the slot really holds.
        let scratch =
            [paths.recovery_binary(), paths.bin_dir.join(ROLLBACK_OUTGOING)].into_iter().find(|path| {
                record.previous_sha256.is_some()
                    && sha_if_exists(path).ok().flatten() == record.previous_sha256
            });
        match scratch {
            Some(scratch) => replace(&scratch, &paths.previous_binary())?,
            None => {
                record.previous_version = found.as_ref().and(slot_before.1);
                record.previous_sha256 = found;
            }
        }
        record.save(paths)?;
    }
    Ok(record)
}

fn sha_if_exists(path: &Path) -> Result<Option<String>> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => fsutil::sha256_file(path).map(Some),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(Error::io("inspect", path, err)),
    }
}

/// SHA-256 and length of an open file, read from its start.
fn hash_open_file(file: &mut std::fs::File, path: &Path) -> Result<(String, u64)> {
    use sha2::{Digest, Sha256};
    use std::io::Seek;
    file.rewind().map_err(|err| Error::io("read", path, err))?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        match file.read(&mut chunk).map_err(|err| Error::io("read", path, err))? {
            0 => break,
            read => {
                hasher.update(&chunk[..read]);
                total += read as u64;
            }
        }
    }
    file.rewind().map_err(|err| Error::io("read", path, err))?;
    Ok((hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect(), total))
}

/// Downloads, verifies, unpacks and self-checks the release inside the
/// private staging directory, then places the new binary beside the
/// installed one. Returns the new binary's SHA-256.
fn stage(
    paths: &NodePaths,
    client: &PlatformClient,
    channel: Channel,
    selected: &Selected,
    allow_root: bool,
) -> Result<String> {
    let (download, unpacked, staged) =
        (paths.download_file(), paths.unpacked_binary(), paths.staged_binary());
    let fetched =
        client.download(&format!("/{}/{}", channel.as_str(), selected.path), &download, MAX_ARCHIVE_BYTES)?;
    if fetched.status != 200 {
        return Err(Error::remote(format!(
            "The update server answered HTTP {} for matrix-node {}. Try again later.",
            fetched.status, selected.version
        )));
    }
    // One open handle from here on: the bytes that are hashed are the bytes
    // that are unpacked, whatever happens to the name meanwhile.
    let mut archive = std::fs::File::open(&download).map_err(|err| Error::io("open", &download, err))?;
    let (sha256, size) = hash_open_file(&mut archive, &download)?;
    if sha256 != selected.sha256 || size != selected.size {
        return Err(Error::remote(
            "The downloaded update does not match its signed checksum, so it was not installed. Nothing changed.",
        ));
    }
    extract_binary(&mut archive, &unpacked)?;
    self_check(&unpacked, &selected.version, allow_root)?;
    let new_sha = fsutil::sha256_file(&unpacked)?;
    fsutil::copy_exclusive(&unpacked, &staged, 0o755)?;
    if fsutil::sha256_file(&staged)? != new_sha {
        return Err(Error::local(format!(
            "{} changed while it was being put in place, so the update was stopped. Nothing changed.",
            staged.display()
        )));
    }
    Ok(new_sha)
}

pub fn update_command(ctx: &Context<'_, '_>, options: &UpdateOptions, out: &mut dyn Write) -> Result<()> {
    let key = release_key().ok_or_else(|| {
        Error::local(
            "This build of matrix-node carries no release key, so it cannot verify updates. \
             Install an official build from https://get.matrix-os.com to get updates.",
        )
    })?;
    let record = verified_install(&ctx.paths)?;
    // Compare against what is installed as well as this copy: an old
    // download left in ~/Downloads must not "update" a newer install down.
    let baseline = newest_version(crate::VERSION, &record.version);
    let channel = options.channel.unwrap_or(ctx.config.channel);
    let client = PlatformClient::with_timeout(&release_base(ctx.env)?, DOWNLOAD_TIMEOUT);
    let manifest_path = format!("/{}/manifest.json", channel.as_str());
    let manifest_bytes = fetch_text(&client, &manifest_path)?;
    let signature = fetch_text(&client, &format!("{manifest_path}.sig"))?;
    let manifest = verify_manifest(&manifest_bytes, &String::from_utf8_lossy(&signature), &key)?;

    let remember_channel = |ctx: &Context<'_, '_>| -> Result<()> {
        if channel == ctx.config.channel {
            return Ok(());
        }
        // Only the channel changes: an env override of the platform URL is
        // not written into the saved config.
        let saved = Config::load(&ctx.paths, &|_: &str| -> Option<String> { None })?;
        Config { channel, ..saved }.save(&ctx.paths)
    };

    let Some(selected) = select(&manifest, channel, crate::TARGET, &baseline)? else {
        remember_channel(ctx)?;
        return print(
            out,
            &format!("matrix-node {baseline} is the latest on the {} channel.\n", channel.as_str()),
        );
    };

    // First, and before any cleanup: this refuses a staging path that is a
    // symlink or someone else's, so nothing below ever follows one.
    fsutil::ensure_private_dir(&ctx.paths.staging_dir())?;
    let cleanup = |remove_dir: bool| {
        // Scratch files of this update, inside our own real directory only.
        if fsutil::is_real_dir(&ctx.paths.staging_dir()) {
            for scratch in [ctx.paths.download_file(), ctx.paths.unpacked_binary()] {
                let _ = fsutil::remove_file_if_exists(&scratch);
            }
            if remove_dir {
                let _ = std::fs::remove_dir(ctx.paths.staging_dir());
            }
        }
        let _ = fsutil::remove_file_if_exists(&ctx.paths.staged_binary());
    };
    cleanup(false);
    let allow_root = (ctx.env)("MATRIX_NODE_ALLOW_ROOT").as_deref() == Some("1");
    let result = stage(&ctx.paths, &client, channel, &selected, allow_root).and_then(|new_sha| {
        // Written before any file moves: if the final save below fails, or
        // the machine dies mid-swap, the record still accounts for whichever
        // binary ends up installed.
        InstallRecord {
            pending_sha256: Some(new_sha.clone()),
            pending_version: Some(selected.version.clone()),
            ..record.clone()
        }
        .save(&ctx.paths)?;
        let mut control = SystemControl::new(&ctx.paths, ctx.env, record.manager);
        swap_and_verify(&ctx.paths, &selected.version, &mut control, options.wait)
            .map(|swapped| (swapped, new_sha))
    });
    cleanup(true);
    let (swapped, new_sha) = match result {
        Ok((Swapped::RolledBack(message), _)) => {
            ctx.logger.error("node_update_rolled_back", &[("version", json!(selected.version))]);
            return Err(Error::local(message));
        }
        Ok(done) => done,
        Err(err) => {
            // Nothing was swapped: this is a failed attempt, not a rollback.
            ctx.logger.error(
                "node_update_failed",
                &[("version", json!(selected.version)), ("error", json!(err.to_string()))],
            );
            return Err(err);
        }
    };
    // Best effort from here: the pending record already covers the new
    // binary, and the next command settles it if this write is lost.
    let settled = InstallRecord {
        pending_sha256: Some(new_sha.clone()),
        pending_version: Some(selected.version.clone()),
        ..record.clone()
    }
    .settled(&new_sha);
    if let Some(Err(err)) = settled.map(|settled| settled.save(&ctx.paths)) {
        ctx.logger.warn("install_record_not_saved", &[("error", json!(err.to_string()))]);
    }
    remember_channel(ctx)?;
    ctx.logger.info("node_updated", &[("from", json!(record.version)), ("to", json!(selected.version))]);
    let tail = match swapped {
        Swapped::Restarted => "It restarted and is running.",
        Swapped::NotRunning => "It will be used the next time matrix-node starts.",
        _ => "Restart the matrix-node running in your terminal to use it.",
    };
    print(
        out,
        &format!(
            "Updated matrix-node {} to {}. {tail}\nTo go back, run `matrix-node rollback`.\n",
            record.version, selected.version
        ),
    )
}

/// `matrix-node rollback`: puts the previous binary back (and keeps the
/// current one as the new "previous", so a rollback can itself be undone).
pub fn rollback_command(ctx: &Context<'_, '_>, out: &mut dyn Write) -> Result<()> {
    let (binary, previous) = (ctx.paths.binary(), ctx.paths.previous_binary());
    let nothing = || Error::local("There is no previous matrix-node version on this machine to go back to.");
    if InstallRecord::load(&ctx.paths)?.is_none() {
        return Err(nothing());
    }
    // First, because it also finishes an update that was cut short before
    // the rollback copy reached its slot, and proves the copy on disk is
    // the one the record names.
    let record = verified_install(&ctx.paths)?;
    if !fsutil::regular_file_exists(&previous)? {
        return Err(nothing());
    }
    let (Some(previous_sha256), Some(previous_version)) =
        (record.previous_sha256.clone(), record.previous_version.clone())
    else {
        return Err(nothing());
    };
    let mut control = SystemControl::new(&ctx.paths, ctx.env, record.manager);
    let running = control.running()?;
    let pending = InstallRecord {
        pending_sha256: Some(previous_sha256.clone()),
        pending_version: Some(previous_version.clone()),
        ..record.clone()
    };
    pending.save(&ctx.paths)?;
    // Stage copies of both, then replace each path atomically, so the
    // installed path always holds a whole binary even if this is interrupted.
    let incoming: PathBuf = ctx.paths.bin_dir.join(".matrix-node.rollback.tmp");
    let outgoing: PathBuf = ctx.paths.bin_dir.join(ROLLBACK_OUTGOING);
    for scratch in [&incoming, &outgoing] {
        fsutil::remove_file_if_exists(scratch)?;
    }
    fsutil::copy_exclusive(&previous, &incoming, 0o755)?;
    fsutil::copy_exclusive(&binary, &outgoing, 0o755)?;
    replace(&incoming, &binary)?;
    replace(&outgoing, &previous)?;
    if let Some(Err(err)) = pending.settled(&previous_sha256).map(|settled| settled.save(&ctx.paths)) {
        ctx.logger.warn("install_record_not_saved", &[("error", json!(err.to_string()))]);
    }
    let tail = match running {
        Running::No => "It will be used the next time matrix-node starts.",
        Running::Unmanaged => "Restart the matrix-node running in your terminal to use it.",
        Running::Managed => {
            control.restart()?;
            "The service was restarted."
        }
    };
    ctx.logger.info("node_rolled_back", &[("to", json!(previous_version))]);
    print(out, &format!("Went back to matrix-node {previous_version}. {tail}\n"))
}

// The dev release key these tests sign with exists in debug builds only.
#[cfg(test)]
#[cfg(debug_assertions)]
mod tests;
