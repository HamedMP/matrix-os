//! Installing a gateway bundle, end to end: a signed manifest and a bundle
//! built here, served from a local release host. Nothing is published
//! and nothing is fetched from the real release host.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use common::*;
use ed25519_dalek::{Signer, SigningKey, VerifyingKey};
use matrix_node::computer::bundle::{self, Installed, Selected};
use matrix_node::config::Channel;
use matrix_node::http::PlatformClient;
use matrix_node::paths::NodePaths;
use matrix_node::updater::{DEV_RELEASE_SEED, RELEASE_SIGNING_DOMAIN};
use serde_json::json;
use sha2::{Digest, Sha256};

const TARGET: &str = "linux-x64";
const ENTRY_V1: &[u8] = b"console.log('gateway 1.4.0');\n";

fn key() -> VerifyingKey {
    SigningKey::from_bytes(&DEV_RELEASE_SEED).verifying_key()
}

fn sign(bytes: &[u8]) -> Vec<u8> {
    let mut message = RELEASE_SIGNING_DOMAIN.to_vec();
    message.extend_from_slice(bytes);
    STANDARD.encode(SigningKey::from_bytes(&DEV_RELEASE_SEED).sign(&message).to_bytes()).into_bytes()
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// One archive member: a path, and either file bytes or another kind of entry.
enum Member<'a> {
    File(&'a str, Vec<u8>),
    Dir(&'a str),
    Link(&'a str, &'a str),
}

fn archive(members: &[Member<'_>]) -> Vec<u8> {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    for member in members {
        let mut header = tar::Header::new_gnu();
        match member {
            Member::File(name, bytes) => {
                header.set_size(bytes.len() as u64);
                header.set_mode(if name.ends_with(".sh") { 0o755 } else { 0o644 });
                header.set_entry_type(tar::EntryType::Regular);
                // Written raw, so a test can also hold a name that a
                // careful writer would refuse.
                header.as_old_mut().name[..name.len()].copy_from_slice(name.as_bytes());
                header.set_cksum();
                tar.append(&header, bytes.as_slice()).expect("append");
            }
            Member::Dir(name) => {
                header.set_size(0);
                header.set_mode(0o755);
                header.set_entry_type(tar::EntryType::Directory);
                header.as_old_mut().name[..name.len()].copy_from_slice(name.as_bytes());
                header.set_cksum();
                tar.append(&header, &[][..]).expect("append");
            }
            Member::Link(name, to) => {
                header.set_size(0);
                header.set_mode(0o777);
                header.set_entry_type(tar::EntryType::Symlink);
                header.as_old_mut().name[..name.len()].copy_from_slice(name.as_bytes());
                header.set_link_name(to).expect("link");
                header.set_cksum();
                tar.append(&header, &[][..]).expect("append");
            }
        }
    }
    tar.into_inner().expect("tar").finish().expect("gzip")
}

fn description(version: &str) -> Vec<u8> {
    json!({"version": version, "entry": "gateway/local-entry.mjs", "node": "24", "target": TARGET})
        .to_string()
        .into_bytes()
}

/// A well-formed bundle of `version` whose entry file holds `entry`.
fn good_bundle(version: &str, entry: &[u8]) -> Vec<u8> {
    archive(&[
        Member::File("bundle.json", description(version)),
        Member::Dir("gateway"),
        Member::File("gateway/local-entry.mjs", entry.to_vec()),
        Member::File("gateway/node_modules/dep/index.js", b"export default 1;\n".to_vec()),
        Member::File("gateway/bin/tool.sh", b"#!/bin/sh\n".to_vec()),
    ])
}

/// What the release host serves, changeable while it runs.
#[derive(Default)]
struct Release {
    manifest: Vec<u8>,
    signature: Vec<u8>,
    bundles: Vec<(String, Vec<u8>)>,
}

impl Release {
    /// Publishes `bytes` as gateway `version` on the stable channel, signed.
    fn publish(&mut self, version: &str, bytes: Vec<u8>) {
        let path = format!("gateway/{version}/matrix-gateway-{TARGET}.tar.gz");
        let manifest = json!({
            // The node binary's own version: nothing newer is offered for it.
            "version": env!("CARGO_PKG_VERSION"), "channel": "stable", "targets": {},
            "gateway": {"version": version, "targets": {TARGET: {
                "url": path, "sha256": sha256(&bytes), "size": bytes.len()}}}
        })
        .to_string()
        .into_bytes();
        self.signature = sign(&manifest);
        self.manifest = manifest;
        self.bundles.push((format!("/stable/{path}"), bytes));
    }
}

fn host(release: Arc<Mutex<Release>>) -> FakePlatform {
    FakePlatform::start_bytes(move |request, _| {
        let release = release.lock().expect("lock");
        match request.path.as_str() {
            "/stable/manifest.json" => (200, release.manifest.clone()),
            "/stable/manifest.json.sig" => (200, release.signature.clone()),
            path => match release.bundles.iter().rev().find(|(served, _)| served == path) {
                Some((_, bytes)) => (200, bytes.clone()),
                None => (404, Vec::new()),
            },
        }
    })
}

/// A root nobody else can write into, with the node's folders inside it.
fn closed_root() -> (tempfile::TempDir, NodePaths, PathBuf) {
    let root = tempfile::tempdir().expect("root");
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).expect("chmod");
    let paths = NodePaths {
        config_dir: root.path().join("config"),
        state_dir: root.path().join("state"),
        bin_dir: root.path().join("bin"),
    };
    let gateway_root = root.path().join("share/matrix-node/computer/gateway");
    (root, paths, gateway_root)
}

fn entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|read| {
            read.map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned()).collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn offered(host: &FakePlatform, paths: &NodePaths) -> matrix_node::error::Result<Option<Selected>> {
    bundle::offered(&PlatformClient::new(&host.url), Channel::Stable, &key(), TARGET, &Installed::load(paths))
}

fn install(
    host: &FakePlatform,
    paths: &NodePaths,
    root: &Path,
) -> matrix_node::error::Result<bundle::Bundle> {
    let selected = offered(host, paths)?.expect("a gateway is offered");
    bundle::install(paths, &PlatformClient::new(&host.url), Channel::Stable, &selected, root)
}

/// Publishes `bytes` as 1.4.0 and tries to install it on a clean machine.
fn try_bundle(bytes: Vec<u8>) -> (String, Vec<String>, Installed) {
    let release = Arc::new(Mutex::new(Release::default()));
    release.lock().unwrap().publish("1.4.0", bytes);
    let host = host(Arc::clone(&release));
    let (_root, paths, root) = closed_root();
    let err = install(&host, &paths, &root).expect_err("refused").to_string();
    (err, entries(&root), Installed::load(&paths))
}

#[test]
fn a_signed_bundle_is_installed_updated_rolled_back_and_removed() {
    let release = Arc::new(Mutex::new(Release::default()));
    release.lock().unwrap().publish("1.4.0", good_bundle("1.4.0", ENTRY_V1));
    let host = host(Arc::clone(&release));
    let (_root, paths, root) = closed_root();

    // The node binary is already current; the gateway is taken all the same.
    let first = install(&host, &paths, &root).expect("install");
    assert_eq!(first.dir, root.join("1.4.0"));
    assert_eq!((first.version.as_str(), first.target.as_str()), ("1.4.0", TARGET));
    assert_eq!(std::fs::read(first.entry()).unwrap(), ENTRY_V1);
    assert_eq!(first.entry_sha256, sha256(ENTRY_V1));
    first.verify().expect("verified");
    assert_eq!(entries(&root), ["1.4.0"], "nothing left from staging");
    assert_eq!(std::fs::metadata(&root).unwrap().permissions().mode() & 0o777, 0o700);
    let mode = |file: &str| std::fs::metadata(first.dir.join(file)).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode("gateway/bin/tool.sh"), mode("gateway/local-entry.mjs")), (0o755, 0o644));
    assert!(first.dir.join("gateway/node_modules/dep/index.js").is_file());

    // The same manifest again offers nothing: it is not newer.
    assert_eq!(offered(&host, &paths).unwrap(), None);

    // A newer gateway replaces it, and the one before is kept.
    release.lock().unwrap().publish("1.5.0", good_bundle("1.5.0", b"console.log('gateway 1.5.0');\n"));
    let second = install(&host, &paths, &root).expect("update");
    assert_eq!(second.version, "1.5.0");
    assert_eq!(entries(&root), ["1.4.0", "1.5.0"]);
    let installed = Installed::load(&paths);
    assert_eq!(
        (installed.current, installed.previous, installed.pending),
        (Some(second.clone()), Some(first.clone()), None)
    );

    // A third: only two are kept.
    release.lock().unwrap().publish("1.6.0", good_bundle("1.6.0", b"console.log('gateway 1.6.0');\n"));
    let third = install(&host, &paths, &root).expect("update");
    assert_eq!(entries(&root), ["1.5.0", "1.6.0"]);

    // Going back is explicit, to the one bundle kept, and can be undone.
    assert_eq!(bundle::rollback(&paths).expect("rollback"), second);
    assert_eq!(Installed::load(&paths).current, Some(second.clone()));
    release.lock().unwrap().publish("1.5.1", good_bundle("1.5.1", ENTRY_V1));
    assert_eq!(offered(&host, &paths).unwrap(), None, "keep the newest installed release");
    let skipped = bundle::offered(
        &PlatformClient::new(&host.url),
        Channel::Stable,
        &key(),
        TARGET,
        &Installed::default(),
    )
    .unwrap()
    .unwrap();
    assert!(
        bundle::install(&paths, &PlatformClient::new(&host.url), Channel::Stable, &skipped, &root).is_err(),
        "a selected offer must still be newer at install time"
    );
    assert_eq!(bundle::rollback(&paths).expect("forward again"), third);

    // An old signed manifest replayed later brings nothing back.
    release.lock().unwrap().publish("1.4.0", good_bundle("1.4.0", ENTRY_V1));
    assert_eq!(offered(&host, &paths).unwrap(), None);

    // A bundle changed after it was installed is no longer started, nor rolled back to, nor removed.
    std::fs::write(second.entry(), "console.log('changed');\n").unwrap();
    assert!(second.verify().is_err());
    assert!(bundle::rollback(&paths).is_err());
    let notes = bundle::uninstall(&paths).expect("uninstall");
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert_eq!(entries(&root), ["1.5.0"]);
    assert_eq!(Installed::load(&paths), Installed::default());
}

