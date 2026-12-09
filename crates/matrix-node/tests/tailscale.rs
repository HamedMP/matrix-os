//! The node's own user-space Tailscale, end to end with the real binary
//! and stand-in `tailscale` and `tailscaled` programs. Debug builds take
//! the directory those programs are in from the environment; release
//! builds only use the fixed system paths, so these tests need a debug
//! build.
#![cfg(debug_assertions)]
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::time::{Duration, Instant};

use common::*;
use matrix_node::paths::NodePaths;
use matrix_node::tailscale::Upkeep;

const ONLINE: &str = r#"{"BackendState":"Running","Self":{"DNSName":"old-thinkpad.tail1234.ts.net.","TailscaleIPs":["100.64.0.7"],"Online":true}}"#;
const OFFLINE: &str =
    r#"{"BackendState":"NeedsLogin","Self":{"DNSName":"","TailscaleIPs":null,"Online":false}}"#;

/// The stand-in daemon: says it is running for as long as it runs.
const TAILSCALED: &str = r#"#!/bin/sh
for a in "$@"; do case "$a" in --statedir=*) d="${a#--statedir=}";; esac; done
echo "$@" >> "$d/daemon-args"
touch "$d/running"
trap 'rm -f "$d/running"; exit 0' TERM
while :; do sleep 0.1; done
"#;

/// The stand-in client. Without `--socket` it is the system's Tailscale,
/// online only when a `system-online` file sits beside it.
const TAILSCALE: &str = r#"#!/bin/sh
here="$(dirname "$0")"
sock=""
case "$1" in --socket=*) sock="${1#--socket=}"; shift;; esac
if [ -z "$sock" ]; then
  if [ "$1" = status ] && [ -f "$here/system-online" ]; then cat "$here/online.json"; exit 0; fi
  exit 1
fi
d="$(dirname "$sock")"
[ -f "$d/running" ] || exit 1
case "$1" in
  status) if [ -f "$d/up" ]; then cat "$here/online.json"; else cat "$here/offline.json"; fi ;;
  up) shift; echo "$@" >> "$d/up-args"; touch "$d/up" ;;
  down) rm -f "$d/up" ;;
esac
"#;

struct Machine {
    home: tempfile::TempDir,
}

impl Machine {
    fn new(installed: bool) -> Machine {
        let home = tempfile::tempdir().expect("home");
        let bin = home.path().join("ts-bin");
        std::fs::create_dir(&bin).expect("bin");
        if installed {
            for (name, script) in [("tailscale", TAILSCALE), ("tailscaled", TAILSCALED)] {
                std::fs::write(bin.join(name), script).expect("script");
                std::fs::set_permissions(bin.join(name), std::fs::Permissions::from_mode(0o755))
                    .expect("chmod");
            }
            std::fs::write(bin.join("online.json"), ONLINE).expect("json");
            std::fs::write(bin.join("offline.json"), OFFLINE).expect("json");
        }
        Machine { home }
    }

    fn bin(&self) -> PathBuf {
        self.home.path().join("ts-bin")
    }

    /// The node's own daemon directory.
    fn ts(&self) -> PathBuf {
        self.home.path().join(".local/state/matrix-node/tailscale")
    }

    fn run(&self, args: &[&str]) -> Output {
        node(self.home.path(), "http://127.0.0.1:9")
            .env("PATH", "/usr/bin:/bin")
            .env("MATRIX_NODE_TAILSCALE_BIN_DIR", self.bin())
            .args(args)
            .output()
            .expect("run matrix-node")
    }

    fn config(&self) -> Option<serde_json::Value> {
        let bytes = std::fs::read(self.home.path().join(".config/matrix-node/config.json")).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.ts().join(name)).unwrap_or_default()
    }
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_machine_without_tailscale_is_told_how_to_get_it_and_nothing_is_saved() {
    let machine = Machine::new(false);
    let status = machine.run(&["tailscale"]);
    assert!(status.status.success(), "{}", stderr(&status));
    assert!(stdout(&status).contains("Tailscale is not installed on this machine."), "{}", stdout(&status));
    let on = machine.run(&["tailscale", "on"]);
    assert_eq!(on.status.code(), Some(1));
    assert!(stderr(&on).contains("https://tailscale.com/download"), "{}", stderr(&on));
    assert!(machine.config().is_none());
    assert!(!machine.ts().exists());
}

