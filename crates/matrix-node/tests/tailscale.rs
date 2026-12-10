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
online='{"BackendState":"Running","Self":{"DNSName":"old-thinkpad.tail1234.ts.net.","TailscaleIPs":["100.64.0.7"],"Online":true}}'
offline='{"BackendState":"NeedsLogin","Self":{"DNSName":"","TailscaleIPs":null,"Online":false}}'
sock=""
case "$1" in --socket=*) sock="${1#--socket=}"; shift;; esac
if [ -z "$sock" ]; then
  if [ "$1" = status ] && [ -f "$here/system-online" ]; then echo "$online"; exit 0; fi
  exit 1
fi
d="$(dirname "$sock")"
[ -f "$d/running" ] || exit 1
case "$1" in
  status) if [ -f "$d/up" ]; then echo "$online"; else echo "$offline"; fi ;;
  up) shift; echo "$@" >> "$d/up-args"; for a in "$@"; do case "$a" in --auth-key=file:*) cat "${a#--auth-key=file:}" > "$d/key-seen";; esac; done; echo saved > "$d/tailscaled.state"; touch "$d/up" ;;
  down) rm -f "$d/up" ;;
esac
"#;

struct Machine {
    home: tempfile::TempDir,
}

impl Machine {
    fn new(installed: bool) -> Machine {
        let home = tempfile::tempdir().expect("home");
        // A home nobody else can write to, whatever the umask here.
        std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700)).expect("chmod");
        let bin = home.path().join("ts-bin");
        std::fs::create_dir(&bin).expect("bin");
        if installed {
            for (name, script) in [("tailscale", TAILSCALE), ("tailscaled", TAILSCALED)] {
                std::fs::write(bin.join(name), script).expect("script");
                std::fs::set_permissions(bin.join(name), std::fs::Permissions::from_mode(0o755))
                    .expect("chmod");
            }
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
    let on = machine.run(&["tailscale", "on", "--yes"]);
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
        "--yes",
        "--login-server",
        "https://hs.example.com/",
        "--auth-key-file",
        key.to_str().expect("utf8"),
    ]);
    assert!(on.status.success(), "{}", stderr(&on));
    assert!(
        stdout(&on).contains("This machine is on the network as old-thinkpad.tail1234.ts.net."),
        "{}",
        stdout(&on)
    );
    assert!(
        stdout(&on).contains("will join the private network at https://hs.example.com."),
        "{}",
        stdout(&on)
    );
    assert!(stdout(&on).contains("including ones that only listen on localhost"), "{}", stdout(&on));

    // The daemon ran in user-space mode, with everything under the node's state.
    let daemon = machine.read("daemon-args");
    assert!(daemon.contains("--tun=userspace-networking"), "{daemon}");
    // Nothing the daemon logs is kept or uploaded.
    assert!(daemon.contains("--no-logs-no-support"), "{daemon}");
    assert!(
        daemon.contains(&format!("--socket={}", machine.ts().join("tailscaled.sock").display())),
        "{daemon}"
    );
    assert!(daemon.contains(&format!("--statedir={}", machine.ts().display())), "{daemon}");
    assert_eq!(std::fs::metadata(machine.ts()).expect("dir").permissions().mode() & 0o777, 0o700);

    // The key went by file reference, never as a value.
    let up = machine.read("up-args");
    assert!(up.contains("--login-server=https://hs.example.com "), "{up}");
    // Read once by matrix-node and handed over on a pipe: Tailscale is not
    // given the owner's path to open again, and nothing is written to disk.
    assert!(up.contains("--auth-key=file:/dev/fd/3"), "{up}");
    assert!(!up.contains(&key.display().to_string()), "{up}");
    assert_eq!(machine.read("key-seen"), "tskey-test");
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
fn upkeep_leaves_startup_to_a_sign_in_holding_the_daemon_lock() {
    let machine = Machine::new(true);
    let on = machine.run(&["tailscale", "on", "--yes"]);
    assert!(on.status.success(), "{}", stderr(&on));
    let paths = NodePaths::resolve(&|name| match name {
        "HOME" => Some(machine.home.path().to_string_lossy().into_owned()),
        _ => None,
    })
    .unwrap();
    let before = machine.read("daemon-args");
    let join_lock = matrix_node::fsutil::try_flock(&machine.ts().join("join.lock")).unwrap().unwrap();
    let env = |name: &str| match name {
        "MATRIX_NODE_TAILSCALE_BIN_DIR" => Some(machine.bin().to_string_lossy().into_owned()),
        _ => None,
    };
    let mut upkeep = Upkeep::new(&paths, &env);
    assert!(!upkeep.tick(), "upkeep must wait for the sign-in's daemon startup");
    assert_eq!(machine.read("daemon-args"), before);

    drop(join_lock);
    assert!(upkeep.tick(), "upkeep can start after sign-in releases the lock");
}

