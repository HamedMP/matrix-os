//! Runs a helper program with a hard deadline and bounded output. Used for
//! the few system tools matrix-node reads from (`vm_stat`, `pmset`) and
//! drives (`systemctl --user`, `launchctl`): none of them may hang the node.

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const MAX_OUTPUT_BYTES: u64 = 256 * 1024;
const POLL: Duration = Duration::from_millis(20);
const DRAIN_GRACE: Duration = Duration::from_secs(1);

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
    let readers = [child.stdout.take().map(spawn_reader), child.stderr.take().map(spawn_reader)];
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
    // itself is gone. The deadline covers that too: take what the readers
    // have within a short grace, and leave a stuck reader behind.
    let [stdout, stderr] = readers
        .map(|reader| reader.and_then(|output| output.recv_timeout(DRAIN_GRACE).ok()).unwrap_or_default());
    match status {
        Some(status) => Ok(ToolOutput { success: status.success(), stdout, stderr }),
        None => Err(ToolError::TimedOut),
    }
}

fn spawn_reader(mut pipe: impl Read + Send + 'static) -> std::sync::mpsc::Receiver<String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        // A read error just ends the capture; the exit status still decides.
        let _ = pipe.by_ref().take(MAX_OUTPUT_BYTES).read_to_end(&mut bytes);
        // Keep draining past the cap so the tool never blocks on a full pipe.
        let _ = std::io::copy(&mut pipe, &mut std::io::sink());
        // The receiver is gone if the caller already gave up on this pipe.
        let _ = sender.send(String::from_utf8_lossy(&bytes).into_owned());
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
        assert!(result.is_ok_and(|output| output.success));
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
