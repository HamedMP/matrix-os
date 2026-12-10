//! A pinned Node.js for the gateway this node starts.
//!
//! matrix-node fetches exactly one Node.js release per kind of machine,
//! from nodejs.org, and checks the archive against a SHA-256 compiled
//! into this binary before anything in it is unpacked. Only the `node`
//! program is taken out of the archive. It is recorded with its own
//! SHA-256 and checked against that record before it is run. Nothing is
//! ever fetched from an address or with a checksum that is not in this
//! file.
//!
//! No command calls this yet: `matrix-node computer on` will show what it
//! is about to download and ask first.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::http::PlatformClient;
use crate::paths::NodePaths;

/// The Node.js release matrix-node installs.
pub const VERSION: &str = "24.24.0";
const HOST: &str = "https://nodejs.org";
/// The archive is about 59 MB.
const MAX_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;
/// The `node` program is about 127 MB.
const MAX_PROGRAM_BYTES: u64 = 192 * 1024 * 1024;
const MAX_RECORD_BYTES: u64 = 16 * 1024;
/// For the whole download: about 59 MB must also arrive over a slow link.
const DOWNLOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);
/// The `node` program of 24.24.0 for x86_64, as measured on 2026-12-10.
#[cfg(test)]
const MEASURED_PROGRAM_BYTES: u64 = 126_954_960;
/// The whole 24.24.0 x86_64 archive unpacked, as measured the same day.
#[cfg(test)]
const MEASURED_UNPACKED_BYTES: u64 = 201_911_816;

/// (CPU as Rust names it, CPU as Node.js names it, SHA-256 of
/// `node-v<version>-linux-<cpu>.tar.gz` from nodejs.org's
/// `SHASUMS256.txt`). Linux with glibc only: these builds do not run on
/// musl systems, and Node.js 24 has no 32-bit ARM build.
const PINS: [(&str, &str, &str); 2] = [
    ("x86_64", "x64", "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937"),
    ("aarch64", "arm64", "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8"),
];

/// One Node.js release for one kind of machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pin {
    pub version: String,
    pub base_url: String,
    pub path: String,
    pub sha256: String,
    /// The `node` program's path inside the archive.
    pub member: String,
}

impl Pin {
    pub fn url(&self) -> String {
        format!("{}{}", self.base_url, self.path)
    }
}

/// The pinned release for this machine, or `None` when there is none.
pub fn pin() -> Option<Pin> {
    pin_for(std::env::consts::OS, std::env::consts::ARCH)
}

fn pin_for(os: &str, arch: &str) -> Option<Pin> {
    if os != "linux" {
        return None;
    }
    PINS.iter().find(|(rust_arch, _, _)| *rust_arch == arch).map(|(_, node_arch, sha256)| Pin {
        version: VERSION.to_string(),
        base_url: HOST.to_string(),
        path: format!("/dist/v{VERSION}/node-v{VERSION}-linux-{node_arch}.tar.gz"),
        sha256: (*sha256).to_string(),
        member: format!("node-v{VERSION}-linux-{node_arch}/bin/node"),
    })
}

/// The Node.js that matrix-node installed: where, which release, and the
/// SHA-256 of the program.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub dir: PathBuf,
    pub version: String,
    pub node_sha256: String,
    /// While a newer program is being put in place: its SHA-256, taken
    /// from the verified archive. Until the install finishes, the file
    /// may be either one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_sha256: Option<String>,
}

impl Runtime {
    fn record_file(paths: &NodePaths) -> PathBuf {
        paths.config_dir.join("nodejs-runtime.json")
    }

    pub fn load(paths: &NodePaths) -> Option<Runtime> {
        let bytes = fsutil::read_private_file(&Runtime::record_file(paths), MAX_RECORD_BYTES).ok()??;
        serde_json::from_slice(&bytes).ok()
    }

    fn save(&self, paths: &NodePaths) -> Result<()> {
        fsutil::ensure_private_dir(&paths.config_dir)?;
        let mut bytes = serde_json::to_vec_pretty(self)
            .map_err(|err| Error::local(format!("Could not encode the Node.js record: {err}")))?;
        bytes.push(b'\n');
        fsutil::write_private_atomic(&Runtime::record_file(paths), &bytes)
    }

    pub fn node(&self) -> PathBuf {
        self.dir.join("node")
    }

