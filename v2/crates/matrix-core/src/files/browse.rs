use super::{Error, File, OpenOptions, OpenOptionsExt, Path, Result, Value, Version, json, libc};
use nix::{
    errno::Errno,
    fcntl::{AtFlags, OFlag, openat},
    sys::stat::{FileStat, Mode, SFlag, fstatat},
};
use std::{
    ffi::CStr,
    os::fd::IntoRawFd,
    time::{Duration, Instant},
};

pub(super) struct Home<'a> {
    root: &'a Path,
    dir: File,
    start: Instant,
}

pub(super) fn child(folder: &str, name: &str) -> Result<String> {
    if name.is_empty()
        || name.len() > 255
        || matches!(name, "." | "..")
        || name.contains(['/', '\0'])
    {
        return Err(Error::Params);
    }
    let path = format!("{folder}/{name}");
    if path.len() > 4096 {
        return Err(Error::Params);
    }
    Ok(path)
}

pub(super) fn split(path: &str) -> Result<(&str, &str)> {
    path.rsplit_once('/').ok_or(Error::Invalid("not-allowed"))
}

pub(super) fn info(dir: &File, name: &str) -> Result<FileStat> {
    Ok(fstatat(dir, name, AtFlags::AT_SYMLINK_NOFOLLOW)?)
}

pub(super) fn kind(st: &FileStat) -> Result<&'static str> {
    match SFlag::from_bits_truncate(st.st_mode) & SFlag::S_IFMT {
        SFlag::S_IFREG => Ok("file"),
        SFlag::S_IFDIR => Ok("folder"),
        SFlag::S_IFLNK => Ok("symlink"),
        _ => Err(Error::Invalid("not-allowed")),
    }
}

pub(super) fn version(st: &FileStat) -> Version {
    Version {
        size: st.st_size.max(0) as u64,
        mtime_ms: (st.st_mtime.max(0) as u64)
            .saturating_mul(1000)
            .saturating_add(st.st_mtime_nsec as u64 / 1_000_000),
    }
}

fn describe(path: &str, name: &str, st: &FileStat) -> Result<Value> {
    let kind = kind(st)?;
    let version = version(st);
    Ok(
        json!({"name":name,"kind":kind,"path":path,"size":if kind=="file"{version.size}else{0},"mtimeMs":version.mtime_ms}),
    )
}

struct Directory(*mut libc::DIR);
impl Drop for Directory {
    fn drop(&mut self) {
        // fdopendir transfers ownership to this guard.
        unsafe {
            libc::closedir(self.0);
        }
    }
}

pub(super) fn names(dir: &File, limit: usize, copying: bool) -> Result<Vec<String>> {
    let fd = dir.try_clone()?.into_raw_fd();
    let stream = unsafe { libc::fdopendir(fd) };
    if stream.is_null() {
        let err = Errno::last();
        unsafe {
            libc::close(fd);
        }
        return Err(err.into());
    }
    let guard = Directory(stream);
    let mut names = vec![];
    for _ in 0..limit + 2 {
        Errno::clear();
        let entry = unsafe { libc::readdir(guard.0) };
        if entry.is_null() {
            if Errno::last_raw() != 0 {
                return Err(Errno::last().into());
            }
            break;
        }
        // Copy before readdir reuses its buffer.
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
        let Ok(name) = name.to_str() else {
            if copying {
                return Err(Error::Invalid("not-allowed"));
            }
            continue;
        };
        if !matches!(name, "." | "..") {
            names.push(name.to_owned());
            if names.len() == limit {
                break;
            }
        }
    }
    Ok(names)
}

impl<'a> Home<'a> {
    pub fn new(root: &'a Path) -> Result<Self> {
        let dir = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(root)?;
        Ok(Self {
            root,
            dir,
            start: Instant::now(),
        })
    }

    pub fn check(&self) -> Result<()> {
        if self.start.elapsed() > Duration::from_secs(4) {
            return Err(Error::Invalid("unavailable"));
        }
        Ok(())
    }

    pub fn path(&self, input: &str) -> Result<String> {
        if input.len() > 4096 || input.contains('\0') {
            return Err(Error::Params);
        }
        let rest = Path::new(input)
            .strip_prefix("~")
            .or_else(|_| Path::new(input).strip_prefix(self.root))
            .map_err(|_| Error::Invalid("not-allowed"))?;
        let mut path = "~".to_owned();
        for part in rest.iter() {
            let name = part.to_str().ok_or(Error::Params)?;
            if name == ".." {
                return Err(Error::Invalid("not-allowed"));
            }
            path = child(&path, name)?;
        }
        Ok(path)
    }

    pub fn folder(&self, path: &str) -> Result<File> {
        let mut dir = self.dir.try_clone()?;
        for name in self.path(path)?.split('/').skip(1) {
            let flags = OFlag::O_RDONLY | OFlag::O_DIRECTORY | OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC;
            dir = openat(dir, name, flags, Mode::empty())?.into();
        }
        Ok(dir)
    }

    pub fn entry(&self, input: &str) -> Result<Value> {
        let path = self.path(input)?;
        if path == "~" {
            return describe("~", "~", &info(&self.dir, ".")?);
        }
        let (parent, name) = split(&path)?;
        describe(&path, name, &info(&self.folder(parent)?, name)?)
    }

    pub fn list(
        &self,
        input: &str,
        hidden: bool,
        cursor: Option<String>,
        limit: usize,
    ) -> Result<Value> {
        let cursor = cursor.as_deref().unwrap_or("0");
        if !(1..=5000).contains(&limit)
            || cursor.len() > 16
            || !cursor.bytes().all(|b| b.is_ascii_digit())
        {
            return Err(Error::Params);
        }
        let offset = cursor.parse::<usize>().map_err(|_| Error::Params)?;
        let path = self.path(input)?;
        let dir = self.folder(&path)?;
        let raw = names(&dir, 50001, false)?;
        let truncated = raw.len() > 50000;
        let mut found = Vec::new();
        for name in raw.into_iter().take(50000) {
            if !hidden && name.starts_with('.') || path.len() + name.len() + 1 > 4096 {
                continue;
            }
            self.check()?;
            let st = match info(&dir, &name) {
                Err(Error::System(Errno::ENOENT)) => continue,
                other => other?,
            };
            if let Ok(kind) = kind(&st) {
                found.push((kind != "folder", name, st))
            }
        }
        found.sort_unstable_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
        let total = found.len();
        let mut entries = vec![];
        let mut budget = 960 * 1024;
        for (_, name, st) in found.into_iter().skip(offset).take(limit) {
            let entry = describe(&child(&path, &name)?, &name, &st)?;
            let cost = serde_json::to_vec(&entry)?.len() + 1;
            if cost > budget {
                break;
            }
            budget -= cost;
            entries.push(entry)
        }
        let next = offset + entries.len();
        Ok(
            json!({"folder":self.entry(&path)?,"entries":entries,"nextCursor":(next<total).then(||next.to_string()),"total":total,"truncated":truncated}),
        )
    }
}
