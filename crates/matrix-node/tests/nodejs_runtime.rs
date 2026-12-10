//! Installing the pinned Node.js, against a local release host that
//! serves an archive built here. Nothing is fetched from nodejs.org.
#![allow(clippy::expect_used, clippy::unwrap_used)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use common::*;
use matrix_node::computer::runtime::{self, Pin, Runtime};
use matrix_node::paths::NodePaths;
use sha2::{Digest, Sha256};

const MEMBER: &str = "node-v24.24.0-linux-x64/bin/node";
const PROGRAM: &[u8] = b"#!/bin/sh\necho v24.24.0\n";

/// A `.tar.gz` with the given files, as a release archive would hold them.
fn archive(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    for (name, bytes) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o755);
        header.set_cksum();
        tar.append_data(&mut header, name, *bytes).expect("append");
    }
    tar.into_inner().expect("tar").finish().expect("gzip")
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn host(bytes: Vec<u8>) -> FakePlatform {
    FakePlatform::start_bytes(move |request, _| match request.path.as_str() {
        "/dist/v24.24.0/node.tar.gz" => (200, bytes.clone()),
        _ => (404, Vec::new()),
    })
}

fn pin(host: &FakePlatform, sha256: &str) -> Pin {
    Pin {
        version: "24.24.0".into(),
        base_url: host.url.clone(),
        path: "/dist/v24.24.0/node.tar.gz".into(),
        sha256: sha256.into(),
        member: MEMBER.into(),
    }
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
    let dir = root.path().join("share/matrix-node/computer/nodejs");
    (root, paths, dir)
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

#[test]
fn the_pinned_program_is_installed_recorded_and_runs() {
    let bytes = archive(&[("node-v24.24.0-linux-x64/README.md", b"readme"), (MEMBER, PROGRAM)]);
    let digest = sha256(&bytes);
    let host = host(bytes);
    let (_root, paths, dir) = closed_root();

    let installed = runtime::fetch(&paths, &pin(&host, &digest), &dir).expect("install");
    assert_eq!(installed.node(), dir.join("node"));
    assert_eq!(installed.version, "24.24.0");
    assert_eq!(installed.node_sha256, sha256(PROGRAM));
    assert_eq!(entries(&dir), ["node"], "only the program, and nothing left from staging");
    assert_eq!(std::fs::metadata(dir.join("node")).unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(Runtime::load(&paths), Some(installed.clone()));
    installed.verify().expect("verified");
    let ran = std::process::Command::new(installed.node()).output().expect("run");
    assert_eq!(String::from_utf8_lossy(&ran.stdout), "v24.24.0\n");

    // Fetching again replaces what matrix-node itself installed.
    runtime::fetch(&paths, &pin(&host, &digest), &dir).expect("install again");
    assert_eq!(entries(&dir), ["node"]);

    // Changed afterwards: it is no longer started.
    std::fs::write(dir.join("node"), "#!/bin/sh\necho changed\n").unwrap();
    let err = installed.verify().unwrap_err().to_string();
    assert!(err.contains("not the Node.js matrix-node installed"), "{err}");
    // And not removed either: it is not what was recorded.
    let notes = runtime::uninstall(&paths).expect("uninstall");
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(dir.join("node").exists());
    assert_eq!(Runtime::load(&paths), None);
}

#[test]
fn a_download_that_does_not_match_its_checksum_installs_nothing() {
    let bytes = archive(&[(MEMBER, PROGRAM)]);
    let host = host(bytes);
    let (_root, paths, dir) = closed_root();
    let err = runtime::fetch(&paths, &pin(&host, &"0".repeat(64)), &dir).unwrap_err().to_string();
    assert!(err.contains("does not match its expected checksum"), "{err}");
    assert_eq!(entries(&dir), Vec::<String>::new());
    assert_eq!(Runtime::load(&paths), None);
}

#[test]
fn an_archive_without_the_program_or_a_missing_release_installs_nothing() {
    let (_root, paths, dir) = closed_root();

    let bytes = archive(&[("node-v24.24.0-linux-x64/bin/npm", b"#!/bin/sh\n")]);
    let digest = sha256(&bytes);
    let without = host(bytes);
    let err = runtime::fetch(&paths, &pin(&without, &digest), &dir).unwrap_err().to_string();
    assert!(err.contains("not a usable package"), "{err}");

    let not_gzip = b"not an archive".to_vec();
    let digest = sha256(&not_gzip);
    let broken = host(not_gzip);
    let err = runtime::fetch(&paths, &pin(&broken, &digest), &dir).unwrap_err().to_string();
    assert!(err.contains("not a usable package"), "{err}");

    let mut gone = pin(&without, &digest);
    gone.path = "/dist/v0.0.0/node.tar.gz".into();
    let err = runtime::fetch(&paths, &gone, &dir).unwrap_err().to_string();
    assert!(err.contains("HTTP 404"), "{err}");

    assert_eq!(entries(&dir), Vec::<String>::new());
    assert_eq!(Runtime::load(&paths), None);
}

#[test]
fn a_program_of_the_owners_own_is_never_written_over_and_uninstall_takes_only_its_own() {
    let bytes = archive(&[(MEMBER, PROGRAM)]);
    let digest = sha256(&bytes);
    let host = host(bytes);
    let (_root, paths, dir) = closed_root();

    // Folders nobody else can write to, whatever this machine's umask.
    std::os::unix::fs::DirBuilderExt::mode(std::fs::DirBuilder::new().recursive(true), 0o755)
        .create(&dir)
        .unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(dir.join("node"), "mine").unwrap();
    let err = runtime::fetch(&paths, &pin(&host, &digest), &dir).unwrap_err().to_string();
    assert!(err.contains("was not installed by matrix-node"), "{err}");
    assert_eq!(std::fs::read(dir.join("node")).unwrap(), b"mine");

    std::fs::remove_file(dir.join("node")).unwrap();
    std::fs::write(dir.join("notes.txt"), "kept").unwrap();
    runtime::fetch(&paths, &pin(&host, &digest), &dir).expect("install");
    assert_eq!(runtime::uninstall(&paths).expect("uninstall"), Vec::<String>::new());
    assert_eq!(entries(&dir), ["notes.txt"], "the owner's other file and its folder stay");
    assert_eq!(Runtime::load(&paths), None);
}

#[test]
fn a_folder_other_accounts_could_replace_is_refused() {
    let bytes = archive(&[(MEMBER, PROGRAM)]);
    let digest = sha256(&bytes);
    let host = host(bytes);
    let (root, paths, _) = closed_root();
    let loose = root.path().join("loose");
    std::fs::create_dir(&loose).unwrap();
    std::fs::set_permissions(&loose, std::fs::Permissions::from_mode(0o777)).unwrap();
    let err = runtime::fetch(&paths, &pin(&host, &digest), &loose.join("nodejs")).unwrap_err().to_string();
    assert!(err.contains("other users can write"), "{err}");
    assert!(host.requests().is_empty(), "nothing is downloaded for a folder that is refused");
}

/// Writes the record an install leaves when it is cut short around the
/// moment the new program replaces the old one.
fn interrupted_record(paths: &NodePaths, dir: &Path, old: &[u8], new: &[u8]) {
    let record = serde_json::json!({
        "dir": dir, "version": "24.0.0", "nodeSha256": sha256(old), "pendingSha256": sha256(new)
    });
    std::fs::write(paths.config_dir.join("nodejs-runtime.json"), record.to_string()).expect("record");
}

#[test]
fn an_install_cut_short_on_either_side_of_the_swap_is_still_ours_and_can_be_finished() {
    const OLD: &[u8] = b"#!/bin/sh\necho v24.0.0\n";
    let bytes = archive(&[(MEMBER, PROGRAM)]);
    let digest = sha256(&bytes);
    let host = host(bytes);

    for in_place in [OLD, PROGRAM] {
        let (_root, paths, dir) = closed_root();
        // A first install, so the folders exist as the node makes them.
        runtime::fetch(&paths, &pin(&host, &digest), &dir).expect("first install");
        std::fs::write(dir.join("node"), in_place).unwrap();
        interrupted_record(&paths, &dir, OLD, PROGRAM);

        // Either program is one matrix-node verified: it may be started,
        let left = Runtime::load(&paths).expect("record");
        left.verify().expect("still ours");
        // the install can be run again to finish it,
        let finished = runtime::fetch(&paths, &pin(&host, &digest), &dir).expect("finish");
        assert_eq!(finished.node_sha256, sha256(PROGRAM));
        assert_eq!(finished.pending_sha256, None);
        assert_eq!(std::fs::read(dir.join("node")).unwrap(), PROGRAM);
        assert_eq!(Runtime::load(&paths), Some(finished));

        // and from the same cut-short state it can be removed.
        std::fs::write(dir.join("node"), in_place).unwrap();
        interrupted_record(&paths, &dir, OLD, PROGRAM);
        assert_eq!(runtime::uninstall(&paths).expect("uninstall"), Vec::<String>::new());
        assert!(!dir.join("node").exists());
    }

    // A third program is nobody's: the pending checksum vouches for one file only.
    let (_root, paths, dir) = closed_root();
    runtime::fetch(&paths, &pin(&host, &digest), &dir).expect("first install");
    std::fs::write(dir.join("node"), "#!/bin/sh\necho other\n").unwrap();
    interrupted_record(&paths, &dir, OLD, PROGRAM);
    assert!(Runtime::load(&paths).expect("record").verify().is_err());
    assert!(runtime::fetch(&paths, &pin(&host, &digest), &dir).is_err());
}