#[test]
fn a_manifest_whose_signed_bytes_were_altered_offers_nothing() {
    let release = Arc::new(Mutex::new(Release::default()));
    release.lock().unwrap().publish("1.4.0", good_bundle("1.4.0", ENTRY_V1));
    {
        // Point the same signed manifest at a different checksum.
        let mut release = release.lock().unwrap();
        let altered = String::from_utf8(release.manifest.clone()).unwrap().replace("\"size\":", "\"size\" :");
        release.manifest = altered.into_bytes();
    }
    let host = host(Arc::clone(&release));
    let (_root, paths, root) = closed_root();
    let err = offered(&host, &paths).expect_err("refused").to_string();
    assert!(err.contains("signature is not valid"), "{err}");
    assert!(!root.exists());
}

#[test]
fn an_archive_that_is_not_the_signed_one_is_never_unpacked() {
    let release = Arc::new(Mutex::new(Release::default()));
    let good = good_bundle("1.4.0", ENTRY_V1);
    release.lock().unwrap().publish("1.4.0", good.clone());
    let host = host(Arc::clone(&release));

    for served in [
        // Other bytes of the same length, a truncated download, and extra bytes.
        good.iter().map(|byte| byte ^ 1).collect::<Vec<u8>>(),
        good[..good.len() - 10].to_vec(),
        [good.clone(), b"extra".to_vec()].concat(),
    ] {
        release.lock().unwrap().bundles[0].1 = served;
        let (_root, paths, root) = closed_root();
        let err = install(&host, &paths, &root).expect_err("refused").to_string();
        assert!(err.contains("does not match its signed checksum"), "{err}");
        assert_eq!(entries(&root), Vec::<String>::new());
        assert_eq!(Installed::load(&paths), Installed::default());
    }

    release.lock().unwrap().bundles.clear();
    let (_root, paths, root) = closed_root();
    let err = install(&host, &paths, &root).expect_err("refused").to_string();
    assert!(err.contains("HTTP 404"), "{err}");
}

