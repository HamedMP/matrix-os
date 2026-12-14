use crate::{Error, Result, files};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    env,
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Deserialize)]
pub struct Pins {
    pub version: String,
    pub name: String,
    targets: BTreeMap<String, Target>,
    #[cfg(all(test, target_os = "linux", target_arch = "x86_64"))]
    #[serde(rename = "upgradeTestLinuxX64")]
    pub previous: Target,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    url: String,
    sha256: String,
    pub(super) binary_sha256: String,
}

pub fn load() -> Result<Pins> {
    Ok(serde_json::from_str(include_str!(
        "../../../../engine/pins.json"
    ))?)
}
impl Pins {
    pub fn target(&self) -> Result<&Target> {
        let os = match env::consts::OS {
            "macos" => "darwin",
            other => other,
        };
        let arch = match env::consts::ARCH {
            "aarch64" => "arm64",
            "x86_64" => "x64",
            other => other,
        };
        self.targets
            .get(&format!("{os}-{arch}"))
            .ok_or(Error::Invalid("unsupported platform"))
    }

    pub fn binary(&self) -> Result<PathBuf> {
        let target = self.target()?;
        let bundled = env::current_exe()?.with_file_name(&self.name);
        if bundled.try_exists()? || !cfg!(debug_assertions) {
            verify(&bundled, &target.binary_sha256)?;
            return Ok(bundled);
        }
        let cache = env::var_os("MATRIX_ENGINE_CACHE")
            .map(PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/engine"));
        target.fetch(&cache, &self.name)
    }
}

fn verify(path: &Path, expected: &str) -> Result<()> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(Error::Invalid("expected regular file"));
    }
    let mut sha = Sha256::new();
    let mut chunk = [0; 65536];
    loop {
        let n = file.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        sha.update(&chunk[..n]);
    }
    if files::hex(&sha.finalize()) != expected {
        return Err(Error::Invalid("engine checksum mismatch"));
    }
    Ok(())
}

impl Target {
    pub fn fetch(&self, cache: &Path, name: &str) -> Result<PathBuf> {
        if !cache.is_absolute() {
            return Err(Error::Invalid("expected absolute engine cache"));
        }
        files::private_dir(cache)?;
        let dest = cache.join(&self.binary_sha256);
        if !dest.try_exists()? {
            let tmp = tempfile::tempdir_in(cache)?;
            let archive = tmp.path().join("archive");
            let download = Command::new("/usr/bin/curl")
                .args([
                    "-q",
                    "--fail",
                    "--silent",
                    "--proto",
                    "=https",
                    "--max-filesize",
                    "67108864",
                    "--max-time",
                    "15",
                    "-o",
                ])
                .arg(&archive)
                .arg(&self.url)
                .status()?;
            if !download.success() {
                return Err(Error::Invalid("engine download failed"));
            }
            verify(&archive, &self.sha256)?;
            let extract = Command::new("/usr/bin/tar")
                .env_remove("TAR_OPTIONS")
                .current_dir(tmp.path())
                .args(["-xzf", "archive", "--", name])
                .status()?;
            if !extract.success() {
                return Err(Error::Invalid("engine extraction failed"));
            }
            let exe = tmp.path().join(name);
            verify(&exe, &self.binary_sha256)?;
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o700))?;
            fs::rename(exe, &dest)?;
        }
        verify(&dest, &self.binary_sha256)?;
        Ok(dest)
    }
}