#[test]
fn switching_it_on_signs_in_through_a_user_space_daemon_and_remembers_the_choice() {
    let machine = Machine::new(true);
    let key = machine.home.path().join("key");
    std::fs::write(&key, "tskey-test").expect("key");
    let on = machine.run(&[
        "tailscale",
        "on",
        "--login-server",
        "https://hs.example.com/",
        "--auth-key-file",
        key.to_str().expect("utf8"),
    ]);
    assert!(on.status.success(), "{}", stderr(&on));
    assert!(
        stdout(&on).contains("This machine is on your tailnet as old-thinkpad.tail1234.ts.net."),
        "{}",
        stdout(&on)
    );
    assert!(stdout(&on).contains("including ones that only listen on localhost"), "{}", stdout(&on));

    // The daemon ran in user-space mode, with everything under the node's state.
    let daemon = machine.read("daemon-args");
    assert!(daemon.contains("--tun=userspace-networking"), "{daemon}");
    assert!(
        daemon.contains(&format!("--socket={}", machine.ts().join("tailscaled.sock").display())),
        "{daemon}"
    );
    assert!(daemon.contains(&format!("--statedir={}", machine.ts().display())), "{daemon}");
    assert_eq!(std::fs::metadata(machine.ts()).expect("dir").permissions().mode() & 0o777, 0o700);

    // The key went by file reference, never as a value.
    let up = machine.read("up-args");
    assert!(up.contains("--login-server=https://hs.example.com "), "{up}");
    assert!(up.contains(&format!("--auth-key=file:{}", key.display())), "{up}");
    assert!(up.contains("--hostname=") && !up.contains("tskey-test"), "{up}");

    // The daemon started for the sign-in is gone again; the node runs its own.
    wait_until("the sign-in daemon to stop", || !machine.ts().join("running").exists());
    let saved = machine.config().expect("config");
    assert_eq!(saved["tailscaleUserspace"], true);
    assert_eq!(saved["tailscaleLoginServer"], "https://hs.example.com");

    let status = machine.run(&["tailscale", "--json"]);
    let value: serde_json::Value = serde_json::from_str(&stdout(&status)).expect("json");
    assert_eq!(value["userspaceEnabled"], true);
    assert_eq!(value["installed"], true);
}

#[test]
fn a_machine_already_on_a_tailnet_is_left_as_it_is() {
    let machine = Machine::new(true);
    std::fs::write(machine.bin().join("system-online"), "").expect("marker");
    let on = machine.run(&["tailscale", "on"]);
    assert!(on.status.success(), "{}", stderr(&on));
    assert!(
        stdout(&on)
            .contains("already on a tailnet through the system's Tailscale (old-thinkpad.tail1234.ts.net)"),
        "{}",
        stdout(&on)
    );
    assert!(machine.config().is_none(), "nothing was switched on");
    assert!(!machine.ts().exists(), "no second daemon was started");
    let status = stdout(&machine.run(&["tailscale"]));
    assert!(status.contains("System Tailscale:      online as old-thinkpad.tail1234.ts.net"), "{status}");
    assert!(!status.contains("tailscale on"), "{status}");
}

#[test]
fn wrong_arguments_are_usage_errors() {
    let machine = Machine::new(true);
    for args in [
        &["tailscale", "up"][..],
        &["tailscale", "on", "--login-server", "http://plain.example.com"],
        &["tailscale", "on", "--auth-key-file", "relative/key"],
        &["tailscale", "off", "--login-server", "https://hs.example.com"],
        &["tailscale", "on", "--json"],
    ] {
        let output = machine.run(args);
        assert_eq!(output.status.code(), Some(2), "{args:?}: {}", stderr(&output));
    }
    assert!(machine.config().is_none());
}

fn node_paths(home: &Path) -> NodePaths {
    NodePaths {
        config_dir: home.join(".config/matrix-node"),
        state_dir: home.join(".local/state/matrix-node"),
        bin_dir: home.join(".local/bin"),
    }
}