#[test]
fn a_signed_archive_with_anything_but_plain_files_inside_the_bundle_is_refused() {
    let base = || {
        vec![
            Member::File("bundle.json", description("1.4.0")),
            Member::File("gateway/local-entry.mjs", ENTRY_V1.to_vec()),
        ]
    };
    let with = |extra: Member<'static>| {
        let mut members = base();
        members.push(extra);
        archive(&members)
    };
    for (what, bytes) in [
        ("a link", with(Member::Link("gateway/link", "/etc/passwd"))),
        ("a path that climbs out", with(Member::File("gateway/../../escaped", b"x".to_vec()))),
        ("an absolute path", with(Member::File("/tmp/matrix-node-test-escaped", b"x".to_vec()))),
        ("the same file twice", with(Member::File("gateway/local-entry.mjs", b"other".to_vec()))),
        ("not an archive", b"plainly not gzip".to_vec()),
    ] {
        let (err, left, installed) = try_bundle(bytes);
        assert!(err.contains("not a usable bundle"), "{what}: {err}");
        assert_eq!(left, Vec::<String>::new(), "{what}");
        assert_eq!(installed, Installed::default(), "{what}");
    }
    assert!(!Path::new("/tmp/matrix-node-test-escaped").exists());
}

#[test]
fn a_bundle_that_does_not_describe_itself_as_what_was_signed_is_refused() {
    let described = |description: serde_json::Value, entry: &'static str| {
        archive(&[
            Member::File("bundle.json", description.to_string().into_bytes()),
            Member::File(entry, ENTRY_V1.to_vec()),
        ])
    };
    let entry = "gateway/local-entry.mjs";
    let good = json!({"version": "1.4.0", "entry": entry, "node": "24", "target": TARGET});
    let change = |field: &str, value: &str| {
        let mut changed = good.clone();
        changed[field] = value.into();
        changed
    };
    for (what, bytes) in [
        ("another version", described(change("version", "1.3.0"), entry)),
        ("another machine kind", described(change("target", "linux-arm64"), entry)),
        ("another Node.js", described(change("node", "22"), entry)),
        ("another entry", described(change("entry", "gateway/other.mjs"), "gateway/other.mjs")),
        ("no entry file", described(good.clone(), "gateway/somewhere-else.mjs")),
        ("no description", archive(&[Member::File(entry, ENTRY_V1.to_vec())])),
        (
            "an entry that is a folder",
            archive(&[
                Member::File("bundle.json", good.to_string().into_bytes()),
                Member::Dir("gateway/local-entry.mjs"),
            ]),
        ),
    ] {
        let (err, left, installed) = try_bundle(bytes);
        assert!(err.contains("not a usable bundle"), "{what}: {err}");
        assert_eq!(left, Vec::<String>::new(), "{what}");
        assert_eq!(installed, Installed::default(), "{what}");
    }
}

