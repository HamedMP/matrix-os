use crate::{Error, Result};
use std::{
    env, fs,
    io::Read,
    os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

pub const SESSION: &str = "default";
const MAX_SESSIONS: usize = 64;

#[derive(Clone, Debug)]
pub struct Roots {
    pub state: PathBuf,
}

impl Roots {
    pub fn from_env() -> Result<Self> {
        let state = env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| env::home_dir().map(|h| h.join(".local/state")))
            .ok_or(Error::Invalid("no state directory"))?;
        let pins: serde_json::Value =
            serde_json::from_str(include_str!("../../../../engine/pins.json"))?;
        let name = pins["name"]
            .as_str()
            .filter(|n| session_name(n))
            .ok_or(Error::Invalid("invalid engine pin"))?;
        Ok(Self {
            state: state.join(name),
        })
    }
}

pub fn session_name(name: &str) -> bool {
    (1..=32).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn owned(meta: &fs::Metadata) -> bool {
    meta.uid() == nix::unistd::Uid::effective().as_raw()
}

pub fn socket(roots: &Roots, session: &str) -> Result<Option<PathBuf>> {
    if !session_name(session) {
        return Err(Error::Params);
    }
    let lock = roots.state.join(session).join("core.lock");
    let mut file = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK)
        .open(&lock)
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let meta = file.metadata()?;
    if !meta.is_file() || !owned(&meta) || meta.len() > 4096 {
        return Ok(None);
    }
    let mut text = String::new();
    file.read_to_string(&mut text)?;
    let path = Path::new(text.trim());
    let valid = path.is_absolute()
        && path.as_os_str().len() <= 104
        && path.extension().is_some_and(|e| e == "sock");
    if !valid {
        return Ok(None);
    }
    match fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_socket() && owned(&m) => Ok(Some(path.to_owned())),
        Ok(_) => Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

pub fn sessions(roots: &Roots) -> Result<Vec<(String, bool)>> {
    let entries = match fs::read_dir(&roots.state) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.into()),
    };
    let mut found = Vec::new();
    for entry in entries.take(256) {
        let entry = entry?;
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !session_name(&name) || !entry.file_type()?.is_dir() {
            continue;
        }
        let running = socket(roots, &name)?.is_some();
        found.push((name, running));
        if found.len() >= MAX_SESSIONS {
            break;
        }
    }
    found.sort();
    Ok(found)
}
