//! herdr-core, end to end: the real binary installs a pinned release from
//! a fake release host and keeps it started. Debug builds take the pin
//! from the environment; release builds only use the one compiled in, so
//! these tests need a debug build.
#![cfg(debug_assertions)]
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::io::Write;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Output;
use std::time::{Duration, Instant};

use common::*;
use sha2::{Digest, Sha256};

const ARCHIVE_PATH: &str = "/core/0.1.23/herdr-core-test.tar.gz";

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn tar_gz(name: &str, contents: &[u8]) -> Vec<u8> {
    let mut builder =
        tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    let mut header = tar::Header::new_gnu();
    header.set_size(contents.len() as u64);
    header.set_mode(0o755);
    header.set_cksum();
    builder.append_data(&mut header, name, contents).expect("append");
    let mut encoder = builder.into_inner().expect("tar");
    encoder.flush().expect("flush");
    encoder.finish().expect("gzip")
}

/// A stand-in core: `server start` records how it was started and returns,
/// as the real one does once its detached server is up.
fn fake_core(marker: &Path) -> Vec<u8> {
    format!(
        "#!/bin/sh\n\
         if [ \"$1 $2\" = \"server start\" ]; then\n\
         \x20 echo \"session=$HC_SESSION runtime=$XDG_RUNTIME_DIR node_state=${{MATRIX_NODE_STATE_DIR:-unset}}\" >> '{}'\n\
         \x20 exit 0\n\
         fi\n\
         exit 1\n",
        marker.display()
    )
    .into_bytes()
}

fn release_host(archive: Vec<u8>) -> FakePlatform {
    FakePlatform::start_bytes(move |request, _| {
        if request.path == ARCHIVE_PATH {
            (200, archive.clone())
        } else {
            (404, b"not found".to_vec())
        }
    })
}

fn pin(host: &FakePlatform, sha256: &str) -> String {
    serde_json::json!({ "version": "0.1.23", "baseUrl": host.url, "path": ARCHIVE_PATH, "sha256": sha256 })
        .to_string()
}

fn svc(home: &Path, platform_url: &str, pin: &str, args: &[&str]) -> Output {
    node(home, platform_url)
        .env("MATRIX_NODE_SERVICE_MANAGER", "none")
        .env("PATH", "/usr/bin:/bin")
        .env("MATRIX_NODE_HERDR_CORE_PIN", pin)
        .args(args)
        .output()
        .expect("run matrix-node")
}

struct Cleanup(PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = svc(&self.0, "http://127.0.0.1:9", "none", &["stop"]);
    }
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn core_file(home: &Path) -> PathBuf {
    home.join(".local/share/matrix-node/herdr-core/herdr-core")
}

fn record(home: &Path) -> serde_json::Value {
    serde_json::from_slice(&std::fs::read(home.join(".config/matrix-node/install.json")).expect("record"))
        .expect("json")
}

