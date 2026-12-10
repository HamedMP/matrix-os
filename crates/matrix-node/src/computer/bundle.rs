//! The gateway bundle a full computer runs.
//!
//! Trust chain: the signed release manifest (`updater`) may name one
//! gateway archive per kind of machine, with its exact size and SHA-256.
//! Only an archive a verified manifest names is ever downloaded, from the
//! one path the layout dictates, and nothing is unpacked until size and
//! checksum match. The archive may hold regular files and folders only.
//! What is unpacked must describe itself (`bundle.json`) as the version
//! and machine kind that was signed, with the fixed entry file and the
//! Node.js this node installs.
//!
//! The gateway is selected on its own: a node whose binary is already
//! current still takes a newer gateway. A version is only accepted if it
//! is newer than both retained bundles, so an old signed manifest cannot bring
//! an old gateway back; going back is the explicit `rollback` to the one
//! bundle kept from before.
//!
//! `matrix-node computer on` installs the available signed bundle on
//! first setup. The limits are provisional pending a measured bundle.

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::Channel;
use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::http::PlatformClient;
use crate::paths::NodePaths;
use crate::updater::{Capped, Manifest};
use crate::version::Version;

/// The file the node starts, the same in every bundle.
pub const ENTRY: &str = "gateway/local-entry.mjs";
/// The Node.js major a bundle must be built for: the one `runtime` installs.
pub const NODE_MAJOR: &str = "24";
pub const MAX_ARCHIVE_BYTES: u64 = 200 * 1024 * 1024;
pub const MAX_UNPACKED_BYTES: u64 = 800 * 1024 * 1024;
pub const MAX_ENTRIES: usize = 20_000;
const MAX_PATH_BYTES: usize = 1024;
const MAX_DEPTH: usize = 32;
const MAX_DESCRIPTION_BYTES: u64 = 16 * 1024;
const MAX_RECORD_BYTES: u64 = 16 * 1024;
const MAX_VERSION_CHARS: usize = 64;

/// How the release names this kind of machine, or `None` when no gateway
/// is built for it.
pub fn target_key(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("linux", "x86_64") => Some("linux-x64"),
        ("linux", "aarch64") => Some("linux-arm64"),
        _ => None,
    }
}

/// A gateway archive a verified manifest offers this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Selected {
    pub version: String,
    pub target: String,
    /// Under the channel directory.
    pub path: String,
    pub sha256: String,
    pub size: u64,
}

/// Decides whether `manifest` offers this machine a gateway newer than
/// the one installed. `Ok(None)` when it offers none, none for this kind
/// of machine, or nothing newer: whatever is installed then stays.
pub fn select(
    manifest: &Manifest,
    channel: Channel,
    target: &str,
    installed: Option<&str>,
) -> Result<Option<Selected>> {
    if manifest.channel != channel {
        return Err(Error::remote(format!(
            "The release manifest is for the {} channel, not {}. Nothing was installed.",
            manifest.channel.as_str(),
            channel.as_str()
        )));
    }
    let Some(offer) = &manifest.gateway else { return Ok(None) };
    let Some(artifact) = offer.targets.get(target) else { return Ok(None) };
    let malformed =
        || Error::remote("The release manifest's gateway entry is malformed. Nothing was installed.");
    let plain = offer.version.len() <= MAX_VERSION_CHARS
        && offer.version.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+'));
    let offered = Version::parse(&offer.version).filter(|_| plain).ok_or_else(malformed)?;
    if let Some(installed) = installed {
        // An installed version this build cannot read is never replaced
        // on a guess.
        let installed = Version::parse(installed).ok_or_else(|| {
            Error::local("The installed gateway has an unusual version, so updates cannot be compared.")
        })?;
        if offered <= installed {
            return Ok(None);
        }
    }
    // The only path accepted is the one the layout dictates, so a manifest
    // cannot point the download anywhere else.
    let expected_path = format!("gateway/{}/matrix-gateway-{target}.tar.gz", offer.version);
    let sha_ok = artifact.sha256.len() == 64
        && artifact.sha256.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if artifact.url != expected_path || !sha_ok || artifact.size == 0 || artifact.size > MAX_ARCHIVE_BYTES {
        return Err(malformed());
    }
    Ok(Some(Selected {
        version: offer.version.clone(),
        target: target.to_string(),
        path: expected_path,
        sha256: artifact.sha256.clone(),
        size: artifact.size,
    }))
}

