//! `matrix-node install | uninstall | start | stop`: putting the binary in
//! place and keeping it running as the owner's own service, with no root.
//!
//! What install puts on the machine is written down in an install record
//! (`~/.config/matrix-node/install.json`) with a SHA-256 of each file.
//! Every later command decides what is matrix-node's from that record and
//! the file's hash: never from a file's name, and never by running it.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::cli::{print, Context};
use crate::error::{Error, Result};
use crate::fsutil;
use crate::node::NodeRecord;
use crate::paths::NodePaths;
use crate::service::{self, Manager, ServiceEnv, SystemRunner};
use crate::version::Version;
use crate::{daemon, privilege, supervise};

const MAX_RECORD_BYTES: u64 = 16 * 1024;
const STOP_WAIT: Duration = Duration::from_secs(25);

/// What this installation put on the machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallRecord {
    pub manager: Manager,
    /// SHA-256 of the installed binary, and the version it is.
    pub binary_sha256: String,
    pub version: String,
    /// The binary kept for rollback (`.matrix-node.prev`), if any.
    pub previous_sha256: Option<String>,
    pub previous_version: Option<String>,
    /// The unit file or plist install wrote, with its SHA-256.
    pub service_file: Option<PathBuf>,
    pub service_sha256: Option<String>,
    /// A binary an update or rollback is about to put in place. It is
    /// written here before the files move, so whichever of the two binaries
    /// a crash or a failed write leaves installed, this record knows it.
    #[serde(default)]
    pub pending_sha256: Option<String>,
    #[serde(default)]
    pub pending_version: Option<String>,
    /// The state directory the service was installed with. The service
    /// keeps using it whatever a later shell's environment says, so every
    /// command about the installed node uses it too.
    #[serde(default)]
    pub state_dir: Option<PathBuf>,
    /// The herdr-core binary this installation fetched, if it did.
    #[serde(default)]
    pub herdr_core: Option<crate::herdr::CoreRecord>,
}

/// `paths` with the state directory of the installed service, if there is
/// one. Without it, a shell that resolves another state directory would
/// look for the running node's state, log and scratch files where the
/// service never writes them (and an update would never see it healthy).
pub fn with_installed_state_dir(mut paths: NodePaths) -> NodePaths {
    // A missing or unreadable record changes nothing here; the command
    // that needs the record reports that itself.
    if let Ok(Some(InstallRecord { state_dir: Some(state_dir), .. })) = InstallRecord::load(&paths) {
        paths.state_dir = state_dir;
    }
    paths
}

impl InstallRecord {
    /// Brings the record in line with the binary that is really installed
    /// (`installed_sha256`), completing or dropping a pending change.
    /// `None` when that binary is not one this record knows.
    pub fn settled(mut self, installed_sha256: &str) -> Option<InstallRecord> {
        if self.pending_sha256.as_deref() == Some(installed_sha256) && self.binary_sha256 != installed_sha256
        {
            // The change went through: what was installed is now the
            // rollback copy.
            self.previous_sha256 = Some(std::mem::take(&mut self.binary_sha256));
            self.previous_version = Some(std::mem::take(&mut self.version));
            self.binary_sha256 = self.pending_sha256.take()?;
            self.version = self.pending_version.take()?;
            return Some(self);
        }
        if self.binary_sha256 != installed_sha256 {
            return None;
        }
        self.pending_sha256 = None;
        self.pending_version = None;
        Some(self)
    }

    pub fn load(paths: &NodePaths) -> Result<Option<InstallRecord>> {
        let file = paths.install_record_file();
        let Some(bytes) = fsutil::read_private_file(&file, MAX_RECORD_BYTES)? else {
            return Ok(None);
        };
        serde_json::from_slice(&bytes).map(Some).map_err(|_| {
            Error::local(format!(
                "{} is damaged, so matrix-node cannot tell which files it installed. Nothing was changed. \
                 Delete that file and run `matrix-node install` again to repair it.",
                file.display()
            ))
        })
    }

    pub fn save(&self, paths: &NodePaths) -> Result<()> {
        fsutil::ensure_private_dir(&paths.config_dir)?;
        let mut bytes = serde_json::to_vec_pretty(self)
            .map_err(|err| Error::local(format!("Could not encode the install record: {err}")))?;
        bytes.push(b'\n');
        fsutil::write_private_atomic(&paths.install_record_file(), &bytes)
    }

