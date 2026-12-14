use crate::{Error, Result};
use nix::{libc, unistd::Uid};
use std::{
    fs::{self, File, OpenOptions, Permissions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::Path,
};

pub fn private_dir(path: &Path) -> Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() || meta.uid() != Uid::effective().as_raw() {
        return Err(Error::Invalid("expected a private directory"));
    }
    if meta.mode() & 0o777 != 0o700 {
        fs::set_permissions(path, Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub fn private_file(path: &Path, append: bool) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(append)
        .append(append)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file()
        || meta.uid() != Uid::effective().as_raw()
        || meta.mode() & 0o077 != 0
        || meta.nlink() != 1
    {
        return Err(Error::Invalid("expected a private regular file"));
    }
    Ok(file)
}

pub fn atomic(path: &Path, bytes: &[u8], mode: u32, exclusive: bool) -> Result<()> {
    let dir = path.parent().ok_or(Error::Invalid("missing parent"))?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file()
        .set_permissions(Permissions::from_mode(mode))?;
    tmp.as_file().sync_all()?;
    if exclusive {
        tmp.persist_noclobber(path)
    } else {
        tmp.persist(path)
    }
    .map_err(|e| e.error)?;
    File::open(dir)?.sync_all()?;
    Ok(())
}

pub fn try_lock(path: &Path) -> Result<Option<File>> {
    let file = private_file(path, true)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

pub fn computer_id(path: &Path) -> Result<String> {
    use ed25519_dalek::SigningKey;
    use sha2::{Digest, Sha256};
    let mut seed = zeroize::Zeroizing::new([0u8; 32]);
    match private_file(path, false) {
        Ok(mut file) if file.metadata()?.len() == 32 => file.read_exact(seed.as_mut_slice())?,
        Err(Error::Io(e)) if e.kind() == io::ErrorKind::NotFound => {
            getrandom::fill(seed.as_mut_slice())?;
            atomic(path, seed.as_slice(), 0o600, true)?;
        }
        Ok(_) => return Err(Error::Invalid("invalid identity")),
        Err(e) => return Err(e),
    }
    let public = SigningKey::from_bytes(&seed).verifying_key();
    Ok(format!("cmp_{}", hex(&Sha256::digest(public.as_bytes()))))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

mod browse;
mod change;
mod content;
#[cfg(test)]
mod tests;

use browse::Home;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(
    tag = "method",
    content = "params",
    rename_all = "camelCase",
    deny_unknown_fields
)]
enum Request {
    List {
        path: String,
        hidden: Option<bool>,
        cursor: Option<String>,
        limit: Option<usize>,
    },
    Stat {
        path: String,
    },
    Create {
        folder: String,
        name: String,
        kind: Kind,
    },
    Read {
        path: String,
    },
    Write {
        path: String,
        expected: Version,
        bytes: String,
    },
    Download {
        path: String,
    },
    Upload {
        folder: String,
        name: String,
        bytes: String,
    },
    Rename {
        path: String,
        name: String,
    },
    Transfer {
        paths: Vec<String>,
        folder: String,
        mode: Mode,
    },
    Duplicate {
        path: String,
    },
    Trash {
        paths: Vec<String>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    File,
    Folder,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Move,
    Copy,
}
#[derive(Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Version {
    size: u64,
    mtime_ms: u64,
}

fn run(root: &Path, method: &str, params: Value) -> Result<Value> {
    let request = serde_json::from_value(json!({"method":method,"params":params}))
        .map_err(|_| Error::Params)?;
    let home = Home::new(root)?;
    match request {
        Request::List {
            path,
            hidden,
            cursor,
            limit,
        } => home.list(
            &path,
            hidden.unwrap_or(false),
            cursor,
            limit.unwrap_or(5000),
        ),
        Request::Stat { path } => home.entry(&path),
        Request::Create { folder, name, kind } => home.create(&folder, &name, kind),
        Request::Read { path } => home.read(&path, true),
        Request::Download { path } => home.read(&path, false),
        Request::Write {
            path,
            expected,
            bytes,
        } => home.write(&path, expected, &bytes),
        Request::Upload {
            folder,
            name,
            bytes,
        } => home.upload(&folder, &name, &bytes),
        Request::Rename { path, name } => home.rename(&path, &name),
        Request::Transfer {
            paths,
            folder,
            mode,
        } => home.transfer(paths, &folder, mode),
        Request::Duplicate { path } => home.duplicate(&path),
        Request::Trash { paths } => home.trash(paths),
    }
}

fn code(error: Error) -> &'static str {
    match error {
        Error::Invalid(code) => code,
        Error::Params => "invalid",
        Error::System(errno) => code(Error::Io(errno.into())),
        Error::Io(e) => match e.raw_os_error() {
            Some(libc::ENOENT) => "not-found",
            Some(libc::EACCES | libc::EPERM | libc::ELOOP) => "not-allowed",
            Some(libc::ENOTDIR) => "not-a-folder",
            Some(libc::EEXIST | libc::ENOTEMPTY) => "exists",
            Some(libc::ENAMETOOLONG | libc::EINVAL) => "invalid",
            _ => "failed",
        },
        _ => "failed",
    }
}

pub async fn rpc(method: &str, params: Value) -> Result<Value> {
    use tokio::{sync::Semaphore, time::timeout};
    static SLOTS: Semaphore = Semaphore::const_new(4);
    static WRITER: Semaphore = Semaphore::const_new(1);
    let permit = SLOTS.try_acquire().map_err(|_| Error::Invalid("busy"))?;
    let writer = match method {
        "files.list" | "files.stat" | "files.read" | "files.download" => None,
        _ => Some(
            timeout(std::time::Duration::from_secs(2), WRITER.acquire())
                .await?
                .map_err(|_| Error::Invalid("busy"))?,
        ),
    };
    let method = method.trim_start_matches("files.").to_owned();
    let root = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute() && p.parent().is_some())
        .ok_or(Error::Params)?;
    let job = tokio::task::spawn_blocking(move || {
        let _permits = (permit, writer);
        match run(&root, &method, params) {
            Ok(value) => json!({"ok":true,"value":value}),
            Err(error) => json!({"ok":false,"error":code(error)}),
        }
    });
    Ok(timeout(crate::wire::DEADLINE, job).await??)
}
