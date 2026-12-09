//! A pinned Tailscale for machines that have none installed.
//!
//! matrix-node fetches exactly one Tailscale release per kind of machine,
//! from Tailscale's own package host, and checks the archive against a
//! SHA-256 compiled into this binary before anything in it is unpacked,
//! let alone run. The two programs are installed beside herdr-core in the
//! owner's data directory, recorded with their own SHA-256, and checked
//! against that record every time the daemon is started. Nothing is ever
//! fetched from an address or with a checksum that is not in this file.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::http::PlatformClient;
use crate::paths::NodePaths;

/// The Tailscale release matrix-node installs.
pub const VERSION: &str = "1.106.4";
const HOST: &str = "https://pkgs.tailscale.com";
const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_RECORD_BYTES: u64 = 16 * 1024;

/// (CPU as Rust names it, CPU as Tailscale names it, SHA-256 of
/// `tailscale_<version>_<cpu>.tgz`). Linux only: Tailscale publishes no
/// static archive of its daemon for macOS.
const PINS: [(&str, &str, &str); 3] = [
    ("x86_64", "amd64", "b2ed0c7b6109669d690ceef57e9112a0fc24f45c5cafacdc2ae999a91d1050f1"),
    ("aarch64", "arm64", "60f9338104b1fef6cb1a9bfc2343ada46af245f31ec725851df267b8fa4d987d"),
    ("arm", "arm", "6ecc5b5f00c904fb2d43c4cde328093e7fce112f3b4a844012d455dc4671550a"),
];

/// One Tailscale release for one kind of machine.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub version: String,
    pub base_url: String,
    pub path: String,
    pub sha256: String,
    /// The directory inside the archive that holds the two programs.
    pub prefix: String,
}

impl Pin {
    pub fn url(&self) -> String {
        format!("{}{}", self.base_url, self.path)
    }
}

/// The pinned release for this machine, or `None` when there is none
/// (macOS, where Tailscale is installed as an app or with Homebrew).
pub fn pin(env: EnvLookup<'_>) -> Option<Pin> {
    #[cfg(debug_assertions)]
    if let Some(raw) = env("MATRIX_NODE_TAILSCALE_PIN") {
        // Tests only: a release build takes the release and its checksum
        // from this binary and from nowhere else.
        return serde_json::from_str(&raw).ok();
    }
    #[cfg(not(debug_assertions))]
    let _ = env;
    pin_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn pin_for(os: &str, arch: &str) -> Option<Pin> {
    if os != "linux" {
        return None;
    }
    PINS.iter().find(|(rust_arch, _, _)| *rust_arch == arch).map(|(_, ts_arch, sha256)| Pin {
        version: VERSION.to_string(),
        base_url: HOST.to_string(),
        path: format!("/stable/tailscale_{VERSION}_{ts_arch}.tgz"),
        sha256: (*sha256).to_string(),
        prefix: format!("tailscale_{VERSION}_{ts_arch}"),
    })
}

/// The Tailscale that matrix-node installed: where, which release, and the
/// SHA-256 of each program.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    pub dir: PathBuf,
    pub version: String,
    pub cli_sha256: String,
    pub daemon_sha256: String,
}

impl Bundle {
    fn record_file(paths: &NodePaths) -> PathBuf {
        paths.config_dir.join("tailscale-bundle.json")
    }

    pub fn load(paths: &NodePaths) -> Option<Bundle> {
        let bytes = fsutil::read_private_file(&Bundle::record_file(paths), MAX_RECORD_BYTES).ok()??;
        serde_json::from_slice(&bytes).ok()
    }

    fn save(&self, paths: &NodePaths) -> Result<()> {
        fsutil::ensure_private_dir(&paths.config_dir)?;
        let mut bytes = serde_json::to_vec_pretty(self)
            .map_err(|err| Error::local(format!("Could not encode the Tailscale record: {err}")))?;
        bytes.push(b'\n');
        fsutil::write_private_atomic(&Bundle::record_file(paths), &bytes)
    }

    pub fn cli(&self) -> PathBuf {
        self.dir.join("tailscale")
    }

    pub fn daemon(&self) -> PathBuf {
        self.dir.join("tailscaled")
    }

    /// Nobody but the owner can have changed what is in the directory.
    pub fn in_safe_place(&self) -> bool {
        fsutil::dir_is_unreplaceable(&self.dir, crate::privilege::current_uid())
    }

