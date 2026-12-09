use super::*;
use ed25519_dalek::{Signer, SigningKey};

const TARGET: &str = "x86_64-unknown-linux-musl";

fn signing_key() -> SigningKey {
    SigningKey::from_bytes(&DEV_RELEASE_SEED)
}

fn sign(bytes: &[u8]) -> String {
    let mut message = RELEASE_SIGNING_DOMAIN.to_vec();
    message.extend_from_slice(bytes);
    STANDARD.encode(signing_key().sign(&message).to_bytes())
}

fn manifest_json(version: &str, channel: &str) -> String {
    json!({
        "version": version,
        "channel": channel,
        "publishedAt": "2026-12-08T18:00:00Z",
        "targets": { TARGET: { "url": format!("{version}/matrix-node-{TARGET}.tar.gz"), "sha256": "a".repeat(64), "size": 1234 } }
    })
    .to_string()
}

fn manifest(version: &str) -> Manifest {
    serde_json::from_str(&manifest_json(version, "stable")).unwrap()
}

#[test]
fn a_correctly_signed_manifest_is_accepted() {
    let bytes = manifest_json("0.2.0", "stable");
    let manifest =
        verify_manifest(bytes.as_bytes(), &sign(bytes.as_bytes()), &signing_key().verifying_key()).unwrap();
    assert_eq!(manifest.version, "0.2.0");
    assert_eq!(manifest.channel, Channel::Stable);
    assert_eq!(manifest.targets[TARGET].size, 1234);
    // Whitespace around the signature file's content is fine.
    let padded = format!("{}\n", sign(bytes.as_bytes()));
    assert!(verify_manifest(bytes.as_bytes(), &padded, &signing_key().verifying_key()).is_ok());
}

#[test]
fn any_tampering_or_wrong_key_is_refused() {
    let bytes = manifest_json("0.2.0", "stable");
    let key = signing_key().verifying_key();
    let signature = sign(bytes.as_bytes());
    let tampered = bytes.replace("0.2.0", "9.9.9");
    assert!(verify_manifest(tampered.as_bytes(), &signature, &key).is_err());
    assert!(verify_manifest(bytes.as_bytes(), "", &key).is_err());
    assert!(verify_manifest(bytes.as_bytes(), "not base64!", &key).is_err());
    assert!(verify_manifest(bytes.as_bytes(), &STANDARD.encode([0u8; 64]), &key).is_err());
    let other = SigningKey::from_bytes(&[7u8; 32]).verifying_key();
    assert!(verify_manifest(bytes.as_bytes(), &signature, &other).is_err());
    // A signature made without the release domain is not a release signature.
    let bare = STANDARD.encode(signing_key().sign(bytes.as_bytes()).to_bytes());
    assert!(verify_manifest(bytes.as_bytes(), &bare, &key).is_err());
}

#[test]
fn only_a_newer_version_for_this_target_and_channel_is_selected() {
    let selected = select(&manifest("0.2.0"), Channel::Stable, TARGET, "0.1.0").unwrap().unwrap();
    assert_eq!(selected.path, format!("0.2.0/matrix-node-{TARGET}.tar.gz"));
    assert_eq!(select(&manifest("0.1.0"), Channel::Stable, TARGET, "0.1.0").unwrap(), None, "same version");
    assert_eq!(
        select(&manifest("0.0.9"), Channel::Stable, TARGET, "0.1.0").unwrap(),
        None,
        "a downgrade is never offered"
    );
    assert!(select(&manifest("0.2.0"), Channel::Preview, TARGET, "0.1.0").is_err(), "wrong channel");
    let message = select(&manifest("0.2.0"), Channel::Stable, "riscv64gc-unknown-linux-gnu", "0.1.0")
        .unwrap_err()
        .to_string();
    assert!(message.contains("no build for this machine"), "{message}");
}

#[test]
fn a_manifest_cannot_point_the_download_elsewhere() {
    let cases = [
        ("url", json!("https://evil.example/matrix-node.tar.gz")),
        ("url", json!("../../etc/passwd")),
        ("url", json!(format!("0.1.0/matrix-node-{TARGET}.tar.gz"))),
        ("sha256", json!("A".repeat(64))),
        ("sha256", json!("abc")),
        ("size", json!(0)),
        ("size", json!(MAX_ARCHIVE_BYTES + 1)),
    ];
    for (field, value) in cases {
        let mut raw: serde_json::Value = serde_json::from_str(&manifest_json("0.2.0", "stable")).unwrap();
        raw["targets"][TARGET][field] = value.clone();
        let manifest: Manifest = serde_json::from_value(raw).unwrap();
        assert!(select(&manifest, Channel::Stable, TARGET, "0.1.0").is_err(), "{field} = {value}");
    }
    let bad_version: Manifest = serde_json::from_str(&manifest_json("latest", "stable")).unwrap();
    assert!(select(&bad_version, Channel::Stable, TARGET, "0.1.0").is_err());
}