    /// True when `file` is a program this record vouches for: the
    /// installed one, or the verified one an unfinished install was
    /// putting in its place.
    fn is_ours(&self, file: &Path) -> bool {
        fsutil::sha256_file(file).is_ok_and(|found| {
            found == self.node_sha256 || self.pending_sha256.as_deref() == Some(found.as_str())
        })
    }

    /// Nobody but the owner can have changed what is in the directory.
    pub fn in_safe_place(&self) -> bool {
        fsutil::dir_is_unreplaceable(&self.dir, crate::privilege::current_uid())
    }

    /// The program is still the one that was verified and recorded, where
    /// only the owner can change it. Checked before every start; hashing
    /// it takes a moment.
    pub fn verify(&self) -> Result<()> {
        if self.in_safe_place() && self.is_ours(&self.node()) {
            return Ok(());
        }
        Err(Error::local(format!(
            "{} is not the Node.js matrix-node installed, so it was not started. Install it again to replace it.",
            self.node().display()
        )))
    }
}

/// `~/.local/share/matrix-node/computer/nodejs` (or under `XDG_DATA_HOME`).
pub fn default_dir(env: EnvLookup<'_>) -> Result<PathBuf> {
    let data = match env("XDG_DATA_HOME").filter(|value| Path::new(value).is_absolute()) {
        Some(data) => PathBuf::from(data),
        None => PathBuf::from(env("HOME").filter(|home| Path::new(home).is_absolute()).ok_or_else(|| {
            Error::local("HOME is not set, so matrix-node cannot tell where to keep Node.js.")
        })?)
        .join(".local/share"),
    };
    Ok(data.join("matrix-node").join("computer").join("nodejs"))
}

/// Downloads the pinned release into `dir`, after checking it, and records
/// it. Nothing is unpacked from an archive that does not match the pin,
/// and an earlier install is only replaced by a complete new one.
pub fn fetch(paths: &NodePaths, pin: &Pin, dir: &Path) -> Result<Runtime> {
    use std::os::unix::fs::DirBuilderExt;
    if !dir.is_absolute() {
        return Err(Error::local("The folder for Node.js must be an absolute path."));
    }
    if let Some(parent) = dir.parent() {
        // Never group or other writable, whatever the umask.
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o755)
            .create(parent)
            .map_err(|err| Error::io("create", parent, err))?;
    }
    fsutil::ensure_private_dir(dir)?;
    if !fsutil::dir_is_unreplaceable(dir, crate::privilege::current_uid()) {
        return Err(Error::local(format!(
            "{} is under a directory other users can write to, so Node.js was not installed there.",
            dir.display()
        )));
    }
    // A file of the owner's own in that directory is never written over.
    let dest = dir.join("node");
    let known = Runtime::load(paths).filter(|known| known.dir == dir);
    if std::fs::symlink_metadata(&dest).is_ok() && !known.as_ref().is_some_and(|known| known.is_ours(&dest)) {
        return Err(Error::local(format!(
            "{} already exists and was not installed by matrix-node, so it was left alone and Node.js was not \
             installed.",
            dest.display()
        )));
    }
    let staging = dir.join(".matrix-node-nodejs.staging");
    let archive = staging.join("download");
    let unpacked = staging.join("node");
    let cleanup = || {
        // Only inside a real directory of ours: a link is never followed.
        if fsutil::is_real_dir(&staging) {
            for file in [&archive, &unpacked] {
                let _ = fsutil::remove_file_if_exists(file);
            }
            let _ = std::fs::remove_dir(&staging);
        }
    };
    cleanup();
    fsutil::ensure_private_dir(&staging)?;
    let result = (|| -> Result<Runtime> {
        let fetched = PlatformClient::with_timeout(&pin.base_url, DOWNLOAD_TIMEOUT).download(
            &pin.path,
            &archive,
            MAX_ARCHIVE_BYTES,
        )?;
        if fetched.status != 200 {
            return Err(Error::remote(format!(
                "Node.js {} could not be downloaded (HTTP {}). Nothing was installed.",
                pin.version, fetched.status
            )));
        }
        if !fetched.sha256.eq_ignore_ascii_case(&pin.sha256) {
            return Err(Error::remote(format!(
                "The Node.js {} download does not match its expected checksum, so it was not installed.",
                pin.version
            )));
        }
        let file = std::fs::File::open(&archive).map_err(|err| Error::io("read", &archive, err))?;
        crate::updater::extract_named_within(file, &pin.member, &unpacked, MAX_PROGRAM_BYTES).map_err(
            |_| {
                Error::remote(format!(
                    "The Node.js {} download is not a usable package, so it was not installed.",
                    pin.version
                ))
            },
        )?;
        let new_sha256 = fsutil::sha256_file(&unpacked)?;
        // Before the file moves, the record vouches for both programs:
        // the one in place and the verified one about to replace it. An
        // install cut short on either side of the move is then still
        // known to be ours, and is completed by fetching again.
        let before = match &known {
            Some(known) => Runtime {
                dir: dir.to_path_buf(),
                version: known.version.clone(),
                node_sha256: known.node_sha256.clone(),
                pending_sha256: Some(new_sha256.clone()),
            },
            None => Runtime {
                dir: dir.to_path_buf(),
                version: pin.version.clone(),
                node_sha256: new_sha256.clone(),
                pending_sha256: None,
            },
        };
        before.save(paths)?;
        let runtime = Runtime {
            dir: dir.to_path_buf(),
            version: pin.version.clone(),
            node_sha256: new_sha256,
            pending_sha256: None,
        };
        std::fs::rename(&unpacked, runtime.node())
            .map_err(|err| Error::io("install", &runtime.node(), err))?;
        runtime.save(paths)?;
        Ok(runtime)
    })();
    cleanup();
    result
}