    /// True when `sha256` is a binary this installation put in place.
    pub fn owns_binary(&self, sha256: &str) -> bool {
        self.binary_sha256 == sha256
            || self.previous_sha256.as_deref() == Some(sha256)
            || self.pending_sha256.as_deref() == Some(sha256)
    }
}

fn sha_if_present(path: &Path) -> Result<Option<String>> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => fsutil::sha256_file(path).map(Some),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(Error::io("inspect", path, err)),
    }
}

/// Puts this executable at `~/.local/bin/matrix-node` when that is safe, and
/// returns the hash and version of what is installed there afterwards.
fn place_binary(ctx: &Context<'_, '_>, record: Option<&InstallRecord>) -> Result<(String, String)> {
    let destination = ctx.paths.binary();
    let current = std::env::current_exe()
        .and_then(|path| path.canonicalize())
        .map_err(|err| Error::local(format!("Could not find the running matrix-node binary: {err}")))?;
    let own_sha = fsutil::sha256_file(&current)?;
    // `~/.local/bin` is shared with the owner's other tools: create it if
    // missing (writable by the owner only), but never change the
    // permissions of one that exists.
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o755)
            .create(&ctx.paths.bin_dir)
            .map_err(|err| Error::io("create", &ctx.paths.bin_dir, err))?;
    }
    fsutil::check_trusted_dir(&ctx.paths.bin_dir)?;

    if let Some(installed_sha) = sha_if_present(&destination)? {
        if installed_sha == own_sha {
            return Ok((own_sha, crate::VERSION.to_string()));
        }
        // Something else is at that path. It may only be replaced if this
        // installation put it there.
        let Some(record) = record.filter(|record| record.owns_binary(&installed_sha)) else {
            return Err(Error::local(format!(
                "{} already exists and was not installed by matrix-node, so it was left alone. \
                 Move it away, then run `matrix-node install` again.",
                destination.display()
            )));
        };
        // An older copy must not replace a newer install.
        if installed_sha == record.binary_sha256
            && Version::parse(&record.version) > Version::parse(crate::VERSION)
        {
            return Ok((installed_sha, record.version.clone()));
        }
    }
    let staging = ctx.paths.bin_dir.join(format!(".matrix-node.install.{}", std::process::id()));
    fsutil::remove_file_if_exists(&staging)?;
    let copied = fsutil::copy_exclusive(&current, &staging, 0o755).and_then(|()| {
        std::fs::rename(&staging, &destination).map_err(|err| Error::io("replace", &destination, err))
    });
    if let Err(err) = copied {
        // Leave nothing half-installed behind; the original error is what matters.
        let _ = fsutil::remove_file_if_exists(&staging);
        return Err(err);
    }
    Ok((own_sha, crate::VERSION.to_string()))
}

/// The service file a manager uses, if it uses one.
fn service_file(ctx: &Context<'_, '_>, manager: Manager) -> Result<Option<PathBuf>> {
    match manager {
        Manager::Systemd => service::systemd_unit_path(ctx.env).map(Some),
        Manager::Launchd => service::launchd_plist_path(ctx.env).map(Some),
        Manager::Builtin => Ok(None),
    }
}

/// Refuses to write over a unit file or plist that this installation did
/// not write (someone else's, or one the owner has since edited).
fn check_service_file_is_ours(file: Option<&Path>, record: Option<&InstallRecord>) -> Result<()> {
    let Some(file) = file else {
        return Ok(());
    };
    let Some(existing) = sha_if_present(file)? else {
        return Ok(());
    };
    if record.is_some_and(|record| record.service_sha256.as_deref() == Some(existing.as_str())) {
        return Ok(());
    }
    Err(Error::local(format!(
        "{} already exists and was not written by this matrix-node installation (or was edited since), so it \
         was left alone. Move it away, then try again.",
        file.display()
    )))
}

fn on_path(env: crate::env::EnvLookup<'_>, dir: &Path) -> bool {
    env("PATH").is_some_and(|path| std::env::split_paths(&path).any(|entry| entry == dir))
}