/// Fetches the channel's manifest, checks its signature, and returns the
/// gateway it offers this machine, if that is newer than both retained bundles.
/// Works the same when the node binary itself is already current.
pub fn offered(
    client: &PlatformClient,
    channel: Channel,
    key: &ed25519_dalek::VerifyingKey,
    target: &str,
    installed: &Installed,
) -> Result<Option<Selected>> {
    let fetch = |path: &str| -> Result<Vec<u8>> {
        let reply = client.send(crate::http::Method::Get, path, None, &[])?;
        if reply.status != 200 {
            return Err(Error::remote(format!(
                "The update server answered HTTP {} for {path}. Try again later.",
                reply.status
            )));
        }
        Ok(reply.body)
    };
    let manifest_path = format!("/{}/manifest.json", channel.as_str());
    let bytes = fetch(&manifest_path)?;
    let signature = fetch(&format!("{manifest_path}.sig"))?;
    let manifest = crate::updater::verify_manifest(&bytes, &String::from_utf8_lossy(&signature), key)?;
    select(&manifest, channel, target, installed.newest_version()?)
}

/// One unpacked bundle: where, which, and the SHA-256 of the archive it
/// came from and of the two files that are checked before each start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bundle {
    pub dir: PathBuf,
    pub version: String,
    pub target: String,
    pub archive_sha256: String,
    pub description_sha256: String,
    pub entry_sha256: String,
}

impl Bundle {
    pub fn entry(&self) -> PathBuf {
        self.dir.join(ENTRY)
    }

    /// The bundle is where only the owner can change it, and the two
    /// recorded files are still the ones that were unpacked. The other
    /// files are not hashed again: there are thousands.
    pub fn verify(&self) -> Result<()> {
        let same =
            |file: PathBuf, expected: &str| fsutil::sha256_file(&file).is_ok_and(|found| found == expected);
        if fsutil::dir_is_unreplaceable(&self.dir, crate::privilege::current_uid())
            && same(self.dir.join("bundle.json"), &self.description_sha256)
            && same(self.entry(), &self.entry_sha256)
        {
            return Ok(());
        }
        Err(Error::local(format!(
            "{} is not the gateway matrix-node installed, so it was not started. Install it again to replace it.",
            self.dir.display()
        )))
    }
}

/// What is installed: the bundle in use, the one before it (kept for one
/// roll-back), and one being put in place.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current: Option<Bundle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous: Option<Bundle>,
    /// Named before its folder is moved into place, so an install cut
    /// short there is known to be ours and is redone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<Bundle>,
}

impl Installed {
    fn record_file(paths: &NodePaths) -> PathBuf {
        paths.config_dir.join("gateway-bundle.json")
    }