    /// Both programs are still the ones that were verified and recorded.
    /// Checked before either is run. Hashing both takes a moment, so a
    /// result is remembered for as long as neither file has been touched.
    pub fn verify(&self) -> Result<()> {
        let same =
            |file: PathBuf, expected: &str| fsutil::sha256_file(&file).is_ok_and(|found| found == expected);
        let known = (self.clone(), [stamp(&self.cli()), stamp(&self.daemon())]);
        let mut verified = VERIFIED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let good = self.in_safe_place()
            && known.1.iter().all(Option::is_some)
            && (verified.as_ref() == Some(&known)
                || (same(self.cli(), &self.cli_sha256) && same(self.daemon(), &self.daemon_sha256)));
        if good {
            *verified = Some(known);
            return Ok(());
        }
        *verified = None;
        Err(Error::local(format!(
            "The Tailscale in {} is not the one matrix-node installed, so it was not started. Run \
             `matrix-node tailscale on` to fetch it again.",
            self.dir.display()
        )))
    }
}

/// What tells one state of a file from the next without reading it.
type Stamp = (u64, u64, u64, i64, i64, i64, i64);

/// The bundle that was last hashed and found good, with its files' stamps.
static VERIFIED: std::sync::Mutex<Option<(Bundle, [Option<Stamp>; 2])>> = std::sync::Mutex::new(None);

/// `None` for anything but a regular file (a link is not followed).
fn stamp(path: &Path) -> Option<Stamp> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(path).ok().filter(std::fs::Metadata::is_file)?;
    Some((
        meta.dev(),
        meta.ino(),
        meta.size(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec(),
    ))
}

/// The bundle `program` belongs to, if it is one of the two programs of
/// the bundle that was last found. Set by [`remember`].
static IN_USE: std::sync::Mutex<Option<Bundle>> = std::sync::Mutex::new(None);

/// Notes which downloaded Tailscale this process is using, so every run
/// of either program can be checked against its record first.
pub fn remember(bundle: Option<&Bundle>) {
    *IN_USE.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = bundle.cloned();
}

/// False only for a program of the downloaded Tailscale that no longer
/// matches its record. A system Tailscale is not this module's to check.
pub fn launch_allowed(program: &Path) -> bool {
    let in_use = IN_USE.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
    match in_use {
        Some(bundle) if program == bundle.cli() || program == bundle.daemon() => bundle.verify().is_ok(),
        _ => true,
    }
}

/// True when `program` is one of the two programs of the downloaded
/// Tailscale this process is using.
pub fn in_use(program: &Path) -> bool {
    IN_USE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .is_some_and(|bundle| program == bundle.cli() || program == bundle.daemon())
}

/// `~/.local/share/matrix-node/tailscale` (or under `XDG_DATA_HOME`).
pub fn default_dir(env: EnvLookup<'_>) -> Result<PathBuf> {
    let data = match env("XDG_DATA_HOME").filter(|value| Path::new(value).is_absolute()) {
        Some(data) => PathBuf::from(data),
        None => PathBuf::from(env("HOME").filter(|home| Path::new(home).is_absolute()).ok_or_else(|| {
            Error::local("HOME is not set, so matrix-node cannot tell where to keep Tailscale.")
        })?)
        .join(".local/share"),
    };
    Ok(data.join("matrix-node").join("tailscale"))
}