#[test]
fn an_install_cut_short_while_moving_into_place_is_redone_and_a_strangers_folder_is_kept() {
    let release = Arc::new(Mutex::new(Release::default()));
    release.lock().unwrap().publish("1.4.0", good_bundle("1.4.0", ENTRY_V1));
    let host = host(Arc::clone(&release));

    // Cut short: the folder is there and the record names it as pending.
    let (_root, paths, root) = closed_root();
    let done = install(&host, &paths, &root).expect("install");
    let record = json!({"pending": done}).to_string();
    std::fs::write(paths.config_dir.join("gateway-bundle.json"), record).unwrap();
    std::fs::write(done.entry(), "half written").unwrap();
    let redone = install(&host, &paths, &root).expect("redo");
    assert_eq!(std::fs::read(redone.entry()).unwrap(), ENTRY_V1);
    let installed = Installed::load(&paths);
    assert_eq!((installed.current, installed.pending), (Some(redone), None));

    // A folder with that name that matrix-node did not make is left alone.
    let (_root, paths, root) = closed_root();
    std::os::unix::fs::DirBuilderExt::mode(std::fs::DirBuilder::new().recursive(true), 0o755)
        .create(root.join("1.4.0"))
        .unwrap();
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(root.join("1.4.0/mine.txt"), "mine").unwrap();
    let err = install(&host, &paths, &root).expect_err("refused").to_string();
    assert!(err.contains("was not installed by matrix-node"), "{err}");
    assert_eq!(std::fs::read(root.join("1.4.0/mine.txt")).unwrap(), b"mine");
}

#[test]
fn a_new_offer_reconciles_the_interrupted_bundle_before_replacing_its_record() {
    let release = Arc::new(Mutex::new(Release::default()));
    release.lock().unwrap().publish("1.4.0", good_bundle("1.4.0", ENTRY_V1));
    let host = host(Arc::clone(&release));
    let (_root, paths, root) = closed_root();
    let interrupted = install(&host, &paths, &root).expect("install");
    std::fs::write(paths.config_dir.join("gateway-bundle.json"), json!({"pending": interrupted}).to_string())
        .unwrap();

    release.lock().unwrap().publish("1.5.0", good_bundle("1.5.0", ENTRY_V1));
    let installed = install(&host, &paths, &root).expect("install newer offer");
    assert_eq!(installed.version, "1.5.0");
    assert_eq!(entries(&root), ["1.5.0"]);
    assert!(Installed::load(&paths).pending.is_none());
}