#[test]
fn the_running_node_keeps_the_daemon_up_exactly_while_it_is_wanted() {
    let machine = Machine::new(true);
    let bin = machine.bin().to_string_lossy().into_owned();
    let policy = machine.home.path().join("policy/device-policy.json");
    let policy_text = policy.to_string_lossy().into_owned();
    let env = move |name: &str| match name {
        "MATRIX_NODE_TAILSCALE_BIN_DIR" => Some(bin.clone()),
        "MATRIX_NODE_DEVICE_POLICY_FILE" => Some(policy_text.clone()),
        _ => None,
    };
    let paths = node_paths(machine.home.path());
    let running = machine.ts().join("running");
    let mut upkeep = Upkeep::new(&paths, &env);

    // Not switched on: nothing is started.
    assert!(!upkeep.tick());
    assert!(!machine.ts().exists());

    // Switched on by the owner (signs in, and its own daemon stops again).
    assert!(machine.run(&["tailscale", "on"]).status.success());
    wait_until("the sign-in daemon to stop", || !running.exists());
    assert!(upkeep.tick());
    assert!(running.exists(), "the node started its own daemon");
    let starts = machine.read("daemon-args").lines().count();
    assert!(upkeep.tick());
    assert_eq!(
        machine.read("daemon-args").lines().count(),
        starts,
        "a daemon that is up is not started again"
    );

    // The system's Tailscale comes online: one is enough.
    std::fs::write(machine.bin().join("system-online"), "").expect("marker");
    assert!(!upkeep.tick());
    wait_until("the daemon to stop", || !running.exists());
    std::fs::remove_file(machine.bin().join("system-online")).expect("remove");
    assert!(upkeep.tick());
    assert!(running.exists());

    // An administrator forbids Tailscale: it stops.
    std::fs::create_dir(policy.parent().expect("dir")).expect("mkdir");
    std::fs::set_permissions(policy.parent().expect("dir"), std::fs::Permissions::from_mode(0o755))
        .expect("chmod");
    std::fs::write(&policy, r#"{"version":1,"allowTailscale":false}"#).expect("policy");
    std::fs::set_permissions(&policy, std::fs::Permissions::from_mode(0o644)).expect("chmod");
    assert!(!upkeep.tick());
    wait_until("the daemon to stop", || !running.exists());
    std::fs::remove_file(&policy).expect("remove");
    assert!(upkeep.tick());

    // Switched off by the owner: the tailnet is left and the daemon stops.
    let off = machine.run(&["tailscale", "off"]);
    assert!(off.status.success(), "{}", stderr(&off));
    assert!(!machine.ts().join("up").exists(), "`tailscale down` was run");
    assert_eq!(machine.config().expect("config")["tailscaleUserspace"], false);
    assert!(!upkeep.tick());
    wait_until("the daemon to stop", || !running.exists());

    // And a node that stops takes its daemon with it.
    assert!(machine.run(&["tailscale", "on"]).status.success());
    wait_until("the sign-in daemon to stop", || !running.exists());
    assert!(upkeep.tick());
    drop(upkeep);
    assert!(!running.exists(), "stopped with the node");

    // A node that was killed outright never got to stop its daemon. The
    // next node stops it once it is no longer wanted.
    let mut killed = Upkeep::new(&paths, &env);
    assert!(killed.tick());
    std::mem::forget(killed);
    assert!(running.exists());
    assert!(machine.run(&["tailscale", "off"]).status.success());
    let mut next = Upkeep::new(&paths, &env);
    assert!(!next.tick());
    wait_until("the left-over daemon to stop", || !running.exists());
    assert!(!machine.ts().join("tailscaled.pid").exists());
}

#[test]
fn device_policy_can_forbid_switching_it_on() {
    let machine = Machine::new(true);
    let dir = machine.home.path().join("policy");
    std::fs::create_dir(&dir).expect("mkdir");
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    let policy = dir.join("device-policy.json");
    std::fs::write(&policy, r#"{"version":1,"organization":"Acme IT","allowTailscale":false}"#)
        .expect("policy");
    std::fs::set_permissions(&policy, std::fs::Permissions::from_mode(0o644)).expect("chmod");
    let on = node(machine.home.path(), "http://127.0.0.1:9")
        .env("PATH", "/usr/bin:/bin")
        .env("MATRIX_NODE_TAILSCALE_BIN_DIR", machine.bin())
        .env("MATRIX_NODE_DEVICE_POLICY_FILE", &policy)
        .args(["tailscale", "on"])
        .output()
        .expect("run");
    assert_eq!(on.status.code(), Some(1));
    assert!(stderr(&on).contains("Tailscale is disabled by Acme IT device policy"), "{}", stderr(&on));
    assert!(machine.config().is_none());
    assert!(!machine.ts().exists());

    // A tailnet is remote access: a policy that forbids that forbids this,
    // even when it says nothing about Tailscale.
    std::fs::write(&policy, r#"{"version":1,"allowRemoteAccess":false}"#).expect("policy");
    let on = node(machine.home.path(), "http://127.0.0.1:9")
        .env("PATH", "/usr/bin:/bin")
        .env("MATRIX_NODE_TAILSCALE_BIN_DIR", machine.bin())
        .env("MATRIX_NODE_DEVICE_POLICY_FILE", &policy)
        .args(["tailscale", "on"])
        .output()
        .expect("run");
    assert_eq!(on.status.code(), Some(1));
    assert!(stderr(&on).contains("Remote access is disabled"), "{}", stderr(&on));
    assert!(!machine.ts().exists());
}