#[test]
fn a_machine_already_on_a_tailnet_is_left_as_it_is() {
    let machine = Machine::new(true);
    std::fs::write(machine.bin().join("system-online"), "").expect("marker");
    let on = machine.run(&["tailscale", "on", "--yes"]);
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
        &["tailscale", "on", "--auth-key-stdin"],
        // A key the owner brings needs to be told which network it is for.
        &["tailscale", "on", "--yes", "--auth-key-file", "/tmp/key"],
        &["tailscale", "on", "--yes", "--auth-key-stdin"],
        &["tailscale", "on", "--yes", "--auth-key-stdin", "--auth-key-file", "/tmp/key"],
        &["tailscale", "on", "--yes", "--own-account", "--login-server", "https://hs.example.com"],
        &["tailscale", "off", "--yes"],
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
    assert!(machine.run(&["tailscale", "on", "--yes"]).status.success());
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
    assert!(machine.run(&["tailscale", "on", "--yes"]).status.success());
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
        .args(["tailscale", "on", "--yes"])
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
        .args(["tailscale", "on", "--yes"])
        .output()
        .expect("run");
    assert_eq!(on.status.code(), Some(1));
    assert!(stderr(&on).contains("Remote access is disabled"), "{}", stderr(&on));
    assert!(!machine.ts().exists());
}

