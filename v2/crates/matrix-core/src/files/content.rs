use super::{
    Error, File, Read, Result, Value, Version, Write,
    browse::{Home, child, info, kind, split, version},
    json,
};
use nix::{
    fcntl::{OFlag, openat, renameat},
    sys::stat::{Mode, fstat},
    unistd::{UnlinkatFlags, unlinkat},
};
use std::time::{Duration, UNIX_EPOCH};

const MAX_BYTES: usize = 448 * 1024;

fn decode(bytes: &str) -> Result<Vec<u8>> {
    if bytes.len() > MAX_BYTES * 2 {
        return Err(Error::Invalid("too-large"));
    }
    if !bytes.is_ascii() || !bytes.len().is_multiple_of(2) {
        return Err(Error::Params);
    }
    (0..bytes.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&bytes[i..i + 2], 16).map_err(|_| Error::Params))
        .collect()
}

fn encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        for digit in [byte >> 4, byte & 15] {
            out.push(b"0123456789abcdef"[digit as usize] as char)
        }
    }
    out
}

fn text(bytes: &[u8]) -> Result<()> {
    if bytes.contains(&0) || std::str::from_utf8(bytes).is_err() {
        return Err(Error::Invalid("not-text"));
    }
    Ok(())
}

pub(super) fn read(dir: &File, name: &str) -> Result<(Vec<u8>, Version)> {
    if kind(&info(dir, name)?)? != "file" {
        return Err(Error::Invalid("not-a-file"));
    }
    let flags = OFlag::O_RDONLY | OFlag::O_NONBLOCK | OFlag::O_CLOEXEC | OFlag::O_NOFOLLOW;
    let file = File::from(openat(dir, name, flags, Mode::empty())?);
    let st = fstat(&file)?;
    if kind(&st)? != "file" || st.st_nlink != 1 {
        return Err(Error::Invalid("not-allowed"));
    }
    let before = version(&st);
    if before.size > MAX_BYTES as u64 {
        return Err(Error::Invalid("too-large"));
    }
    let mut data = vec![];
    (&file).take(MAX_BYTES as u64 + 1).read_to_end(&mut data)?;
    if data.len() as u64 != before.size || version(&fstat(&file)?) != before {
        return Err(Error::Invalid("conflict"));
    }
    Ok((data, before))
}

pub(super) fn save(dir: &File, name: &str, data: &[u8], expected: Option<Version>) -> Result<()> {
    let mut random = [0; 16];
    getrandom::fill(&mut random)?;
    let temp = format!(".mos-{}", encode(&random));
    let flags =
        OFlag::O_WRONLY | OFlag::O_CREAT | OFlag::O_EXCL | OFlag::O_CLOEXEC | OFlag::O_NOFOLLOW;
    let mut file = File::from(openat(
        dir,
        temp.as_str(),
        flags,
        Mode::S_IRUSR | Mode::S_IWUSR,
    )?);
    let result = (|| {
        file.write_all(data)?;
        if let Some(expected) = expected {
            let st = info(dir, name)?;
            if kind(&st)? != "file" || st.st_nlink != 1 || version(&st) != expected {
                return Err(Error::Invalid("conflict"));
            }
            if version(&fstat(&file)?) == expected {
                file.set_modified(UNIX_EPOCH + Duration::from_millis(expected.mtime_ms + 1))?;
            }
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(st.st_mode as u32 & 0o777))?;
            file.sync_all()?;
            if version(&info(dir, name)?) != expected {
                return Err(Error::Invalid("conflict"));
            }
            renameat(dir, temp.as_str(), dir, name)?;
        } else {
            file.sync_all()?;
            super::change::exclusive(dir, &temp, dir, name)?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = unlinkat(dir, temp.as_str(), UnlinkatFlags::NoRemoveDir);
    }
    result
}

impl Home<'_> {
    pub fn read(&self, input: &str, as_text: bool) -> Result<Value> {
        let path = self.path(input)?;
        let (parent, name) = split(&path)?;
        let (bytes, version) = read(&self.folder(parent)?, name)?;
        if as_text {
            text(&bytes)?
        }
        Ok(json!({"entry":self.entry(&path)?,"bytes":encode(&bytes),"version":version}))
    }

    pub fn write(&self, input: &str, expected: Version, bytes: &str) -> Result<Value> {
        let path = self.path(input)?;
        let (parent, name) = split(&path)?;
        let bytes = decode(bytes)?;
        text(&bytes)?;
        let dir = self.folder(parent)?;
        let (prior, current) = read(&dir, name)?;
        text(&prior)?;
        if current != expected {
            return Err(Error::Invalid("conflict"));
        }
        save(&dir, name, &bytes, Some(expected))?;
        Ok(json!({"entry":self.entry(&path)?,"version":version(&info(&dir,name)?)}))
    }

    pub fn upload(&self, folder: &str, name: &str, bytes: &str) -> Result<Value> {
        let folder = self.path(folder)?;
        let path = child(&folder, name)?;
        save(&self.folder(&folder)?, name, &decode(bytes)?, None)?;
        self.entry(&path)
    }
}