/// Downloads the pinned release into `dir`, after checking it, and records
/// it. Nothing is unpacked from an archive that does not match the pin,
/// and an earlier install is only replaced by a complete new one.
pub fn fetch(paths: &NodePaths, pin: &Pin, dir: &Path) -> Result<Bundle> {
    if let Some(parent) = dir.parent() {
        fsutil::ensure_private_dir(parent)?;
    }
    fsutil::ensure_private_dir(dir)?;
    if !fsutil::dir_is_unreplaceable(dir, crate::privilege::current_uid()) {
        return Err(Error::local(format!(
            "{} is under a directory other users can write to, so Tailscale was not installed there.",
            dir.display()
        )));
    }
    // Files of the owner's own in that directory are never written over.
    let known = Bundle::load(paths).filter(|known| known.dir == dir);
    for (file, recorded) in [
        ("tailscale", known.as_ref().map(|k| &k.cli_sha256)),
        ("tailscaled", known.as_ref().map(|k| &k.daemon_sha256)),
    ] {
        let path = dir.join(file);
        if std::fs::symlink_metadata(&path).is_ok()
            && !recorded.is_some_and(|sha256| fsutil::sha256_file(&path).is_ok_and(|found| found == *sha256))
        {
            return Err(Error::local(format!(
                "{} already exists and was not installed by matrix-node, so it was left alone and Tailscale was \
                 not installed.",
                path.display()
            )));
        }
    }
    let staging = dir.join(".matrix-node-tailscale.staging");
    let archive = staging.join("download");
    let unpacked = [staging.join("tailscale"), staging.join("tailscaled")];
    let cleanup = || {
        // Only inside a real directory of ours: a link is never followed.
        if fsutil::is_real_dir(&staging) {
            for file in [&archive, &unpacked[0], &unpacked[1]] {
                let _ = fsutil::remove_file_if_exists(file);
            }
            let _ = std::fs::remove_dir(&staging);
        }
    };
    cleanup();
    fsutil::ensure_private_dir(&staging)?;
    let result = (|| -> Result<Bundle> {
        let fetched = PlatformClient::new(&pin.base_url).download(&pin.path, &archive, MAX_ARCHIVE_BYTES)?;
        if fetched.status != 200 {
            return Err(Error::remote(format!(
                "Tailscale {} could not be downloaded (HTTP {}). Nothing was installed.",
                pin.version, fetched.status
            )));
        }
        if !fetched.sha256.eq_ignore_ascii_case(&pin.sha256) {
            return Err(Error::remote(format!(
                "The Tailscale {} download does not match its expected checksum, so it was not installed.",
                pin.version
            )));
        }
        for (name, dest) in [("tailscale", &unpacked[0]), ("tailscaled", &unpacked[1])] {
            let file = std::fs::File::open(&archive).map_err(|err| Error::io("read", &archive, err))?;
            crate::updater::extract_named(file, &format!("{}/{name}", pin.prefix), dest).map_err(|_| {
                Error::remote(format!(
                    "The Tailscale {} download is not a usable package, so it was not installed.",
                    pin.version
                ))
            })?;
        }
        let bundle = Bundle {
            dir: dir.to_path_buf(),
            version: pin.version.clone(),
            cli_sha256: fsutil::sha256_file(&unpacked[0])?,
            daemon_sha256: fsutil::sha256_file(&unpacked[1])?,
        };
        // Recorded before the files move: an install cut short here is
        // still known to be ours, and is completed by fetching again.
        bundle.save(paths)?;
        std::fs::rename(&unpacked[0], bundle.cli())
            .map_err(|err| Error::io("install", &bundle.cli(), err))?;
        std::fs::rename(&unpacked[1], bundle.daemon())
            .map_err(|err| Error::io("install", &bundle.daemon(), err))?;
        Ok(bundle)
    })();
    cleanup();
    result
}

