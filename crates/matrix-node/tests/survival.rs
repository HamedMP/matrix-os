//! What a real service manager does to the programs the node started.
//!
//! The owner's terminals live in herdr-core, which the node starts. They
//! must still be running after the node's service is stopped, restarted or
//! updated. Whether they are is decided by systemd, not by matrix-node, so
//! this test asks a real systemd: it loads the unit matrix-node generates,
//! unchanged, starts it, stops it, and looks at a child the service had
//! started.
//!
//! It talks to this user's systemd manager, so it only runs when asked:
//! `MATRIX_NODE_REAL_SYSTEMD=1 cargo test --test survival`. The unit has a
//! name of its own and lives in the runtime directory, so nothing of an
//! installed matrix-node is touched and nothing survives a logout.
#![cfg(target_os = "linux")]
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use matrix_node::paths::NodePaths;
use matrix_node::service::systemd_unit;

fn systemctl(args: &[&str]) -> std::process::Output {
    Command::new("systemctl").arg("--user").args(args).output().expect("run systemctl")
}

fn alive(pid: i32) -> bool {
    // SAFETY: signal 0 only asks whether the process exists.
    unsafe { libc::kill(pid, 0) == 0 }
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// One service under test: its unit, and the child its "node" starts.
struct Service {
    name: String,
    unit_file: PathBuf,
    child_pid_file: PathBuf,
    _home: tempfile::TempDir,
}

impl Service {
    /// Loads `unit` (made from the text matrix-node generates by `edit`)
    /// under a name of its own and starts it. The program it runs stands
    /// in for the node: it starts a detached child, as the node starts
    /// herdr-core, and then stays up.
    fn start(label: &str, edit: impl Fn(String) -> String) -> Service {
        let home = tempfile::tempdir().expect("home");
        let paths = NodePaths {
            config_dir: home.path().join("config"),
            state_dir: home.path().join("state"),
            bin_dir: home.path().join("bin"),
        };
        std::fs::create_dir_all(&paths.bin_dir).expect("bin");
        let child_pid_file = home.path().join("child.pid");
        let node = format!(
            "#!/bin/sh\nsetsid sleep 600 >/dev/null 2>&1 &\necho $! > '{}'\nexec sleep 600\n",
            child_pid_file.display()
        );
        std::fs::write(paths.binary(), node).expect("stand-in node");
        std::fs::set_permissions(paths.binary(), std::fs::Permissions::from_mode(0o755)).expect("chmod");

        let unit = edit(systemd_unit(&paths, &|_| None).expect("the unit matrix-node generates"));
        let runtime = std::env::var("XDG_RUNTIME_DIR").expect("XDG_RUNTIME_DIR");
        let unit_dir = Path::new(&runtime).join("systemd/user");
        std::fs::create_dir_all(&unit_dir).expect("unit dir");
        let name = format!("matrix-node-survival-{label}-{}.service", std::process::id());
        let unit_file = unit_dir.join(&name);
        std::fs::write(&unit_file, unit).expect("unit");
        let service = Service { name, unit_file, child_pid_file, _home: home };
        assert!(systemctl(&["daemon-reload"]).status.success());
        let started = systemctl(&["start", &service.name]);
        assert!(started.status.success(), "{}", String::from_utf8_lossy(&started.stderr));
        wait_until("the service to start its child", || service.child().is_some());
        service
    }

    fn child(&self) -> Option<i32> {
        std::fs::read_to_string(&self.child_pid_file).ok()?.trim().parse().ok()
    }

    fn effective_kill_mode(&self) -> String {
        let shown = systemctl(&["show", &self.name, "--property=KillMode", "--value"]);
        String::from_utf8_lossy(&shown.stdout).trim().to_string()
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = systemctl(&["stop", &self.name]);
        if let Some(pid) = self.child() {
            // SAFETY: only signals the child this test's own service started.
            unsafe {
                libc::kill(pid, libc::SIGKILL);
            }
        }
        let _ = std::fs::remove_file(&self.unit_file);
        let _ = systemctl(&["daemon-reload"]);
        let _ = systemctl(&["reset-failed", &self.name]);
    }
}

#[test]
fn what_the_node_started_is_still_running_after_its_service_stops_or_restarts() {
    if std::env::var_os("MATRIX_NODE_REAL_SYSTEMD").is_none() {
        eprintln!("not run: set MATRIX_NODE_REAL_SYSTEMD=1 to test against this user's systemd");
        return;
    }

    // The unit exactly as matrix-node writes it.
    let service = Service::start("kept", |unit| unit);
    assert_eq!(service.effective_kill_mode(), "process", "what systemd will really do");
    let child = service.child().expect("child");
    assert!(alive(child));

    // A restart, which is what an update does.
    assert!(systemctl(&["restart", &service.name]).status.success());
    std::thread::sleep(Duration::from_secs(2));
    assert!(alive(child), "the child outlived a restart of the service");

    // A stop, which is what uninstall, a revocation or `matrix-node stop` does.
    assert!(systemctl(&["stop", &service.name]).status.success());
    std::thread::sleep(Duration::from_secs(2));
    assert!(alive(child), "the child outlived the service being stopped");
    drop(service);

    // The same unit without that one line, as an older matrix-node wrote
    // it: systemd takes the child down with the service. This is what the
    // line is for, and it shows the test can tell the difference.
    let old = Service::start("killed", |unit| unit.replace("KillMode=process\n", ""));
    assert_eq!(old.effective_kill_mode(), "control-group");
    let child = old.child().expect("child");
    assert!(alive(child));
    assert!(systemctl(&["stop", &old.name]).status.success());
    wait_until("systemd to end the child of the old-style unit", || !alive(child));
}