fn tar_gz(members: &[(&str, &str)]) -> Vec<u8> {
    use std::io::Write;
    let mut builder =
        tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    for (name, contents) in members {
        let mut header = tar::Header::new_gnu();
        header.set_size(contents.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        builder.append_data(&mut header, name, contents.as_bytes()).expect("append");
    }
    let mut encoder = builder.into_inner().expect("tar");
    encoder.flush().expect("flush");
    encoder.finish().expect("gzip")
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A package host with one Tailscale release, and the pin that names it.
fn release(sha256_of: impl Fn(&[u8]) -> String) -> (FakePlatform, String) {
    let archive = tar_gz(&[
        ("tailscale_1.106.4_test/tailscaled", TAILSCALED),
        ("tailscale_1.106.4_test/tailscale", TAILSCALE),
        ("tailscale_1.106.4_test/systemd/tailscaled.service", "[Unit]\n"),
    ]);
    let sha256 = sha256_of(&archive);
    let host = FakePlatform::start_bytes(move |request, _| {
        if request.path == "/stable/tailscale_1.106.4_test.tgz" {
            (200, archive.clone())
        } else {
            (404, b"not found".to_vec())
        }
    });
    let pin = serde_json::json!({
        "version": "1.106.4",
        "baseUrl": host.url,
        "path": "/stable/tailscale_1.106.4_test.tgz",
        "sha256": sha256,
        "prefix": "tailscale_1.106.4_test",
    })
    .to_string();
    (host, pin)
}

fn run_with_pin(machine: &Machine, pin: &str, args: &[&str]) -> Output {
    node(machine.home.path(), "http://127.0.0.1:9")
        .env("PATH", "/usr/bin:/bin")
        .env("MATRIX_NODE_TAILSCALE_BIN_DIR", machine.bin())
        .env("MATRIX_NODE_TAILSCALE_PIN", pin)
        .args(args)
        .output()
        .expect("run matrix-node")
}

fn bundle_dir(machine: &Machine) -> PathBuf {
    machine.home.path().join(".local/share/matrix-node/tailscale")
}

#[test]
fn nothing_is_downloaded_or_joined_until_the_owner_agrees() {
    let machine = Machine::new(false);
    let (host, pin) = release(sha256_hex);
    // No terminal to ask on and no `--yes`: the plan is shown, nothing happens.
    let asked = run_with_pin(&machine, &pin, &["tailscale", "on"]);
    assert_eq!(asked.status.code(), Some(1), "{}", stdout(&asked));
    let plan = stdout(&asked);
    assert!(plan.contains("matrix-node will download Tailscale 1.106.4 from"), "{plan}");
    assert!(plan.contains(&format!("{}/stable/tailscale_1.106.4_test.tgz", host.url)), "{plan}");
    assert!(plan.contains(&bundle_dir(&machine).display().to_string()), "{plan}");
    assert!(plan.contains("No root is needed and no system service is added."), "{plan}");
    assert!(plan.contains("will join your own Tailscale network"), "{plan}");
    assert!(stderr(&asked).contains("tailscale on --yes"), "{}", stderr(&asked));
    assert!(host.requests().is_empty(), "nothing was downloaded");
    assert!(machine.config().is_none() && !bundle_dir(&machine).exists() && !machine.ts().exists());
}

#[test]
fn a_machine_without_tailscale_gets_the_pinned_one_verified_and_runs_it() {
    let machine = Machine::new(false);
    let (host, pin) = release(sha256_hex);
    let on = run_with_pin(&machine, &pin, &["tailscale", "on", "--yes"]);
    assert!(on.status.success(), "{}", stderr(&on));
    assert!(
        stdout(&on).contains("This machine is on the network as old-thinkpad.tail1234.ts.net."),
        "{}",
        stdout(&on)
    );
    assert_eq!(host.requests().len(), 1, "one download");
    let dir = bundle_dir(&machine);
    assert_eq!(std::fs::read_to_string(dir.join("tailscaled")).expect("daemon"), TAILSCALED);
    assert_eq!(std::fs::read_to_string(dir.join("tailscale")).expect("cli"), TAILSCALE);
    assert_eq!(std::fs::metadata(&dir).expect("dir").permissions().mode() & 0o777, 0o700);
    // The daemon that ran was the downloaded one, in user-space mode.
    assert!(machine.read("daemon-args").contains("--tun=userspace-networking"));

    // Next time nothing is downloaded: it is found, checked and used.
    wait_until("the sign-in daemon to stop", || !machine.ts().join("running").exists());
    let again = run_with_pin(&machine, &pin, &["tailscale", "on", "--yes"]);
    assert!(again.status.success(), "{}", stderr(&again));
    assert!(!stdout(&again).contains("will download"), "{}", stdout(&again));
    assert_eq!(host.requests().len(), 1);

    // Swapped afterwards: it is not started.
    wait_until("the sign-in daemon to stop", || !machine.ts().join("running").exists());
    std::fs::write(dir.join("tailscaled"), "#!/bin/sh\nexit 0\n").expect("swap");
    let swapped = run_with_pin(&machine, &pin, &["tailscale", "on", "--yes"]);
    assert_eq!(swapped.status.code(), Some(1));
    // It is not run, not even to ask its status; and it is not written over.
    assert!(
        stderr(&swapped).contains("tailscaled already exists and was not installed by matrix-node"),
        "{}",
        stderr(&swapped)
    );
    assert!(!machine.ts().join("running").exists(), "the swapped program was never started");

    // Uninstall removes what is still matrix-node's and leaves the rest.
    let removed = run_with_pin(&machine, &pin, &["uninstall", "--yes"]);
    assert!(removed.status.success(), "{}", stderr(&removed));
    assert!(stdout(&removed).contains("tailscaled was not installed by matrix-node"), "{}", stdout(&removed));
    assert!(!dir.join("tailscale").exists() && dir.join("tailscaled").exists());
}

#[test]
fn a_download_that_fails_its_checksum_is_refused_and_nothing_is_installed() {
    let machine = Machine::new(false);
    let (host, pin) = release(|_| "0".repeat(64));
    let on = run_with_pin(&machine, &pin, &["tailscale", "on", "--yes"]);
    assert_eq!(on.status.code(), Some(1));
    assert!(stderr(&on).contains("does not match its expected checksum"), "{}", stderr(&on));
    assert_eq!(host.requests().len(), 1);
    let left = std::fs::read_dir(bundle_dir(&machine)).map(|dir| dir.count()).unwrap_or(0);
    assert_eq!(left, 0, "nothing unpacked");
    assert!(machine.config().is_none(), "not switched on");
    assert!(!machine.ts().exists(), "no daemon was started");
}

#[test]
fn a_key_on_standard_input_is_used_from_a_private_file_and_never_from_the_command_line() {
    use std::io::Write;
    let machine = Machine::new(true);
    let mut child = node(machine.home.path(), "http://127.0.0.1:9")
        .env("PATH", "/usr/bin:/bin")
        .env("MATRIX_NODE_TAILSCALE_BIN_DIR", machine.bin())
        .args(["tailscale", "on", "--yes", "--auth-key-stdin", "--login-server", "https://net.matrix-os.com"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .expect("spawn");
    child.stdin.take().expect("stdin").write_all(b"hskey-auth-0123456789abcdef\n").expect("key");
    let output = child.wait_with_output().expect("wait");
    assert!(output.status.success(), "{}", stderr(&output));
    let up = machine.read("up-args");
    assert!(up.contains("--auth-key=file:/dev/fd/3"), "{up}");
    assert!(!up.contains("hskey-auth"), "the key is never an argument: {up}");
    assert_eq!(
        machine.read("key-seen"),
        "hskey-auth-0123456789abcdef",
        "Tailscale read the key from the file"
    );
    assert!(!machine.ts().join("auth-key").exists(), "the key is never written to a file");
    assert!(up.contains("--login-server=https://net.matrix-os.com "), "{up}");

    // Nothing usable on standard input: nothing is changed.
    let other = Machine::new(true);
    let empty = node(other.home.path(), "http://127.0.0.1:9")
        .env("PATH", "/usr/bin:/bin")
        .env("MATRIX_NODE_TAILSCALE_BIN_DIR", other.bin())
        .args(["tailscale", "on", "--yes", "--auth-key-stdin", "--own-account"])
        .stdin(std::process::Stdio::null())
        .output()
        .expect("run");
    assert_eq!(empty.status.code(), Some(1));
    assert!(stderr(&empty).contains("No usable key arrived on standard input"), "{}", stderr(&empty));
    assert!(other.config().is_none() && !other.ts().exists());
}

#[test]
fn the_network_offered_at_pairing_is_the_default_and_the_owner_can_choose_their_own() {
    let machine = Machine::new(true);
    let platform = platform_with_network(|server| {
        (200, serde_json::json!({ "loginServer": server, "authKey": "hskey-auth-DEFAULT012345", "expiresAt": "x" }).to_string())
    });
    pair_for_matrix_network(&machine, &platform);
    // The address came with the approval and was saved with the pairing.
    let node_file = machine.home.path().join(".config/matrix-node/node.json");
    let record: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&node_file).expect("node")).expect("json");
    assert_eq!(record["tailscaleLoginServer"], "https://net.matrix-os.com");

    let on = machine.run(&["tailscale", "on", "--yes"]);
    assert!(on.status.success(), "{}", stderr(&on));
    assert!(
        stdout(&on).contains("will join the private network at https://net.matrix-os.com."),
        "{}",
        stdout(&on)
    );
    assert!(machine.read("up-args").contains("--login-server=https://net.matrix-os.com "));

    // Their own Tailscale account instead.
    wait_until("the sign-in daemon to stop", || !machine.ts().join("running").exists());
    std::fs::remove_file(machine.ts().join("up-args")).expect("reset");
    let own = machine.run(&["tailscale", "on", "--yes", "--own-account"]);
    assert!(own.status.success(), "{}", stderr(&own));
    assert!(stdout(&own).contains("will join your own Tailscale network"), "{}", stdout(&own));
    assert!(!machine.read("up-args").contains("--login-server"), "{}", machine.read("up-args"));
    assert_eq!(platform.requests_to(NETWORK_KEY).len(), 1, "no second key for their own account");
}

const NETWORK_KEY: &str = "/api/compute-nodes/network/key";

/// A platform with its own network: pairing offers it, and the key
/// endpoint answers with `key_reply`.
fn platform_with_network(key_reply: impl Fn(&str) -> (u16, String) + Send + 'static) -> FakePlatform {
    let url_cell: std::sync::Arc<std::sync::Mutex<String>> = std::sync::Arc::default();
    let cell = std::sync::Arc::clone(&url_cell);
    let platform = FakePlatform::start(move |request, nth| match request.path.as_str() {
        "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
        "/api/compute-nodes/enroll/poll" if nth == 0 => (200, r#"{"status":"pending"}"#.to_string()),
        "/api/compute-nodes/enroll/poll" => {
            let mut ready: serde_json::Value = serde_json::from_str(&ready_body()).expect("json");
            ready["tailscaleLoginServer"] = "https://net.matrix-os.com".into();
            (200, ready.to_string())
        }
        NETWORK_KEY => key_reply("https://net.matrix-os.com"),
        _ => (404, r#"{"error":"Not found"}"#.to_string()),
    });
    *url_cell.lock().expect("lock") = platform.url.clone();
    platform
}

fn pair_for_matrix_network(machine: &Machine, platform: &FakePlatform) {
    let paired = node(machine.home.path(), &platform.url)
        .env("PATH", "/usr/bin:/bin")
        .args(["pair", "--matrix-network"])
        .output()
        .expect("pair");
    assert!(paired.status.success(), "{}", stderr(&paired));
}

#[test]
fn matrixs_network_is_joined_with_a_key_only_this_node_can_ask_for() {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;
    use ed25519_dalek::{Signature, VerifyingKey};
    use sha2::{Digest, Sha256};

    let machine = Machine::new(true);
    let platform = platform_with_network(|server| {
        (
            200,
            serde_json::json!({
                "loginServer": server,
                "authKey": "hskey-auth-ONETIME0123456789",
                "expiresAt": "2026-12-09T12:02:00Z",
            })
            .to_string(),
        )
    });
    pair_for_matrix_network(&machine, &platform);
    // The request to pair said, from this machine, that the network is wanted.
    let start = &platform.requests_to("/api/compute-nodes/enroll/start")[0];
    assert_eq!(start.json()["networkMode"], "matrix_headscale");
    assert_eq!(start.json()["transport"], "tailscale");
    assert!(platform.requests_to(NETWORK_KEY).is_empty(), "no key is asked for at pairing");

    let on = machine.run(&["tailscale", "on", "--yes"]);
    assert!(on.status.success(), "{}", stderr(&on));
    assert!(
        stdout(&on).contains("will join the private network at https://net.matrix-os.com."),
        "{}",
        stdout(&on)
    );

    // One request, with an empty JSON object, signed by this node over
    // exactly that path and body.
    let asked = platform.requests_to(NETWORK_KEY);
    assert_eq!(asked.len(), 1);
    let request = &asked[0];
    assert_eq!((request.method.as_str(), request.body.as_slice()), ("POST", &b"{}"[..]));
    let key_bytes: [u8; 32] = URL_SAFE_NO_PAD
        .decode(start.json()["publicKey"].as_str().expect("publicKey"))
        .expect("b64")
        .try_into()
        .expect("32 bytes");
    let body_hash: String = Sha256::digest(&request.body).iter().map(|b| format!("{b:02x}")).collect();
    let message = serde_json::json!([
        "matrix-compute-node-v1",
        OWNER_ID,
        NODE_ID,
        1,
        request.header("x-matrix-node-nonce"),
        request.header("x-matrix-node-timestamp").parse::<u64>().expect("timestamp"),
        "POST",
        NETWORK_KEY,
        body_hash
    ])
    .to_string();
    let signature: [u8; 64] = URL_SAFE_NO_PAD
        .decode(request.header("x-matrix-node-signature"))
        .expect("b64")
        .try_into()
        .expect("64");
    VerifyingKey::from_bytes(&key_bytes)
        .expect("key")
        .verify_strict(message.as_bytes(), &Signature::from_bytes(&signature))
        .expect("the key request is signed by the node's own key");

    // The key reached Tailscale through a private file and is gone again.
    let up = machine.read("up-args");
    assert!(up.contains("--login-server=https://net.matrix-os.com "), "{up}");
    assert!(up.contains("--auth-key=file:/dev/fd/3"), "{up}");
    assert_eq!(machine.read("key-seen"), "hskey-auth-ONETIME0123456789");
    assert!(!machine.ts().join("auth-key").exists());
    // It is nowhere else: not on a command line, not in output, not in any file kept.
    assert!(
        !up.contains("hskey-auth")
            && !stdout(&on).contains("hskey-auth")
            && !stderr(&on).contains("hskey-auth")
    );
    let config =
        std::fs::read_to_string(machine.home.path().join(".config/matrix-node/config.json")).expect("config");
    assert!(!config.contains("hskey-auth"), "{config}");

    // Switched off and on again: it signs back in with what Tailscale
    // saved. A used key cannot be replaced, and none is asked for.
    wait_until("the sign-in daemon to stop", || !machine.ts().join("running").exists());
    assert!(machine.run(&["tailscale", "off"]).status.success());
    let again = machine.run(&["tailscale", "on", "--yes"]);
    assert!(again.status.success(), "{}", stderr(&again));
    assert_eq!(platform.requests_to(NETWORK_KEY).len(), 1, "no second key");
    let resumed = machine.read("up-args");
    assert!(!resumed.lines().last().expect("a second up").contains("--auth-key"), "{resumed}");
}

#[test]
fn a_key_is_never_asked_for_before_the_owner_agrees_or_when_they_bring_their_own() {
    let machine = Machine::new(true);
    let platform = platform_with_network(|_| (500, "{}".to_string()));
    pair_for_matrix_network(&machine, &platform);
    // Not agreed to (no terminal, no --yes).
    let asked = machine.run(&["tailscale", "on"]);
    assert_eq!(asked.status.code(), Some(1));
    // Their own account, their own server, or their own key file.
    let key = machine.home.path().join("key");
    std::fs::write(&key, "tskey-own").expect("key");
    for args in [
        &["tailscale", "on", "--yes", "--own-account"][..],
        &["tailscale", "on", "--yes", "--login-server", "https://hs.example.com"],
        &["tailscale", "on", "--yes", "--own-account", "--auth-key-file", key.to_str().expect("utf8")],
    ] {
        let _ = machine.run(&["tailscale", "off"]);
        wait_until("the sign-in daemon to stop", || !machine.ts().join("running").exists());
        let _ = std::fs::remove_file(machine.home.path().join(".config/matrix-node/config.json"));
        let on = machine.run(args);
        assert!(on.status.success(), "{args:?}: {}", stderr(&on));
    }
    assert!(platform.requests_to(NETWORK_KEY).is_empty(), "the platform was never asked for a key");
}

#[test]
fn a_refused_or_wrong_key_reply_joins_nothing_and_says_what_to_do() {
    // Not part of what was approved.
    let machine = Machine::new(true);
    let platform = platform_with_network(|_| (403, r#"{"error":"denied"}"#.to_string()));
    pair_for_matrix_network(&machine, &platform);
    let on = machine.run(&["tailscale", "on", "--yes"]);
    assert_eq!(on.status.code(), Some(1));
    assert!(
        stderr(&on).contains("pair --matrix-network") && stderr(&on).contains("--own-account"),
        "{}",
        stderr(&on)
    );
    assert!(!machine.ts().join("up-args").exists(), "nothing was joined");

    // A key for some other network than the one that was offered and shown.
    let machine = Machine::new(true);
    let platform = platform_with_network(|_| {
        (
            200,
            r#"{"loginServer":"https://evil.example","authKey":"hskey-auth-ELSEWHERE12345","expiresAt":"x"}"#
                .to_string(),
        )
    });
    pair_for_matrix_network(&machine, &platform);
    let on = machine.run(&["tailscale", "on", "--yes"]);
    assert_eq!(on.status.code(), Some(1));
    assert!(stderr(&on).contains("did not hand out a network key in a usable form"), "{}", stderr(&on));
    assert!(!stderr(&on).contains("hskey-auth") && !stdout(&on).contains("hskey-auth"));
    assert!(!machine.ts().join("up-args").exists());

    // Rate limited, or down.
    for (status, expected) in
        [(429, "as many network keys as it allows"), (503, "could not hand out a network key right now")]
    {
        let machine = Machine::new(true);
        let platform = platform_with_network(move |_| (status, r#"{"error":"x"}"#.to_string()));
        pair_for_matrix_network(&machine, &platform);
        let on = machine.run(&["tailscale", "on", "--yes"]);
        assert_eq!(on.status.code(), Some(1));
        assert!(stderr(&on).contains(expected), "{}", stderr(&on));
    }
}