/// Removes the Tailscale matrix-node installed, if the files are still the
/// recorded ones. Returns a note for each file that is not.
pub fn uninstall(paths: &NodePaths) -> Result<Vec<String>> {
    let Some(bundle) = Bundle::load(paths) else {
        return Ok(Vec::new());
    };
    let mut notes = Vec::new();
    // Only through a directory that is still ours all the way: one that
    // was moved and replaced by a link leads to somebody's other files.
    if !bundle.in_safe_place() {
        if std::fs::symlink_metadata(&bundle.dir).is_ok() {
            notes.push(format!(
                "{} is no longer a directory only you can change, so the Tailscale in it was left in place.",
                bundle.dir.display()
            ));
        }
        fsutil::remove_file_if_exists(&Bundle::record_file(paths))?;
        return Ok(notes);
    }
    for (file, sha256) in [(bundle.cli(), &bundle.cli_sha256), (bundle.daemon(), &bundle.daemon_sha256)] {
        match std::fs::symlink_metadata(&file) {
            Err(_) => {}
            Ok(_) if fsutil::sha256_file(&file).is_ok_and(|found| found == *sha256) => {
                fsutil::remove_file_if_exists(&file)?;
            }
            Ok(_) => notes.push(format!(
                "{} was not installed by matrix-node, so it was left in place.",
                file.display()
            )),
        }
    }
    // Only removed when nothing else is in it.
    let _ = std::fs::remove_dir(&bundle.dir);
    if let Some(parent) = bundle.dir.parent() {
        let _ = std::fs::remove_dir(parent);
    }
    fsutil::remove_file_if_exists(&Bundle::record_file(paths))?;
    Ok(notes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;

    fn sha(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn archive(members: &[(&str, &[u8])]) -> Vec<u8> {
        let mut builder =
            tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        for (name, contents) in members {
            let mut header = tar::Header::new_gnu();
            header.set_size(contents.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            builder.append_data(&mut header, name, *contents).unwrap();
        }
        let mut encoder = builder.into_inner().unwrap();
        encoder.flush().unwrap();
        encoder.finish().unwrap()
    }

    /// Serves `bytes` once at `/stable/ts.tgz`.
    fn host(bytes: Vec<u8>) -> (String, std::thread::JoinHandle<()>) {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = format!("http://{}", server.server_addr().to_ip().unwrap());
        let handle = std::thread::spawn(move || {
            if let Ok(Some(request)) = server.recv_timeout(std::time::Duration::from_secs(10)) {
                let response = if request.url() == "/stable/ts.tgz" {
                    tiny_http::Response::from_data(bytes)
                } else {
                    tiny_http::Response::from_data(Vec::new()).with_status_code(404)
                };
                let _ = request.respond(response);
            }
        });
        (url, handle)
    }

    struct Machine {
        root: tempfile::TempDir,
        paths: NodePaths,
        dir: PathBuf,
    }

    fn machine() -> Machine {
        let root = tempfile::tempdir().unwrap();
        // Whatever the umask of the test run made it.
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let paths = NodePaths {
            config_dir: root.path().join("config"),
            state_dir: root.path().join("state"),
            bin_dir: root.path().join("bin"),
        };
        let dir = root.path().join("share/matrix-node/tailscale");
        Machine { root, paths, dir }
    }

    fn pin_at(url: &str, sha256: String) -> Pin {
        Pin {
            version: "1.106.4".into(),
            base_url: url.into(),
            path: "/stable/ts.tgz".into(),
            sha256,
            prefix: "tailscale_1.106.4_amd64".into(),
        }
    }

    const GOOD: [(&str, &[u8]); 3] = [
        ("tailscale_1.106.4_amd64/tailscaled", b"#!/bin/sh\necho daemon\n"),
        ("tailscale_1.106.4_amd64/tailscale", b"#!/bin/sh\necho cli\n"),
        ("tailscale_1.106.4_amd64/systemd/tailscaled.service", b"[Unit]\n"),
    ];

    #[test]
    fn every_supported_linux_machine_has_a_pin_and_other_systems_have_none() {
        for (arch, ts_arch) in [("x86_64", "amd64"), ("aarch64", "arm64"), ("arm", "arm")] {
            let pin = pin_for("linux", arch).unwrap_or_else(|| panic!("no pin for {arch}"));
            assert_eq!(
                pin.url(),
                format!("https://pkgs.tailscale.com/stable/tailscale_{VERSION}_{ts_arch}.tgz")
            );
            assert_eq!(pin.prefix, format!("tailscale_{VERSION}_{ts_arch}"));
            assert!(
                pin.sha256.len() == 64 && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
                "{}",
                pin.sha256
            );
        }
        assert_eq!(pin_for("macos", "aarch64"), None);
        assert_eq!(pin_for("linux", "riscv64"), None);
    }

    #[test]
    fn a_release_that_matches_its_pin_is_installed_recorded_and_verifies() {
        let machine = machine();
        let bytes = archive(&GOOD);
        let (url, server) = host(bytes.clone());
        let bundle = fetch(&machine.paths, &pin_at(&url, sha(&bytes)), &machine.dir).unwrap();
        server.join().unwrap();
        assert_eq!(std::fs::read(bundle.cli()).unwrap(), b"#!/bin/sh\necho cli\n");
        assert_eq!(std::fs::read(bundle.daemon()).unwrap(), b"#!/bin/sh\necho daemon\n");
        assert_eq!(bundle.cli_sha256, sha(b"#!/bin/sh\necho cli\n"));
        assert_eq!(std::fs::metadata(bundle.daemon()).unwrap().permissions().mode() & 0o777, 0o755);
        assert_eq!(std::fs::metadata(&machine.dir).unwrap().permissions().mode() & 0o777, 0o700);
        let mut left: Vec<_> = std::fs::read_dir(&machine.dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, ["tailscale", "tailscaled"], "only the two programs, no scratch files");
        assert_eq!(Bundle::load(&machine.paths), Some(bundle.clone()));
        bundle.verify().unwrap();

        // Changed after install: it no longer verifies, and uninstall leaves it.
        std::fs::write(bundle.daemon(), "#!/bin/sh\necho swapped\n").unwrap();
        assert!(bundle.verify().unwrap_err().to_string().contains("is not the one matrix-node installed"));
        let notes = uninstall(&machine.paths).unwrap();
        assert_eq!(notes.len(), 1);
        assert!(notes[0].contains("tailscaled was not installed by matrix-node"), "{notes:?}");
        assert!(!bundle.cli().exists() && bundle.daemon().exists());
        assert_eq!(Bundle::load(&machine.paths), None);
    }

    #[test]
    fn a_download_that_does_not_match_the_pin_is_never_unpacked() {
        let machine = machine();
        let bytes = archive(&GOOD);
        let (url, server) = host(bytes);
        let err = fetch(&machine.paths, &pin_at(&url, "0".repeat(64)), &machine.dir).unwrap_err();
        server.join().unwrap();
        assert!(err.to_string().contains("does not match its expected checksum"), "{err}");
        assert_eq!(
            std::fs::read_dir(&machine.dir).unwrap().count(),
            0,
            "nothing was unpacked or left behind"
        );
        assert_eq!(Bundle::load(&machine.paths), None);
    }

    #[test]
    fn a_missing_release_or_an_archive_without_both_programs_installs_nothing() {
        let machine = machine();
        let (url, server) = host(Vec::new());
        let mut missing = pin_at(&url, "0".repeat(64));
        missing.path = "/stable/other.tgz".into();
        let err = fetch(&machine.paths, &missing, &machine.dir).unwrap_err();
        server.join().unwrap();
        assert!(err.to_string().contains("could not be downloaded (HTTP 404)"), "{err}");

        let bytes = archive(&GOOD[1..2]);
        let (url, server) = host(bytes.clone());
        let err = fetch(&machine.paths, &pin_at(&url, sha(&bytes)), &machine.dir).unwrap_err();
        server.join().unwrap();
        assert!(err.to_string().contains("is not a usable package"), "{err}");
        assert_eq!(std::fs::read_dir(&machine.dir).unwrap().count(), 0);
        assert_eq!(Bundle::load(&machine.paths), None);
    }

    #[test]
    fn the_owners_own_files_and_a_shared_directory_are_refused() {
        let machine = machine();
        std::fs::create_dir_all(&machine.dir).unwrap();
        for dir in [
            machine.root.path().join("share"),
            machine.root.path().join("share/matrix-node"),
            machine.dir.clone(),
        ] {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        std::fs::write(machine.dir.join("tailscaled"), "mine").unwrap();
        let bytes = archive(&GOOD);
        let err =
            fetch(&machine.paths, &pin_at("http://127.0.0.1:9", sha(&bytes)), &machine.dir).unwrap_err();
        assert!(err.to_string().contains("was not installed by matrix-node, so it was left alone"), "{err}");
        assert_eq!(std::fs::read_to_string(machine.dir.join("tailscaled")).unwrap(), "mine");

        // A directory others can write on the way to.
        std::fs::remove_file(machine.dir.join("tailscaled")).unwrap();
        std::fs::set_permissions(machine.root.path().join("share"), std::fs::Permissions::from_mode(0o777))
            .unwrap();
        let err =
            fetch(&machine.paths, &pin_at("http://127.0.0.1:9", sha(&bytes)), &machine.dir).unwrap_err();
        assert!(err.to_string().contains("other users can write to"), "{err}");
    }

    #[test]
    fn the_install_directory_is_beside_herdr_core_in_the_owners_data() {
        let home = |name: &str| (name == "HOME").then(|| "/home/ada".to_string());
        assert_eq!(default_dir(&home).unwrap(), Path::new("/home/ada/.local/share/matrix-node/tailscale"));
        let xdg = |name: &str| (name == "XDG_DATA_HOME").then(|| "/data".to_string());
        assert_eq!(default_dir(&xdg).unwrap(), Path::new("/data/matrix-node/tailscale"));
        assert!(default_dir(&|_| None).is_err());
    }
}