#[test]
fn release_url_rules() {
    assert_eq!(normalize_release_url(DEFAULT_RELEASE_URL).unwrap(), DEFAULT_RELEASE_URL);
    assert_eq!(normalize_release_url("http://127.0.0.1:8099/node/").unwrap(), "http://127.0.0.1:8099/node");
    assert_eq!(normalize_release_url("https://cdn.example").unwrap(), "https://cdn.example");
    for bad in [
        "http://cdn.example/node",
        "https://cdn.example/a/../b",
        "https://cdn.example/a//b",
        "https://cdn.example/a?x=1",
        "ftp://x/y",
        "cdn.example/node",
        "",
    ] {
        assert!(normalize_release_url(bad).is_err(), "{bad:?}");
    }
}

fn tar_gz(entries: &[(&str, &[u8], tar::EntryType)]) -> Vec<u8> {
    let mut builder =
        tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    for (name, data, kind) in entries {
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o755);
        header.set_entry_type(*kind);
        // Write the name bytes directly so hostile names can be built.
        let raw = header.as_gnu_mut().unwrap();
        raw.name[..name.len()].copy_from_slice(name.as_bytes());
        header.set_cksum();
        builder.append(&header, *data).unwrap();
    }
    builder.into_inner().unwrap().finish().unwrap()
}

#[test]
fn extraction_takes_only_the_binary_and_ignores_everything_else() {
    use std::os::unix::fs::MetadataExt;
    let dir = tempfile::tempdir().unwrap();
    let archive = dir.path().join("a.tar.gz");
    let regular = tar::EntryType::Regular;
    std::fs::write(
        &archive,
        tar_gz(&[
            ("../../escape", b"evil", regular),
            ("/etc/cron.d/x", b"evil", regular),
            ("README.md", b"docs", regular),
            ("matrix-node", b"#!/bin/sh\necho new\n", regular),
        ]),
    )
    .unwrap();
    let dest = dir.path().join("out/.matrix-node.new");
    std::fs::create_dir(dir.path().join("out")).unwrap();
    extract_binary(std::fs::File::open(&archive).unwrap(), &dest).unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), b"#!/bin/sh\necho new\n");
    assert_eq!(std::fs::metadata(&dest).unwrap().mode() & 0o777, 0o755);
    let names: Vec<_> =
        std::fs::read_dir(dir.path().join("out")).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names.len(), 1, "nothing but the binary was written: {names:?}");
    assert!(!dir.path().join("escape").exists());
    // The destination is created new: an existing file is never overwritten.
    assert!(extract_binary(std::fs::File::open(&archive).unwrap(), &dest).is_err());
}

#[test]
fn archives_without_a_real_binary_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("no binary", tar_gz(&[("README.md", b"docs", tar::EntryType::Regular)])),
        ("binary is a symlink", tar_gz(&[("matrix-node", b"", tar::EntryType::Symlink)])),
        ("binary is a directory", tar_gz(&[("matrix-node", b"", tar::EntryType::Directory)])),
        ("empty binary", tar_gz(&[("matrix-node", b"", tar::EntryType::Regular)])),
        ("nested name", tar_gz(&[("bin/matrix-node", b"x", tar::EntryType::Regular)])),
        (
            "two binaries",
            tar_gz(&[
                ("matrix-node", b"first", tar::EntryType::Regular),
                ("matrix-node", b"second", tar::EntryType::Regular),
            ]),
        ),
        ("cut off after the binary", {
            let whole = tar_gz(&[("matrix-node", b"0123456789", tar::EntryType::Regular)]);
            whole[..whole.len() - 6].to_vec()
        }),
        ("not gzip", b"plain text".to_vec()),
        ("truncated", tar_gz(&[("matrix-node", b"0123456789", tar::EntryType::Regular)])[..20].to_vec()),
    ];
    for (name, bytes) in cases {
        let archive = dir.path().join("a.tar.gz");
        std::fs::write(&archive, bytes).unwrap();
        let dest = dir.path().join(".matrix-node.new");
        assert!(extract_binary(std::fs::File::open(&archive).unwrap(), &dest).is_err(), "{name}");
        assert!(!dest.exists(), "{name}: nothing may be left behind");
    }
}

