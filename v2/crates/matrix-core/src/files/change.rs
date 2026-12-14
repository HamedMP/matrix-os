use super::{
    Error, File, Kind, Mode, Result, Value,
    browse::{Home, child, info, kind, names, split},
    content, json,
};
use nix::{
    errno::Errno,
    sys::stat::{Mode as Permissions, mkdirat},
};

#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub(super) fn exclusive(src: &File, old: &str, dst: &File, new: &str) -> Result<()> {
    use nix::fcntl::{RenameFlags, renameat2};
    Ok(renameat2(
        src,
        old,
        dst,
        new,
        RenameFlags::RENAME_NOREPLACE,
    )?)
}

#[cfg(target_os = "macos")]
pub(super) fn exclusive(src: &File, old: &str, dst: &File, new: &str) -> Result<()> {
    use nix::libc;
    use std::{ffi::CString, os::fd::AsRawFd};
    let old = CString::new(old).map_err(|_| Error::Params)?;
    let new = CString::new(new).map_err(|_| Error::Params)?;
    let result = unsafe {
        libc::renameatx_np(
            src.as_raw_fd(),
            old.as_ptr(),
            dst.as_raw_fd(),
            new.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    Errno::result(result)?;
    Ok(())
}

#[cfg(not(any(target_os = "macos", all(target_os = "linux", target_env = "gnu"))))]
pub(super) fn exclusive(_: &File, _: &str, _: &File, _: &str) -> Result<()> {
    Err(Error::Invalid("unavailable"))
}

fn candidate(name: &str, index: usize, copy: bool) -> String {
    let suffix = if copy { " copy" } else { "" };
    let number = if index == 1 {
        String::new()
    } else {
        format!(" {index}")
    };
    let dot = name.rfind('.').filter(|i| *i > 0).unwrap_or(name.len());
    format!("{}{suffix}{number}{}", &name[..dot], &name[dot..])
}

struct Budget {
    entries: usize,
    bytes: usize,
}

impl Home<'_> {
    pub fn create(&self, folder: &str, name: &str, kind: Kind) -> Result<Value> {
        let folder = self.path(folder)?;
        let path = child(&folder, name)?;
        let dir = self.folder(&folder)?;
        match kind {
            Kind::Folder => mkdirat(&dir, name, Permissions::S_IRWXU)?,
            Kind::File => content::save(&dir, name, &[], None)?,
        }
        self.entry(&path)
    }

    pub fn rename(&self, input: &str, new: &str) -> Result<Value> {
        let path = self.path(input)?;
        let (parent, name) = split(&path)?;
        let next = child(parent, new)?;
        let dir = self.folder(parent)?;
        if name != new {
            exclusive(&dir, name, &dir, new)?
        }
        self.entry(&next)
    }

    fn sources(&self, paths: Vec<String>) -> Result<Vec<String>> {
        if paths.is_empty() || paths.len() > 32 {
            return Err(Error::Params);
        }
        paths
            .iter()
            .map(|p| {
                let path = self.path(p)?;
                split(&path)?;
                self.entry(&path)?;
                Ok(path)
            })
            .collect()
    }

    fn copy(&self, path: &str, next: &str, budget: &mut Budget, depth: usize) -> Result<()> {
        self.check()?;
        if depth > 32 || budget.entries == 0 {
            return Err(Error::Invalid("too-large"));
        }
        budget.entries -= 1;
        let (parent, name) = split(path)?;
        let (dest, new) = split(next)?;
        let dir = self.folder(parent)?;
        let target = self.folder(dest)?;
        if kind(&info(&dir, name)?)? == "folder" {
            let entries = names(&self.folder(path)?, budget.entries + 1, true)?;
            if entries.len() > budget.entries {
                return Err(Error::Invalid("too-large"));
            }
            mkdirat(&target, new, Permissions::S_IRWXU)?;
            for item in entries {
                self.copy(
                    &child(path, &item)?,
                    &child(next, &item)?,
                    budget,
                    depth + 1,
                )?;
            }
        } else {
            let (bytes, _) = content::read(&dir, name)?;
            budget.bytes = budget
                .bytes
                .checked_sub(bytes.len())
                .ok_or(Error::Invalid("too-large"))?;
            content::save(&target, new, &bytes, None)?;
        }
        Ok(())
    }

    pub fn transfer(&self, paths: Vec<String>, folder: &str, mode: Mode) -> Result<Value> {
        let paths = self.sources(paths)?;
        let folder = self.path(folder)?;
        let dest = self.folder(&folder)?;
        let mut entries = vec![];
        let mut budget = Budget {
            entries: 500,
            bytes: 16 * 1024 * 1024,
        };
        for path in paths {
            self.check()?;
            let (parent, name) = split(&path)?;
            if folder == path || folder.starts_with(&format!("{path}/")) {
                return Err(Error::Params);
            }
            if parent == folder && matches!(mode, Mode::Move) {
                entries.push(self.entry(&path)?);
                continue;
            }
            let src = self.folder(parent)?;
            let mut placed = None;
            for index in 1..=100 {
                let new = candidate(name, index, parent == folder);
                let next = child(&folder, &new)?;
                match info(&dest, &new) {
                    Ok(_) => continue,
                    Err(Error::System(Errno::ENOENT)) => (),
                    Err(error) => return Err(error),
                }
                match mode {
                    Mode::Move => exclusive(&src, name, &dest, &new)?,
                    Mode::Copy => self.copy(&path, &next, &mut budget, 0)?,
                }
                placed = Some(self.entry(&next)?);
                break;
            }
            entries.push(placed.ok_or(Error::Invalid("exists"))?);
        }
        Ok(json!({"entries":entries}))
    }

    pub fn duplicate(&self, input: &str) -> Result<Value> {
        let path = self.path(input)?;
        let (parent, _) = split(&path)?;
        Ok(self.transfer(vec![path.clone()], parent, Mode::Copy)?["entries"][0].take())
    }

    pub fn trash(&self, paths: Vec<String>) -> Result<Value> {
        let paths = self.sources(paths)?;
        let count = paths.len();
        if paths
            .iter()
            .any(|p| p == "~/.Trash" || p.starts_with("~/.Trash/"))
        {
            return Err(Error::Invalid("not-allowed"));
        }
        match mkdirat(self.folder("~")?, ".Trash", Permissions::S_IRWXU) {
            Ok(()) | Err(Errno::EEXIST) => (),
            Err(e) => return Err(e.into()),
        }
        self.transfer(paths, "~/.Trash", Mode::Move)?;
        Ok(json!({"trashed":count}))
    }
}
