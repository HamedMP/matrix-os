//! The built-in supervisor for machines with no user service manager. It
//! keeps one `matrix-node run` alive, restarts it if it crashes, and takes
//! stop and restart requests through files, so nothing ever signals a
//! process id that might have been reused.

use std::fs::OpenOptions;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::error::{Error, Result, EXIT_REVOKED};
use crate::fsutil;
use crate::paths::NodePaths;

const POLL: Duration = Duration::from_millis(200);
const START_TIMEOUT: Duration = Duration::from_secs(10);
const STOP_TIMEOUT: Duration = Duration::from_secs(25);
/// Longer than one platform call (10 s), so a node that is mid-heartbeat
/// still gets to finish and record that it stopped.
// A Linux computer runtime can finish an in-flight owner-drain slice, then
// spend up to 11 seconds draining for shutdown and 5 seconds reaping the gateway.
const CHILD_STOP_GRACE: Duration = Duration::from_secs(20);
const MAX_RESTART_DELAY: Duration = Duration::from_secs(60);
/// A child that stayed up this long counts as healthy: the delay resets.
const HEALTHY_RUN: Duration = Duration::from_secs(60);
const MAX_LOG_BYTES: u64 = 1024 * 1024;

/// True when a supervisor holds its lock.
pub fn is_running(paths: &NodePaths) -> Result<bool> {
    fsutil::is_flocked(&paths.supervisor_lock_file())
}

fn wait_for(timeout: Duration, mut done: impl FnMut() -> Result<bool>) -> Result<bool> {
    let deadline = Instant::now() + timeout;
    loop {
        if done()? {
            return Ok(true);
        }
        if Instant::now() >= deadline {
            return Ok(false);
        }
        std::thread::sleep(POLL);
    }
}

/// Starts the supervisor in the background, detached from this terminal.
/// Starting one that is already running is success.
///
/// `allow_root` carries the caller's `--allow-root` to the supervisor and,
/// through it, to the node.
pub fn start(paths: &NodePaths, allow_root: bool) -> Result<()> {
    fsutil::ensure_private_dir(&paths.config_dir)?;
    fsutil::ensure_private_dir(&paths.state_dir)?;
    if is_running(paths)? {
        return Ok(());
    }
    // A request left over from an earlier stop must not stop the new one.
    fsutil::remove_file_if_exists(&paths.stop_request_file())?;
    fsutil::remove_file_if_exists(&paths.restart_request_file())?;
    let binary = paths.binary();
    let mut command = Command::new(&binary);
    command.arg("supervise").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    if allow_root {
        command.env("MATRIX_NODE_ALLOW_ROOT", "1");
    }
    // SAFETY: setsid is async-signal-safe and touches no memory; it only
    // moves the child into its own session so closing this terminal does
    // not take the supervisor down with it.
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(|err| Error::io("start", &binary, err))?;
    let started = wait_for(START_TIMEOUT, || {
        if let Some(status) = child.try_wait().map_err(|err| Error::io("watch", &binary, err))? {
            // The platform can answer "removed" before we even look.
            if status.code() == Some(i32::from(EXIT_REVOKED)) {
                return Err(Error::Revoked(crate::daemon::REVOKED_MESSAGE.to_string()));
            }
            return Err(Error::local(format!(
                "matrix-node could not stay running in the background. See {}.",
                paths.log_file().display()
            )));
        }
        is_running(paths)
    })?;
    if started {
        Ok(())
    } else {
        Err(Error::local("matrix-node did not start in the background in time."))
    }
}

/// Asks the supervisor to stop its node and exit, and waits for it.
/// Stopping when nothing runs is success.
pub fn stop(paths: &NodePaths) -> Result<()> {
    if !is_running(paths)? {
        return Ok(());
    }
    fsutil::write_private_atomic(&paths.stop_request_file(), b"stop\n")?;
    if wait_for(STOP_TIMEOUT, || Ok(!is_running(paths)?))? {
        Ok(())
    } else {
        Err(Error::local("matrix-node did not stop in time. Try `matrix-node stop` again."))
    }
}

/// Asks the supervisor to restart its node (after an update).
pub fn request_restart(paths: &NodePaths) -> Result<()> {
    if !is_running(paths)? {
        return Err(Error::local(
            "matrix-node is not running in the background. Start it with `matrix-node start`.",
        ));
    }
    fsutil::write_private_atomic(&paths.restart_request_file(), b"restart\n")
}

fn take_request(path: &Path) -> bool {
    // Removing is what consumes the request, so one request acts once.
    matches!(fsutil::regular_file_exists(path), Ok(true)) && fsutil::remove_file_if_exists(path).is_ok()
}