/// Records what the updater asked of the service.
struct FakeControl {
    running: Running,
    restart_ok: bool,
    healthy: bool,
    calls: Vec<String>,
}

impl ServiceControl for FakeControl {
    fn running(&mut self) -> Result<Running> {
        Ok(self.running)
    }

    fn restart(&mut self) -> Result<()> {
        self.calls.push("restart".to_string());
        if self.restart_ok {
            Ok(())
        } else {
            Err(Error::local("the service manager said no"))
        }
    }

    fn wait_healthy(&mut self, version: &str, wait: Duration) -> Result<bool> {
        self.calls.push(format!("wait {version} {}s", wait.as_secs()));
        Ok(self.healthy)
    }
}

fn staged_install(root: &Path) -> NodePaths {
    let paths = NodePaths {
        config_dir: root.join("config"),
        state_dir: root.join("state"),
        bin_dir: root.join("bin"),
    };
    std::fs::create_dir_all(&paths.bin_dir).unwrap();
    std::fs::write(paths.binary(), "old").unwrap();
    std::fs::write(paths.staged_binary(), "new").unwrap();
    paths
}

fn read(path: PathBuf) -> String {
    std::fs::read_to_string(path).unwrap()
}

#[test]
fn a_healthy_restart_keeps_the_new_binary_and_the_old_one_as_previous() {
    let root = tempfile::tempdir().unwrap();
    let paths = staged_install(root.path());
    let mut control =
        FakeControl { running: Running::Managed, restart_ok: true, healthy: true, calls: vec![] };
    let swapped = swap_and_verify(&paths, "0.2.0", &mut control, Duration::from_secs(30)).unwrap();
    assert_eq!(swapped, Swapped::Restarted);
    assert_eq!(read(paths.binary()), "new");
    assert_eq!(read(paths.previous_binary()), "old");
    assert!(!paths.staged_binary().exists());
    assert_eq!(control.calls, vec!["restart", "wait 0.2.0 30s"]);
}

#[test]
fn an_unhealthy_new_version_is_rolled_back_and_the_old_one_restarted() {
    let root = tempfile::tempdir().unwrap();
    let paths = staged_install(root.path());
    let mut control =
        FakeControl { running: Running::Managed, restart_ok: true, healthy: false, calls: vec![] };
    // An older rollback copy already exists: a failed attempt must not
    // use it up.
    std::fs::write(paths.previous_binary(), "older").unwrap();
    let Swapped::RolledBack(message) =
        swap_and_verify(&paths, "0.2.0", &mut control, Duration::from_secs(30)).unwrap()
    else {
        panic!("an unhealthy version must be rolled back");
    };
    assert_eq!(read(paths.previous_binary()), "older", "the existing rollback copy is untouched");
    std::fs::remove_file(paths.previous_binary()).unwrap();
    assert!(message.contains("did not come up healthy within 30 s"), "{message}");
    assert!(message.contains("previous version was put back"), "{message}");
    assert_eq!(read(paths.binary()), "old", "the old binary is back in place");
    assert_eq!(control.calls, vec!["restart", "wait 0.2.0 30s", "restart"]);
    let leftovers: Vec<_> =
        std::fs::read_dir(&paths.bin_dir).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(leftovers, vec![std::ffi::OsString::from("matrix-node")], "no stray files after a rollback");
}

#[test]
fn a_restart_that_fails_also_rolls_back_and_says_how_to_start_again() {
    let root = tempfile::tempdir().unwrap();
    let paths = staged_install(root.path());
    let mut control =
        FakeControl { running: Running::Managed, restart_ok: false, healthy: true, calls: vec![] };
    let Swapped::RolledBack(message) =
        swap_and_verify(&paths, "0.2.0", &mut control, Duration::from_secs(30)).unwrap()
    else {
        panic!("a version that cannot be restarted must be rolled back");
    };
    assert!(message.contains("could not be restarted"), "{message}");
    assert!(message.contains("matrix-node start"), "{message}");
    assert_eq!(read(paths.binary()), "old");
}

#[test]
fn a_stopped_or_hand_started_node_is_swapped_without_a_restart() {
    for (running, expected) in
        [(Running::No, Swapped::NotRunning), (Running::Unmanaged, Swapped::RestartByHand)]
    {
        let root = tempfile::tempdir().unwrap();
        let paths = staged_install(root.path());
        let mut control = FakeControl { running, restart_ok: true, healthy: true, calls: vec![] };
        assert_eq!(
            swap_and_verify(&paths, "0.2.0", &mut control, Duration::from_secs(30)).unwrap(),
            expected
        );
        assert_eq!(read(paths.binary()), "new");
        assert_eq!(read(paths.previous_binary()), "old");
        assert!(control.calls.is_empty());
    }
}