#[test]
fn install_fetches_the_pinned_core_the_node_starts_it_and_uninstall_removes_it() {
    let home = tempfile::tempdir().expect("home");
    // A home directory nobody else can write to, whatever the umask here.
    std::fs::set_permissions(home.path(), std::os::unix::fs::PermissionsExt::from_mode(0o700))
        .expect("chmod");
    let _cleanup = Cleanup(home.path().to_path_buf());
    let platform = approving_platform();
    pair(home.path(), &platform);
    let marker = home.path().join("core-started");
    let core = fake_core(&marker);
    let archive = tar_gz("herdr-core", &core);
    let host = release_host(archive.clone());
    let pin = pin(&host, &sha256_hex(&archive));

    let install = svc(home.path(), &platform.url, &pin, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    assert!(!stdout(&install).contains("herdr-core"), "nothing to note: {}", stdout(&install));
    let file = core_file(home.path());
    assert_eq!(std::fs::read(&file).expect("core"), core);
    assert_eq!(std::fs::metadata(&file).expect("stat").mode() & 0o777, 0o755);
    assert_eq!(std::fs::metadata(file.parent().expect("dir")).expect("stat").mode() & 0o777, 0o700);
    let saved = record(home.path());
    assert_eq!(saved["herdrCore"]["version"], "0.1.23");
    assert_eq!(saved["herdrCore"]["sha256"], sha256_hex(&core));
    assert_eq!(host.requests().len(), 1, "one download");

    // The running node starts it, in its own session and directories, and
    // without the node's own settings in its environment.
    wait_until("the node to start herdr-core", || marker.exists());
    let started = std::fs::read_to_string(&marker).expect("marker");
    let runtime = home.path().join(".local/state/matrix-node/herdr/run");
    assert!(
        started.starts_with(&format!("session=mx runtime={} node_state=unset", runtime.display())),
        "{started}"
    );

    // Nothing listens (the stand-in only records), so it reads as stopped.
    let shown = svc(home.path(), &platform.url, &pin, &["herdr-core"]);
    assert_eq!(stdout(&shown), "herdr-core is installed and not running. The node starts it.\n");

    // Installing again fetches nothing.
    let again = svc(home.path(), &platform.url, &pin, &["install"]);
    assert!(again.status.success(), "{}", stderr(&again));
    assert_eq!(host.requests().len(), 1);

    let stop = svc(home.path(), &platform.url, &pin, &["stop"]);
    assert!(stop.status.success(), "{}", stderr(&stop));
    let uninstall = svc(home.path(), &platform.url, &pin, &["uninstall", "--yes", "--keep-pairing"]);
    assert!(uninstall.status.success(), "{}", stderr(&uninstall));
    assert!(!file.exists());
    assert!(!home.path().join(".local/share/matrix-node").exists(), "its empty directories are gone");
}

#[test]
fn a_core_that_fails_its_checksum_is_not_installed_and_the_node_still_installs() {
    let home = tempfile::tempdir().expect("home");
    // A home directory nobody else can write to, whatever the umask here.
    std::fs::set_permissions(home.path(), std::os::unix::fs::PermissionsExt::from_mode(0o700))
        .expect("chmod");
    let _cleanup = Cleanup(home.path().to_path_buf());
    let platform = approving_platform();
    pair(home.path(), &platform);
    let archive = tar_gz("herdr-core", b"#!/bin/sh\nexit 0\n");
    let host = release_host(archive);
    let pin = pin(&host, &"0".repeat(64));

    let install = svc(home.path(), &platform.url, &pin, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    let text = stdout(&install);
    assert!(text.contains("Installed."), "{text}");
    assert!(text.contains("does not match its expected checksum"), "{text}");
    assert!(text.contains("Terminals are unavailable until"), "{text}");
    assert!(!core_file(home.path()).exists());
    assert!(record(home.path())["herdrCore"].is_null());

    let shown = svc(home.path(), &platform.url, &pin, &["herdr-core", "--json"]);
    let value: serde_json::Value = serde_json::from_str(&stdout(&shown)).expect("json");
    assert_eq!(value, serde_json::json!({ "state": "not_installed" }));
}

#[test]
fn a_file_of_the_owners_where_the_core_goes_is_left_alone() {
    let home = tempfile::tempdir().expect("home");
    // A home directory nobody else can write to, whatever the umask here.
    std::fs::set_permissions(home.path(), std::os::unix::fs::PermissionsExt::from_mode(0o700))
        .expect("chmod");
    let _cleanup = Cleanup(home.path().to_path_buf());
    let platform = approving_platform();
    pair(home.path(), &platform);
    let file = core_file(home.path());
    std::fs::create_dir_all(file.parent().expect("dir")).expect("mkdir");
    std::fs::write(&file, "mine").expect("write");
    let archive = tar_gz("herdr-core", b"#!/bin/sh\nexit 0\n");
    let host = release_host(archive.clone());
    let pin = pin(&host, &sha256_hex(&archive));

    let install = svc(home.path(), &platform.url, &pin, &["install"]);
    assert!(install.status.success(), "{}", stderr(&install));
    assert!(
        stdout(&install).contains("was not installed by matrix-node, so it was left alone"),
        "{}",
        stdout(&install)
    );
    assert_eq!(std::fs::read_to_string(&file).expect("file"), "mine");
    assert!(host.requests().is_empty(), "nothing was downloaded over it");

    let stop = svc(home.path(), &platform.url, &pin, &["stop"]);
    assert!(stop.status.success(), "{}", stderr(&stop));
    let uninstall = svc(home.path(), &platform.url, &pin, &["uninstall", "--yes", "--keep-pairing"]);
    assert!(uninstall.status.success(), "{}", stderr(&uninstall));
    assert_eq!(std::fs::read_to_string(&file).expect("file"), "mine");
}