    /// A missing or unreadable record reads as nothing installed.
    pub fn load(paths: &NodePaths) -> Installed {
        fsutil::read_private_file(&Installed::record_file(paths), MAX_RECORD_BYTES)
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save(&self, paths: &NodePaths) -> Result<()> {
        fsutil::ensure_private_dir(&paths.config_dir)?;
        let mut bytes = serde_json::to_vec_pretty(self)
            .map_err(|err| Error::local(format!("Could not encode the gateway record: {err}")))?;
        bytes.push(b'\n');
        fsutil::write_private_atomic(&Installed::record_file(paths), &bytes)
    }

    fn knows(&self, dir: &Path) -> bool {
        [&self.current, &self.previous, &self.pending].into_iter().flatten().any(|bundle| bundle.dir == dir)
    }

    fn newest_version(&self) -> Result<Option<&str>> {
        let parse = |bundle: &Bundle| {
            Version::parse(&bundle.version).ok_or_else(|| {
                Error::local("The installed gateway has an unusual version, so updates cannot be compared.")
            })
        };
        match (&self.current, &self.previous) {
            (Some(current), Some(previous)) if parse(previous)? > parse(current)? => {
                Ok(Some(&previous.version))
            }
            (Some(current), _) => Ok(Some(&current.version)),
            (None, previous) => Ok(previous.as_ref().map(|bundle| bundle.version.as_str())),
        }
    }

    fn clear_pending(&mut self, paths: &NodePaths, root: &Path) -> Result<()> {
        let Some(pending) = &self.pending else { return Ok(()) };
        if pending.dir.parent() != Some(root)
            || pending.dir.file_name().and_then(|name| name.to_str()) != Some(pending.version.as_str())
            || [&self.current, &self.previous].into_iter().flatten().any(|bundle| bundle.dir == pending.dir)
        {
            return Err(Error::local("The pending gateway install has an unexpected path."));
        }
        match std::fs::symlink_metadata(&pending.dir) {
            Ok(meta) if meta.is_dir() => {
                std::fs::remove_dir_all(&pending.dir)
                    .map_err(|err| Error::io("remove", &pending.dir, err))?;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Ok(_) => return Err(Error::local("The pending gateway install folder was replaced.")),
            Err(err) => return Err(Error::io("inspect", &pending.dir, err)),
        }
        self.pending = None;
        self.save(paths)
    }
}

/// `~/.local/share/matrix-node/computer/gateway` (or under `XDG_DATA_HOME`).
pub fn default_root(env: EnvLookup<'_>) -> Result<PathBuf> {
    Ok(super::runtime::default_dir(env)?.with_file_name("gateway"))
}

/// What a bundle says about itself (`bundle.json` at its top).
#[derive(Debug, Deserialize)]
struct Description {
    version: String,
    entry: String,
    node: String,
    target: String,
}

fn unusable(version: &str) -> Error {
    Error::remote(format!("The gateway {version} download is not a usable bundle, so it was not installed."))
}

/// The path of one archive member, if it stays inside the bundle.
fn member_path(raw: &Path) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    if raw.as_os_str().len() > MAX_PATH_BYTES {
        return None;
    }
    let mut clean = PathBuf::new();
    let mut depth = 0;
    for part in raw.components() {
        match part {
            Component::CurDir => {}
            Component::Normal(name) if !name.as_bytes().contains(&0) => {
                clean.push(name);
                depth += 1;
            }
            // Absolute paths, `..` and anything else that could leave the folder.
            _ => return None,
        }
    }
    (depth > 0 && depth <= MAX_DEPTH).then_some(clean)
}

/// Unpacks `archive` into the new folder `tree`. Regular files and
/// folders only, within the limits; anything else refuses the whole archive.
fn unpack(archive: impl Read, tree: &Path, version: &str) -> Result<()> {
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let bad = || unusable(version);
    let folder = || {
        let mut builder = std::fs::DirBuilder::new();
        builder.recursive(true).mode(0o755);
        builder
    };
    let decoder = Capped { inner: flate2::read::GzDecoder::new(archive), left: MAX_UNPACKED_BYTES };
    let mut tar = tar::Archive::new(decoder);
    let (mut entries, mut bytes) = (0usize, 0u64);
    for entry in tar.entries().map_err(|_| bad())? {
        let mut entry = entry.map_err(|_| bad())?;
        entries += 1;
        if entries > MAX_ENTRIES {
            return Err(bad());
        }
        let relative = entry.path().ok().and_then(|path| member_path(&path)).ok_or_else(bad)?;
        let dest = tree.join(&relative);
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            folder().create(&dest).map_err(|err| Error::io("create", &dest, err))?;
            continue;
        }
        // Links, devices and pipes have no place in a bundle.
        if !kind.is_file() {
            return Err(bad());
        }
        let size = entry.size();
        bytes = bytes.saturating_add(size);
        if bytes > MAX_UNPACKED_BYTES {
            return Err(bad());
        }
        if let Some(parent) = dest.parent() {
            folder().create(parent).map_err(|err| Error::io("create", parent, err))?;
        }
        let executable = entry.header().mode().is_ok_and(|mode| mode & 0o111 != 0);
        // New files only: a name that appears twice refuses the archive.
        let mut out = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(if executable { 0o755 } else { 0o644 })
            .open(&dest)
            .map_err(|_| bad())?;
        let copied = std::io::copy(&mut entry.by_ref().take(size), &mut out).map_err(|_| bad())?;
        if copied != size {
            return Err(bad());
        }
    }
    // tar stops at its end marker; read on so the gzip trailer is checked too.
    std::io::copy(&mut tar.into_inner(), &mut std::io::sink()).map(|_| ()).map_err(|_| bad())
}