/// What the release workflow must publish, signed here with the
/// development key so the TypeScript side can verify a real signature.
#[test]
fn a_signed_manifest_matches_the_shared_fixture() {
    let manifest = manifest_json("0.2.0", "stable");
    let signature = sign(manifest.as_bytes());
    verify_manifest(manifest.as_bytes(), &signature, &signing_key().verifying_key()).unwrap();
    crate::fixtures::check(
        "release-manifest.json",
        &json!({
            "publicKey": URL_SAFE_NO_PAD.encode(signing_key().verifying_key().as_bytes()),
            "manifest": manifest,
            "signature": signature,
        }),
    );
}

#[test]
fn debug_builds_verify_with_the_dev_key() {
    assert_eq!(release_key(), Some(signing_key().verifying_key()));
}

fn sha(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes()).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// An update that died right after the new binary went in: the record
/// still names it as pending, and the rollback slot still holds the copy
/// from the update before.
fn interrupted_update(root: &Path) -> NodePaths {
    let paths = staged_install(root);
    std::fs::remove_file(paths.staged_binary()).unwrap();
    std::fs::write(paths.binary(), "new").unwrap();
    std::fs::write(paths.previous_binary(), "older").unwrap();
    fsutil::ensure_private_dir(&paths.config_dir).unwrap();
    // Whatever the umask of the test run, only the owner may write here.
    std::fs::set_permissions(&paths.bin_dir, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    InstallRecord {
        manager: Manager::Builtin,
        binary_sha256: sha("old"),
        version: "0.1.0".to_string(),
        previous_sha256: Some(sha("older")),
        previous_version: Some("0.0.9".to_string()),
        service_file: None,
        service_sha256: None,
        pending_sha256: Some(sha("new")),
        pending_version: Some("0.2.0".to_string()),
        state_dir: None,
        herdr_core: None,
    }
    .save(&paths)
    .unwrap();
    paths
}

#[test]
fn an_update_interrupted_mid_swap_is_repaired_from_the_recovery_copy() {
    let root = tempfile::tempdir().unwrap();
    let paths = interrupted_update(root.path());
    std::fs::write(paths.recovery_binary(), "old").unwrap();
    let record = verified_install(&paths).unwrap();
    assert_eq!((record.version.as_str(), record.previous_version.as_deref()), ("0.2.0", Some("0.1.0")));
    assert_eq!(read(paths.previous_binary()), "old");
    assert!(!paths.recovery_binary().exists());
    // Repaired for good: the next command sees a settled record.
    assert_eq!(InstallRecord::load(&paths).unwrap().unwrap(), record);
    assert_eq!(verified_install(&paths).unwrap(), record);
}

#[test]
fn without_a_recovery_copy_the_rollback_slot_keeps_what_it_really_holds() {
    let root = tempfile::tempdir().unwrap();
    let paths = interrupted_update(root.path());
    let record = verified_install(&paths).unwrap();
    assert_eq!((record.version.as_str(), record.previous_version.as_deref()), ("0.2.0", Some("0.0.9")));
    assert_eq!(record.previous_sha256, Some(sha("older")));
    assert_eq!(read(paths.previous_binary()), "older");
}

#[test]
fn an_unknown_file_in_the_rollback_slot_still_stops_a_repair() {
    let root = tempfile::tempdir().unwrap();
    let paths = interrupted_update(root.path());
    std::fs::write(paths.recovery_binary(), "old").unwrap();
    std::fs::write(paths.previous_binary(), "the owner's file").unwrap();
    let err = verified_install(&paths).unwrap_err();
    assert!(err.to_string().contains("not a copy matrix-node kept"), "{err}");
    assert_eq!(read(paths.previous_binary()), "the owner's file");
}

#[test]
fn a_first_update_interrupted_mid_swap_still_gets_its_rollback_copy() {
    let root = tempfile::tempdir().unwrap();
    let paths = interrupted_update(root.path());
    // A first update: nothing was ever kept in the rollback slot.
    std::fs::remove_file(paths.previous_binary()).unwrap();
    let first = InstallRecord {
        previous_sha256: None,
        previous_version: None,
        ..InstallRecord::load(&paths).unwrap().unwrap()
    };
    first.save(&paths).unwrap();
    std::fs::write(paths.recovery_binary(), "old").unwrap();
    let record = verified_install(&paths).unwrap();
    assert_eq!((record.version.as_str(), record.previous_version.as_deref()), ("0.2.0", Some("0.1.0")));
    assert_eq!(read(paths.previous_binary()), "old");
}
