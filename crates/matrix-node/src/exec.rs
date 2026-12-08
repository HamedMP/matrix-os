//! Runs a helper program with a hard deadline and bounded output. Used for
//! the few system tools matrix-node reads from (`vm_stat`, `pmset`) and
//! drives (`systemctl --user`, `launchctl`): none of them may hang the node.

use std::io::Read;
use std::os::unix::io::AsRawFd;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const MAX_OUTPUT_BYTES: u64 = 256 * 1024;
const POLL: Duration = Duration::from_millis(20);
const DRAIN_GRACE: Duration = Duration::from_secs(1);
const READER_POLL_MS: libc::c_int = 50;
/// Several reader polls: enough for a stopped reader to answer.
const STOP_GRACE: Duration = Duration::from_millis(500);

#[derive(Debug, PartialEq, Eq)]
pub struct ToolOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ToolError {
    /// The program is not installed or could not be started.
    NotRunnable(String),
    TimedOut,
}

/// Runs `command` to completion or kills it at `timeout`. Stdin is closed.
pub fn run_with_timeout(command: &mut Command, timeout: Duration) -> Result<ToolOutput, ToolError> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| ToolError::NotRunnable(err.to_string()))?;
    // Read both pipes on their own threads so a chatty tool cannot block on
    // a full pipe while we wait for it to exit.
    let stop = Arc::new(AtomicBool::new(false));
    let readers = [
        child.stdout.take().map(|pipe| spawn_reader(pipe, Arc::clone(&stop))),
        child.stderr.take().map(|pipe| spawn_reader(pipe, Arc::clone(&stop))),
    ];
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(POLL),
            Ok(None) | Err(_) => break None,
        }
    };
    if status.is_none() {
        // Kill and reap; either can fail only if the child is already gone.
        let _ = child.kill();
        let _ = child.wait();
    }
    // A descendant of the tool can keep the pipes open after the tool
    // itself is gone. Give both readers one shared grace to see the end of
    // output, then tell them to stop: they close their pipes and exit, so
    // repeated calls cannot pile up blocked threads or open descriptors.
    let drain_until = Instant::now() + DRAIN_GRACE;
    let early = readers.map(|reader| {
        let wait = drain_until.saturating_duration_since(Instant::now());
        reader.map(|output| (output.recv_timeout(wait).ok(), output))
    });
    stop.store(true, Ordering::SeqCst);
    // A reader that was still waiting hands over what it captured as soon
    // as it sees the stop flag, so output the tool did print is not lost.
    let [stdout, stderr] = early.map(|reader| match reader {
        Some((Some(text), _)) => text,
        Some((None, output)) => output.recv_timeout(STOP_GRACE).unwrap_or_default(),
        None => String::new(),
    });
    match status {
        Some(status) => Ok(ToolOutput { success: status.success(), stdout, stderr }),
        None => Err(ToolError::TimedOut),
    }
}

/// Reads `pipe` until it ends or `stop` is set, keeping the first
/// [`MAX_OUTPUT_BYTES`] and discarding the rest (so the tool never blocks on
/// a full pipe). It waits with `poll`, so it never sits in a read it cannot
/// leave.
fn spawn_reader(
    mut pipe: impl Read + AsRawFd + Send + 'static,
    stop: Arc<AtomicBool>,
) -> std::sync::mpsc::Receiver<String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let mut chunk = [0u8; 8192];
        while !stop.load(Ordering::SeqCst) {
            let mut poll = libc::pollfd { fd: pipe.as_raw_fd(), events: libc::POLLIN, revents: 0 };
            // SAFETY: `poll` points to one valid pollfd for the call's duration.
            let ready = unsafe { libc::poll(&mut poll, 1, READER_POLL_MS) };
            if ready == 0 {
                continue;
            }
            if ready < 0 {
                if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                    continue;
                }
                break;
            }
            match pipe.read(&mut chunk) {
                // End of output, or a read error: either way the capture ends
                // and the exit status still decides.
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    let room = (MAX_OUTPUT_BYTES as usize).saturating_sub(kept.len());
                    kept.extend_from_slice(&chunk[..read.min(room)]);
                }
            }
        }
        // The receiver is gone if the caller already gave up on this pipe.
        let _ = sender.send(String::from_utf8_lossy(&kept).into_owned());
    });
    receiver
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(script);
        command
    }

    #[test]
    fn captures_output_and_exit_status() {
        let ok = run_with_timeout(&mut sh("echo out; echo err >&2"), Duration::from_secs(5)).unwrap();
        assert_eq!(ok, ToolOutput { success: true, stdout: "out\n".into(), stderr: "err\n".into() });
        let failed = run_with_timeout(&mut sh("exit 3"), Duration::from_secs(5)).unwrap();
        assert!(!failed.success);
    }

    #[test]
    fn a_hanging_tool_is_killed_at_the_deadline() {
        let started = Instant::now();
        let result = run_with_timeout(&mut sh("exec sleep 30"), Duration::from_millis(200));
        assert_eq!(result, Err(ToolError::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_descendant_holding_the_pipes_open_does_not_outlast_the_deadline() {
        // The shell exits at once; its background child keeps stdout open.
        let started = Instant::now();
        let result = run_with_timeout(&mut sh("sleep 30 & echo started"), Duration::from_secs(5));
        let output = result.expect("the shell itself exited");
        assert!(output.success);
        assert_eq!(output.stdout, "started\n", "what the tool printed is kept");
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
    }

    #[test]
    fn a_missing_tool_is_reported_not_panicked() {
        let result =
            run_with_timeout(&mut Command::new("/nonexistent/matrix-node-tool"), Duration::from_secs(1));
        assert!(matches!(result, Err(ToolError::NotRunnable(_))));
    }

    #[test]
    fn output_is_bounded_and_large_output_does_not_deadlock() {
        let big =
            run_with_timeout(&mut sh("head -c 2000000 /dev/zero | tr '\\0' 'x'"), Duration::from_secs(10))
                .unwrap();
        assert!(big.success);
        assert_eq!(big.stdout.len() as u64, MAX_OUTPUT_BYTES);
    }
}