fn open_log(paths: &NodePaths) -> Result<std::fs::File> {
    let path = paths.log_file();
    if std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file() && meta.len() > MAX_LOG_BYTES) {
        let previous = paths.state_dir.join("node.log.1");
        std::fs::rename(&path, &previous).map_err(|err| Error::io("rotate", &path, err))?;
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&path)
        .map_err(|err| Error::io("open", &path, err))
}

/// Keeps a long-running node's log bounded. The node appends to the file,
/// so it can be cut back under it: the tail is kept as `node.log.1` and the
/// live file starts again from empty. A failure here only means the log
/// grows a little longer; it is tried again on the next pass.
fn trim_log(paths: &NodePaths) {
    let path = paths.log_file();
    let oversized =
        std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file() && meta.len() > MAX_LOG_BYTES);
    if !oversized {
        return;
    }
    let previous = paths.state_dir.join("node.log.1");
    let _ = fsutil::remove_file_if_exists(&previous);
    if fsutil::copy_exclusive(&path, &previous, 0o600).is_ok() {
        if let Ok(file) = OpenOptions::new().write(true).custom_flags(libc::O_NOFOLLOW).open(&path) {
            let _ = file.set_len(0);
        }
    }
}

fn spawn_node(paths: &NodePaths) -> Result<Child> {
    let binary = paths.binary();
    Command::new(&binary)
        .arg("run")
        .env(crate::daemon::SUPERVISED_ENV, std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(open_log(paths)?)
        .spawn()
        .map_err(|err| Error::io("start", &binary, err))
}

/// Asks the node to stop cleanly, then makes sure it is gone.
fn stop_child(child: &mut Child) {
    if let Ok(pid) = libc::pid_t::try_from(child.id()) {
        // SAFETY: `child` is our own unreaped child, so its pid cannot have
        // been reused; kill only sends a signal.
        unsafe { libc::kill(pid, libc::SIGTERM) };
    }
    let deadline = Instant::now() + CHILD_STOP_GRACE;
    while Instant::now() < deadline {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return;
        }
        std::thread::sleep(POLL);
    }
    // Still running after the grace period: force it and reap it.
    let _ = child.kill();
    let _ = child.wait();
}

/// `matrix-node supervise`: runs until asked to stop, the node stops on its
/// own with success, or the owner removes the machine.
pub fn run(paths: &NodePaths, stop_requested: &dyn Fn() -> bool) -> Result<()> {
    fsutil::ensure_private_dir(&paths.config_dir)?;
    fsutil::ensure_private_dir(&paths.state_dir)?;
    let Some(_lock) = fsutil::flock_to_own(&paths.supervisor_lock_file())? else {
        return Err(Error::local("matrix-node is already supervised for this user."));
    };
    let mut delay = Duration::from_secs(1);
    loop {
        // A launch that fails (no memory, no process slots, the binary
        // mid-replacement) is retried like a crash, not fatal: the shortage
        // may clear, and nothing else would bring the node back.
        let mut child = match spawn_node(paths) {
            Ok(child) => child,
            Err(_) => {
                let wake = Instant::now() + delay;
                delay = (delay * 2).min(MAX_RESTART_DELAY);
                while Instant::now() < wake {
                    if stop_requested() || take_request(&paths.stop_request_file()) {
                        return Ok(());
                    }
                    std::thread::sleep(POLL);
                }
                continue;
            }
        };
        let started = Instant::now();
        let status = loop {
            if stop_requested() || take_request(&paths.stop_request_file()) {
                stop_child(&mut child);
                return Ok(());
            }
            if take_request(&paths.restart_request_file()) {
                stop_child(&mut child);
                break None;
            }
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) => {
                    trim_log(paths);
                    std::thread::sleep(POLL);
                }
                Err(err) => return Err(Error::io("watch", &paths.binary(), err)),
            }
        };
        match status.map(|status| status.code()) {
            // Restart requested: start the (possibly new) binary at once.
            None => delay = Duration::from_secs(1),
            // A clean exit or a revocation is final.
            Some(Some(0)) => return Ok(()),
            Some(Some(code)) if code == i32::from(EXIT_REVOKED) => {
                return Err(Error::Revoked(crate::daemon::REVOKED_MESSAGE.to_string()));
            }
            // Crashed or failed to start: wait, doubling up to a minute.
            Some(_) => {
                if started.elapsed() >= HEALTHY_RUN {
                    delay = Duration::from_secs(1);
                }
                let wake = Instant::now() + delay;
                delay = (delay * 2).min(MAX_RESTART_DELAY);
                while Instant::now() < wake {
                    if stop_requested() || take_request(&paths.stop_request_file()) {
                        return Ok(());
                    }
                    // A restart request (an update or a rollback swapped the
                    // binary) ends the wait: try the new binary now.
                    if take_request(&paths.restart_request_file()) {
                        delay = Duration::from_secs(1);
                        break;
                    }
                    std::thread::sleep(POLL);
                }
            }
        }
    }
}