/// Removes a folder of ours inside the bundle root. Best effort.
fn remove_tree(dir: &Path) {
    if fsutil::is_real_dir(dir) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Downloads, checks and unpacks `selected` under `root`, and makes it the
/// bundle in use. The bundle that was in use is kept for one roll-back;
/// the one before that is removed. Nothing that is running is touched:
/// switching the gateway over is the caller's drain, stop and start.
pub fn install(
    paths: &NodePaths,
    client: &PlatformClient,
    channel: Channel,
    selected: &Selected,
    root: &Path,
) -> Result<Bundle> {
    use std::os::unix::fs::DirBuilderExt;
    if !root.is_absolute() {
        return Err(Error::local("The folder for the gateway must be an absolute path."));
    }
    if let Some(parent) = root.parent() {
        // Never group or other writable, whatever the umask.
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o755)
            .create(parent)
            .map_err(|err| Error::io("create", parent, err))?;
    }
    fsutil::ensure_private_dir(root)?;
    if !fsutil::dir_is_unreplaceable(root, crate::privilege::current_uid()) {
        return Err(Error::local(format!(
            "{} is under a directory other users can write to, so the gateway was not installed there.",
            root.display()
        )));
    }
    let mut installed = Installed::load(paths);
    let version = Version::parse(&selected.version)
        .ok_or_else(|| Error::local("The selected gateway has an invalid version."))?;
    if let Some(newest) = installed.newest_version()? {
        let newest = Version::parse(newest).ok_or_else(|| {
            Error::local("The installed gateway has an unusual version, so updates cannot be compared.")
        })?;
        if version <= newest {
            return Err(Error::local("The selected gateway is not newer than the retained releases."));
        }
    }
    installed.clear_pending(paths, root)?;
    let dest = root.join(&selected.version);
    if std::fs::symlink_metadata(&dest).is_ok() {
        return Err(Error::local(if installed.knows(&dest) {
            format!("Gateway {} is already installed at {}.", selected.version, dest.display())
        } else {
            format!(
                "{} already exists and was not installed by matrix-node, so it was left alone and the gateway \
                 was not installed.",
                dest.display()
            )
        }));
    }
    let staging = root.join(".matrix-node-gateway.staging");
    remove_tree(&staging);
    fsutil::ensure_private_dir(&staging)?;
    let result = (|| -> Result<Bundle> {
        let download = staging.join("download");
        let tree = staging.join("tree");
        let fetched = client.download(
            &format!("/{}/{}", channel.as_str(), selected.path),
            &download,
            MAX_ARCHIVE_BYTES,
        )?;
        if fetched.status != 200 {
            return Err(Error::remote(format!(
                "Gateway {} could not be downloaded (HTTP {}). Nothing was installed.",
                selected.version, fetched.status
            )));
        }
        if fetched.sha256 != selected.sha256 || fetched.bytes != selected.size {
            return Err(Error::remote(format!(
                "The gateway {} download does not match its signed checksum, so it was not installed.",
                selected.version
            )));
        }
        fsutil::ensure_private_dir(&tree)?;
        let archive = std::fs::File::open(&download).map_err(|err| Error::io("read", &download, err))?;
        unpack(archive, &tree, &selected.version)?;

        // What was unpacked must be what was signed, for this machine,
        // with the entry and the Node.js this node provides.
        let description_file = tree.join("bundle.json");
        let description: Description = fsutil::read_private_file(&description_file, MAX_DESCRIPTION_BYTES)
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or_else(|| unusable(&selected.version))?;
        let entry = tree.join(ENTRY);
        let entry_is_file = std::fs::symlink_metadata(&entry).is_ok_and(|meta| meta.is_file());
        if description.version != selected.version
            || description.target != selected.target
            || description.entry != ENTRY
            || description.node != NODE_MAJOR
            || !entry_is_file
        {
            return Err(unusable(&selected.version));
        }
        let bundle = Bundle {
            dir: dest.clone(),
            version: selected.version.clone(),
            target: selected.target.clone(),
            archive_sha256: selected.sha256.clone(),
            description_sha256: fsutil::sha256_file(&description_file)?,
            entry_sha256: fsutil::sha256_file(&entry)?,
        };
        // Named as pending before the folder moves, final once it is in place.
        installed.pending = Some(bundle.clone());
        installed.save(paths)?;
        std::fs::rename(&tree, &dest).map_err(|err| Error::io("install", &dest, err))?;
        let dropped = installed.previous.take();
        installed.previous = installed.current.take();
        installed.current = Some(bundle.clone());
        installed.pending = None;
        installed.save(paths)?;
        // Two bundles are kept, no more.
        if let Some(dropped) = dropped.filter(|dropped| dropped.dir.parent() == Some(root)) {
            remove_tree(&dropped.dir);
        }
        Ok(bundle)
    })();
    remove_tree(&staging);
    result
}