pub fn install(ctx: &Context<'_, '_>, out: &mut dyn Write) -> Result<()> {
    let node = NodeRecord::load(&ctx.paths)?.ok_or_else(|| {
        Error::local("Pair this machine first with `matrix-node pair`, then run `matrix-node install`.")
    })?;
    // Settle the record against what is really installed first: an update
    // whose final record write was lost left a pending entry, and carrying
    // the unsettled fields forward would disown the real rollback copy.
    let record = match (InstallRecord::load(&ctx.paths)?, sha_if_present(&ctx.paths.binary())?) {
        (Some(record), Some(installed)) => Some(record.clone().settled(&installed).unwrap_or(record)),
        (record, _) => record,
    };
    let mut runner = SystemRunner;
    let manager = match &record {
        Some(record) => record.manager,
        None => service::detect(ctx.env, std::env::consts::OS, &mut runner)?,
    };
    if record.is_none() && daemon::is_running(&ctx.paths)? {
        return Err(Error::local(
            "matrix-node is already running in a terminal. Stop it there (Ctrl-C), then run `matrix-node install`.",
        ));
    }
    let service_file = service_file(ctx, manager)?;
    check_service_file_is_ours(service_file.as_deref(), record.as_ref())?;
    let (binary_sha256, version) = place_binary(ctx, record.as_ref())?;
    // Record the binary before touching the service manager, so a failure
    // from here on still leaves a record of what was installed.
    let mut installed = InstallRecord {
        manager,
        binary_sha256,
        version,
        previous_sha256: record.as_ref().and_then(|record| record.previous_sha256.clone()),
        previous_version: record.as_ref().and_then(|record| record.previous_version.clone()),
        // Kept until the rewritten file is recorded below: an install cut
        // short here must still own the unit or plist that is on disk.
        service_file: record.as_ref().and_then(|record| record.service_file.clone()),
        service_sha256: record.as_ref().and_then(|record| record.service_sha256.clone()),
        pending_sha256: None,
        pending_version: None,
        state_dir: Some(ctx.paths.state_dir.clone()),
        herdr_core: record.as_ref().and_then(|record| record.herdr_core.clone()),
    };
    installed.save(&ctx.paths)?;
    // Before the service starts, so the node finds its terminal engine. A
    // machine herdr-core cannot be fetched for still becomes a node.
    let (herdr_core, herdr_note) = crate::herdr::install(ctx.env, installed.herdr_core.as_ref());
    if herdr_core != installed.herdr_core {
        installed.herdr_core = herdr_core;
        installed.save(&ctx.paths)?;
    }
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    let outcome = service::install(&mut service, manager);
    // Whether or not the manager accepted it, the file is now ours.
    if let Some(file) = &service_file {
        if let Some(sha256) = sha_if_present(file)? {
            installed.service_file = Some(file.clone());
            installed.service_sha256 = Some(sha256);
            installed.save(&ctx.paths)?;
        }
    }
    let notes = outcome?;
    // An already running service keeps the old binary in memory: systemd's
    // `enable --now` and the supervisor's `start` both leave it alone. A
    // launchd install has just booted the agent out and in again.
    let replaced = record.as_ref().is_some_and(|record| record.binary_sha256 != installed.binary_sha256);
    if replaced && manager != Manager::Launchd && daemon::is_running(&ctx.paths)? {
        service::restart(&mut service, manager)?;
    }

    let mut text = format!(
        "Installed. \"{}\" now runs as {} from {}.\n",
        node.display_name,
        manager.describe(),
        ctx.paths.binary().display()
    );
    for note in notes.into_iter().chain(herdr_note) {
        text.push_str(&format!("Note: {note}\n"));
    }
    if !on_path(ctx.env, &ctx.paths.bin_dir) {
        text.push_str(&format!(
            "Note: {dir} is not on your PATH. Add it with: export PATH=\"{dir}:$PATH\"\n",
            dir = ctx.paths.bin_dir.display()
        ));
    }
    text.push_str("Check it any time with `matrix-node health`.\n");
    print(out, &text)
}