/// Removes the Node.js matrix-node installed, if the file is still the
/// recorded one. Returns a note when it is not.
pub fn uninstall(paths: &NodePaths) -> Result<Vec<String>> {
    let Some(runtime) = Runtime::load(paths) else {
        return Ok(Vec::new());
    };
    let mut notes = Vec::new();
    let node = runtime.node();
    // Only through a directory that is still ours all the way: one that
    // was moved and replaced by a link leads to somebody's other files.
    if !runtime.in_safe_place() {
        if std::fs::symlink_metadata(&runtime.dir).is_ok() {
            notes.push(format!(
                "{} is no longer a directory only you can change, so the Node.js in it was left in place.",
                runtime.dir.display()
            ));
        }
    } else if std::fs::symlink_metadata(&node).is_ok() {
        if runtime.is_ours(&node) {
            fsutil::remove_file_if_exists(&node)?;
            // Only removed when nothing else is in it.
            let _ = std::fs::remove_dir(&runtime.dir);
        } else {
            notes.push(format!(
                "{} was not installed by matrix-node, so it was left in place.",
                node.display()
            ));
        }
    }
    fsutil::remove_file_if_exists(&Runtime::record_file(paths))?;
    Ok(notes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::testing::env_of;

    #[test]
    fn the_pins_name_one_nodejs_org_archive_per_supported_machine() {
        for (arch, node_arch) in [("x86_64", "x64"), ("aarch64", "arm64")] {
            let pin = pin_for("linux", arch).expect("pinned");
            assert_eq!(
                pin.url(),
                format!("https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-{node_arch}.tar.gz")
            );
            assert_eq!(pin.member, format!("node-v24.24.0-linux-{node_arch}/bin/node"));
            assert!(pin.sha256.len() == 64 && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
        }
        assert_ne!(pin_for("linux", "x86_64").unwrap().sha256, pin_for("linux", "aarch64").unwrap().sha256);
        // No build for these: nothing is guessed.
        assert_eq!(pin_for("linux", "arm"), None);
        assert_eq!(pin_for("macos", "aarch64"), None);
    }

    #[test]
    fn the_caps_leave_room_for_the_pinned_release() {
        // The program and the whole archive, with a quarter to spare.
        const { assert!(MEASURED_PROGRAM_BYTES * 5 / 4 < MAX_PROGRAM_BYTES) };
        const { assert!(MEASURED_UNPACKED_BYTES * 5 / 4 < MAX_PROGRAM_BYTES * 2) };
    }

    #[test]
    fn the_default_folder_is_under_the_owners_data_directory() {
        assert_eq!(
            default_dir(&env_of(&[("HOME", "/home/u")])).unwrap(),
            Path::new("/home/u/.local/share/matrix-node/computer/nodejs")
        );
        assert_eq!(
            default_dir(&env_of(&[("HOME", "/home/u"), ("XDG_DATA_HOME", "/data")])).unwrap(),
            Path::new("/data/matrix-node/computer/nodejs")
        );
        assert!(default_dir(&env_of(&[("XDG_DATA_HOME", "relative")])).is_err());
    }
}