/// Goes back to the bundle that was in use before the last install, if it
/// is still the one that was recorded. The two swap places, so a second
/// roll-back returns to the newer one.
///
/// After a roll-back the newer version is still on disk as the kept
/// bundle, so `install` refuses to fetch that same version again: the way
/// forward is this function once more, or a release with a newer version.
///
/// Like the node's own update, the signed manifest carries no expiry or
/// sequence number: a release host that keeps serving an old manifest can
/// hold a machine on an old gateway, though it can never move it back.
pub fn rollback(paths: &NodePaths) -> Result<Bundle> {
    let mut installed = Installed::load(paths);
    let previous = installed
        .previous
        .take()
        .ok_or_else(|| Error::local("There is no earlier gateway on this machine to go back to."))?;
    previous.verify()?;
    installed.previous = installed.current.take();
    installed.current = Some(previous.clone());
    installed.save(paths)?;
    Ok(previous)
}

/// Removes the bundles matrix-node installed. A folder that is no longer
/// what was recorded is left in place and named in the notes.
pub fn uninstall(paths: &NodePaths) -> Result<Vec<String>> {
    let installed = Installed::load(paths);
    let mut notes = Vec::new();
    for bundle in [installed.current, installed.previous, installed.pending].into_iter().flatten() {
        if std::fs::symlink_metadata(&bundle.dir).is_err() {
            continue;
        }
        if bundle.verify().is_ok() {
            remove_tree(&bundle.dir);
            if let Some(root) = bundle.dir.parent() {
                // Only removed when nothing else is in it.
                let _ = std::fs::remove_dir(root);
            }
        } else {
            notes.push(format!(
                "{} is not what matrix-node installed any more, so it was left in place.",
                bundle.dir.display()
            ));
        }
    }
    fsutil::remove_file_if_exists(&Installed::record_file(paths))?;
    Ok(notes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest(gateway: serde_json::Value) -> Manifest {
        let mut manifest = serde_json::json!({
            "version": "0.1.0", "channel": "stable", "targets": {}
        });
        if !gateway.is_null() {
            manifest["gateway"] = gateway;
        }
        serde_json::from_value(manifest).unwrap()
    }

    fn offer(version: &str, target: &str) -> serde_json::Value {
        serde_json::json!({"version": version, "targets": {target: {
            "url": format!("gateway/{version}/matrix-gateway-{target}.tar.gz"),
            "sha256": "a".repeat(64), "size": 1234}}})
    }

    #[test]
    fn a_newer_gateway_for_this_machine_is_selected_whatever_the_node_binary_version() {
        // The manifest's own version is this build's: the binary is current.
        let manifest = manifest(offer("1.4.0", "linux-x64"));
        let selected = select(&manifest, Channel::Stable, "linux-x64", Some("1.3.9")).unwrap().unwrap();
        assert_eq!(selected.path, "gateway/1.4.0/matrix-gateway-linux-x64.tar.gz");
        assert_eq!((selected.version.as_str(), selected.size), ("1.4.0", 1234));
        assert!(select(&manifest, Channel::Stable, "linux-x64", None).unwrap().is_some(), "a first install");
    }

    #[test]
    fn no_offer_an_unmatched_machine_or_nothing_newer_leaves_what_is_installed() {
        assert_eq!(
            select(&manifest(serde_json::Value::Null), Channel::Stable, "linux-x64", None).unwrap(),
            None
        );
        let manifest = manifest(offer("1.4.0", "linux-arm64"));
        assert_eq!(select(&manifest, Channel::Stable, "linux-x64", None).unwrap(), None);
        // An old signed manifest cannot bring an old gateway back, nor the same one again.
        for installed in ["1.4.0", "1.4.1", "2.0.0"] {
            assert_eq!(select(&manifest, Channel::Stable, "linux-arm64", Some(installed)).unwrap(), None);
        }
        assert!(select(&manifest, Channel::Stable, "linux-arm64", Some("not a version")).is_err());
    }

    #[test]
    fn another_channel_or_a_malformed_offer_is_refused() {
        let good = manifest(offer("1.4.0", "linux-x64"));
        assert!(select(&good, Channel::Preview, "linux-x64", None).is_err());

        let mut elsewhere = offer("1.4.0", "linux-x64");
        elsewhere["targets"]["linux-x64"]["url"] = "gateway/1.4.0/../../x.tar.gz".into();
        let mut other_version = offer("1.4.0", "linux-x64");
        other_version["targets"]["linux-x64"]["url"] = "gateway/1.3.0/matrix-gateway-linux-x64.tar.gz".into();
        let mut short_sha = offer("1.4.0", "linux-x64");
        short_sha["targets"]["linux-x64"]["sha256"] = "abc".into();
        let mut empty = offer("1.4.0", "linux-x64");
        empty["targets"]["linux-x64"]["size"] = 0.into();
        let mut huge = offer("1.4.0", "linux-x64");
        huge["targets"]["linux-x64"]["size"] = (MAX_ARCHIVE_BYTES + 1).into();
        for bad in [
            elsewhere,
            other_version,
            short_sha,
            empty,
            huge,
            offer("latest", "linux-x64"),
            offer("1.4.0/../..", "linux-x64"),
        ] {
            assert!(select(&manifest(bad.clone()), Channel::Stable, "linux-x64", None).is_err(), "{bad}");
        }
    }

    /// The fixture the release writer's side signs and its TypeScript
    /// reader accepts (`tests/contracts/compute-nodes.test.ts`): the node
    /// must verify the same bytes and select the same archives from them.
    #[test]
    fn the_shared_signed_gateway_fixture_verifies_and_offers_both_machine_kinds() {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine;
        let fixture = crate::fixtures::read("release-manifest-gateway.json");
        let text = fixture["manifest"].as_str().unwrap();
        let signature = fixture["signature"].as_str().unwrap();
        let key = crate::updater::release_key().expect("the development key in a debug build");
        assert_eq!(fixture["publicKey"], URL_SAFE_NO_PAD.encode(key.as_bytes()));

        let manifest = crate::updater::verify_manifest(text.as_bytes(), signature, &key).unwrap();
        for (target, size) in [("linux-x64", 209_715_200), ("linux-arm64", 12_345_678)] {
            let selected = select(&manifest, Channel::Stable, target, Some("1.3.9")).unwrap().unwrap();
            assert_eq!(selected.path, format!("gateway/1.4.0/matrix-gateway-{target}.tar.gz"));
            assert_eq!((selected.version.as_str(), selected.size), ("1.4.0", size));
            assert_eq!(select(&manifest, Channel::Stable, target, Some("1.4.0")).unwrap(), None);
        }
        // The largest archive the fixture names is exactly the largest accepted.
        assert_eq!(MAX_ARCHIVE_BYTES, 209_715_200);
        // The node binary's own entry in the same manifest is untouched by the gateway's.
        assert_eq!(manifest.version, "0.2.0");

        // One changed byte anywhere in the signed text, the gateway part included, is refused.
        let altered =
            text.replace("gateway/1.4.0/matrix-gateway-linux-x64", "gateway/1.4.0/matrix-gateway-linux-x65");
        assert_ne!(altered, text);
        assert!(crate::updater::verify_manifest(altered.as_bytes(), signature, &key).is_err());
    }

    #[test]
    fn members_stay_inside_the_bundle() {
        assert_eq!(member_path(Path::new("./gateway/a.mjs")), Some(PathBuf::from("gateway/a.mjs")));
        assert_eq!(member_path(Path::new("bundle.json")), Some(PathBuf::from("bundle.json")));
        for bad in ["/etc/passwd", "../x", "gateway/../../x", ".", "", "a/./../b"] {
            assert_eq!(member_path(Path::new(bad)), None, "{bad:?}");
        }
        let deep = vec!["d"; MAX_DEPTH + 1].join("/");
        assert_eq!(member_path(Path::new(&deep)), None);
        assert_eq!(member_path(Path::new(&"x".repeat(MAX_PATH_BYTES + 1))), None);
    }

    #[test]
    fn only_machines_a_gateway_is_built_for_have_a_target() {
        assert_eq!(target_key("linux", "x86_64"), Some("linux-x64"));
        assert_eq!(target_key("linux", "aarch64"), Some("linux-arm64"));
        assert_eq!(target_key("linux", "arm"), None);
        assert_eq!(target_key("macos", "aarch64"), None);
        assert!(super::super::runtime::VERSION.starts_with(&format!("{NODE_MAJOR}.")));
    }
}