fn installed_record(ctx: &Context<'_, '_>) -> Result<InstallRecord> {
    InstallRecord::load(&ctx.paths)?
        .ok_or_else(|| Error::local("matrix-node is not installed yet. Run `matrix-node install`."))
}

pub fn start(ctx: &Context<'_, '_>, out: &mut dyn Write) -> Result<()> {
    let record = installed_record(ctx)?;
    if daemon::is_running(&ctx.paths)? {
        return print(out, "matrix-node is already running.\n");
    }
    let mut runner = SystemRunner;
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    service::start(&mut service, record.manager)?;
    print(out, "Started matrix-node.\n")
}

/// Stops the installed service and waits until the node is really gone.
fn stop_service(ctx: &Context<'_, '_>, manager: Manager) -> Result<()> {
    let mut runner = SystemRunner;
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    service::stop(&mut service, manager)?;
    let deadline = Instant::now() + STOP_WAIT;
    while daemon::is_running(&ctx.paths)? && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

pub fn stop(ctx: &Context<'_, '_>, out: &mut dyn Write) -> Result<()> {
    if let Some(record) = InstallRecord::load(&ctx.paths)? {
        stop_service(ctx, record.manager)?;
    }
    if daemon::is_running(&ctx.paths)? {
        return Err(Error::local(
            "matrix-node is still running, started by hand in a terminal. Stop it there (Ctrl-C).",
        ));
    }
    print(out, "Stopped matrix-node. Start it again with `matrix-node start`.\n")
}

/// Makes sure no node is running before its pairing is removed. A running
/// node keeps its key in memory and would go on reporting, and could write
/// the pairing file back after it was deleted.
///
/// Returns the node's own run lock, which the caller holds until the
/// pairing is gone: a node that starts meanwhile waits behind it and then
/// finds no pairing, instead of slipping in with credentials it read early.
pub fn stop_before_disconnect(ctx: &Context<'_, '_>) -> Result<daemon::RunLock> {
    // Stop the service whether or not a node is up this instant: between
    // restarts none holds the lock, and the service manager or supervisor
    // would start another one in the middle of the disconnect.
    if let Some(record) = InstallRecord::load(&ctx.paths)? {
        stop_service(ctx, record.manager)?;
    }
    daemon::try_lock(&ctx.paths)?.ok_or_else(|| {
        Error::local("matrix-node is running in a terminal. Stop it there (Ctrl-C), then disconnect again.")
    })
}

/// The node's log files, which only the built-in supervisor writes.
const LOG_FILES: [&str; 2] = ["node.log", "node.log.1"];
/// Scratch files an update or install leaves beside the binary. The
/// `.matrix-node.` prefix is matrix-node's own.
const SCRATCH_BINARY_FILES: [&str; 4] =
    [".matrix-node.new", ".matrix-node.recover", ".matrix-node.prev.tmp", ".matrix-node.rollback.tmp"];

pub fn uninstall(ctx: &Context<'_, '_>, keep_pairing: bool, out: &mut dyn Write) -> Result<()> {
    let node = NodeRecord::load(&ctx.paths)?;
    if let (Some(node), false) = (&node, keep_pairing) {
        return Err(Error::local(format!(
            "This machine is still paired as \"{}\". Run `matrix-node disconnect --yes` first so it also leaves \
             your Matrix, or pass --keep-pairing to keep the pairing for a reinstall.",
            node.display_name
        )));
    }
    let Some(record) = InstallRecord::load(&ctx.paths)? else {
        // No record means install never ran here (or was already undone).
        // The optional computer runtime and Tailscale each have their own records.
        let mut text = String::new();
        let computer = crate::computer::profile::uninstall(&ctx.paths)?;
        if let Some(notes) = &computer {
            text.push_str("Cleared the computer runtime setup. Saved Chats remain on disk.\n");
            for note in notes {
                text.push_str(&format!("{note}\n"));
            }
        }
        let had_tailscale = crate::tailscale::bundle::Bundle::load(&ctx.paths).is_some();
        for note in crate::tailscale::bundle::uninstall(&ctx.paths)? {
            text.push_str(&format!("{note}\n"));
        }
        text.push_str(if had_tailscale {
            "Removed the Tailscale that matrix-node had downloaded. matrix-node itself is not installed here.\n"
        } else if computer.is_some() {
            "The matrix-node service and binary were already absent.\n"
        } else {
            "matrix-node is not installed on this machine, so nothing was removed.\n"
        });
        return print(out, &text);
    };
    // The unit file or plist is removed only if it is still the one install
    // wrote. An edited one is the owner's now.
    if let (Some(file), Some(expected)) = (&record.service_file, &record.service_sha256) {
        if sha_if_present(file)?.is_some_and(|current| &current != expected) {
            return Err(Error::local(format!(
                "{} was changed after matrix-node installed it, so nothing was removed. Restore or delete it, \
                 then run uninstall again.",
                file.display()
            )));
        }
    }
    let mut runner = SystemRunner;
    let mut service =
        ServiceEnv { paths: &ctx.paths, env: ctx.env, uid: privilege::current_uid(), runner: &mut runner };
    service::uninstall(&mut service, record.manager, record.service_file.as_deref())?;
    // A supervisor may be running even where a service manager now exists
    // (it was started before systemd was enabled, say).
    supervise::stop(&ctx.paths)?;
    if daemon::is_running(&ctx.paths)? {
        return Err(Error::local(
            "matrix-node is still running in a terminal. Stop it there (Ctrl-C), then run uninstall again.",
        ));
    }

    let mut text =
        "Uninstalled matrix-node. Your files, projects and transcripts were not touched.\n".to_string();
    if let Some(notes) = crate::computer::profile::uninstall(&ctx.paths)? {
        for note in notes {
            text.push_str(&format!("{note}\n"));
        }
    }
    for file in [ctx.paths.binary(), ctx.paths.previous_binary()] {
        match sha_if_present(&file)? {
            Some(sha256) if record.owns_binary(&sha256) => fsutil::remove_file_if_exists(&file)?,
            Some(_) => text.push_str(&format!(
                "{} was not installed by matrix-node, so it was left in place.\n",
                file.display()
            )),
            None => {}
        }
    }
    for name in SCRATCH_BINARY_FILES {
        fsutil::remove_file_if_exists(&ctx.paths.bin_dir.join(name))?;
    }
    for note in crate::tailscale::bundle::uninstall(&ctx.paths)? {
        text.push_str(&format!("{note}\n"));
    }
    if let Some(core) = &record.herdr_core {
        // Terminals are the owner's running work: a core that is up is not
        // stopped here. Removing its file does not disturb it.
        let core_paths = crate::herdr::CorePaths::resolve(&ctx.paths, ctx.env, Some(&core.file))?;
        if matches!(
            crate::herdr::inspect(&core_paths, &core.version),
            Ok(crate::herdr::CoreState::Running { .. } | crate::herdr::CoreState::OtherVersion { .. })
        ) {
            text.push_str(
                "herdr-core is still running your terminals. They keep running until they end; nothing \
                 restarts it after that.\n",
            );
        }
        if let Some(note) = crate::herdr::uninstall(core)? {
            text.push_str(&format!("{note}\n"));
        }
    }
    // A name alone does not make a file ours. `state.json` is removed only
    // if it is a state file this program wrote; the supervisor's files only
    // if its lock shows the supervisor ran in this directory.
    if daemon::RunState::read(&ctx.paths)?.is_some() {
        fsutil::remove_file_if_exists(&ctx.paths.state_file())?;
    }
    if fsutil::regular_file_exists(&ctx.paths.supervisor_lock_file())? {
        for name in LOG_FILES {
            fsutil::remove_file_if_exists(&ctx.paths.state_dir.join(name))?;
        }
        fsutil::remove_file_if_exists(&ctx.paths.stop_request_file())?;
        fsutil::remove_file_if_exists(&ctx.paths.restart_request_file())?;
        // Last, so an interrupted uninstall can still tell they are ours.
        fsutil::remove_file_if_exists(&ctx.paths.supervisor_lock_file())?;
    }
    // Only inside our own real staging directory: a symlink at that path
    // (to some other directory of the owner's) is never followed.
    if fsutil::is_real_dir(&ctx.paths.staging_dir()) {
        for scratch in [ctx.paths.download_file(), ctx.paths.unpacked_binary()] {
            fsutil::remove_file_if_exists(&scratch)?;
        }
        let _ = std::fs::remove_dir(ctx.paths.staging_dir());
    }
    // Only removes the directory if nothing else lives there.
    let _ = std::fs::remove_dir(&ctx.paths.state_dir);
    // Last, so a failure above leaves the record for the next attempt.
    fsutil::remove_file_if_exists(&ctx.paths.install_record_file())?;

    if let Some(node) = node {
        text.push_str(&format!(
            "The pairing for \"{}\" was kept in {}. Reinstall and run `matrix-node install` to bring it back.\n",
            node.display_name,
            ctx.paths.config_dir.display()
        ));
    }
    print(out, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(root: &Path) -> NodePaths {
        NodePaths {
            config_dir: root.join("config"),
            state_dir: root.join("state"),
            bin_dir: root.join("bin"),
        }
    }

    fn record() -> InstallRecord {
        InstallRecord {
            manager: Manager::Builtin,
            binary_sha256: "a".repeat(64),
            version: "0.1.0".into(),
            previous_sha256: Some("b".repeat(64)),
            previous_version: Some("0.0.9".into()),
            service_file: None,
            service_sha256: None,
            pending_sha256: None,
            pending_version: None,
            state_dir: None,
            herdr_core: None,
        }
    }

    #[test]
    fn a_pending_change_settles_to_whichever_binary_is_really_installed() {
        let pending = InstallRecord {
            pending_sha256: Some("c".repeat(64)),
            pending_version: Some("0.2.0".into()),
            ..record()
        };
        // The swap happened: the new binary is current, the old one is the
        // rollback copy.
        let done = pending.clone().settled(&"c".repeat(64)).unwrap();
        assert_eq!((done.binary_sha256.as_str(), done.version.as_str()), ("c".repeat(64).as_str(), "0.2.0"));
        assert_eq!(done.previous_sha256, Some("a".repeat(64)));
        assert_eq!(done.previous_version.as_deref(), Some("0.1.0"));
        assert_eq!(done.pending_sha256, None);
        // The swap did not happen (or was rolled back): nothing changes.
        assert_eq!(pending.clone().settled(&"a".repeat(64)).unwrap(), record());
        // Some other binary is installed: not ours.
        assert_eq!(pending.settled(&"d".repeat(64)), None);
        assert_eq!(record().settled(&"b".repeat(64)), None, "the rollback copy is not the installed binary");
    }

    #[test]
    fn the_record_round_trips_and_a_damaged_one_is_an_error_not_a_guess() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert_eq!(InstallRecord::load(&paths).unwrap(), None);
        record().save(&paths).unwrap();
        assert_eq!(InstallRecord::load(&paths).unwrap(), Some(record()));
        let text = std::fs::read_to_string(paths.install_record_file()).unwrap();
        assert!(text.contains("\"manager\": \"builtin\""), "{text}");
        std::fs::write(paths.install_record_file(), "{").unwrap();
        assert!(InstallRecord::load(&paths).unwrap_err().to_string().contains("Nothing was changed"));
    }

    #[test]
    fn ownership_is_by_recorded_hash_only() {
        let record = record();
        assert!(record.owns_binary(&"a".repeat(64)));
        assert!(record.owns_binary(&"b".repeat(64)));
        assert!(!record.owns_binary(&"c".repeat(64)));
    }

    #[test]
    fn a_service_file_is_only_ours_if_its_hash_is_recorded() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("matrix-node.service");
        check_service_file_is_ours(Some(&file), None).unwrap();
        check_service_file_is_ours(None, None).unwrap();
        std::fs::write(&file, "[Unit]\nDescription=someone else's\n").unwrap();
        let message = check_service_file_is_ours(Some(&file), None).unwrap_err().to_string();
        assert!(message.contains("was left alone"), "{message}");
        let ours = InstallRecord {
            service_file: Some(file.clone()),
            service_sha256: Some(fsutil::sha256_file(&file).unwrap()),
            ..record()
        };
        check_service_file_is_ours(Some(&file), Some(&ours)).unwrap();
        std::fs::write(&file, "[Unit]\nDescription=edited by the owner\n").unwrap();
        assert!(check_service_file_is_ours(Some(&file), Some(&ours)).is_err());
    }
}
