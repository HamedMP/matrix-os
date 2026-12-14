use super::contracts;
use crate::{Error, Paths, Result, files};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const HISTORY: usize = 32 * 1024 * 1024;
const MAX: usize = 8 * 1024 * 1024;
const CHUNK: usize = 256 * 1024;
const TTL: Duration = Duration::from_secs(24 * 3600);

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Part {
    session_id: String,
    transfer: String,
    offset: usize,
    data: String,
    done: bool,
}

#[derive(Default)]
pub struct Upload {
    active: Option<(String, String, Vec<u8>)>,
}

impl Upload {
    fn append(&mut self, part: Part) -> Result<Option<(String, Vec<u8>)>> {
        let text = contracts::id(&part.transfer, "txt_");
        let limit = if text { HISTORY } else { MAX };
        if !contracts::id(&part.session_id, "ses_")
            || !(text || contracts::id(&part.transfer, "img_"))
            || part.data.is_empty()
            || part.data.len() > 2 * CHUNK
            || !part.data.len().is_multiple_of(2)
            || !part.data.is_ascii()
            || part.offset > limit - part.data.len() / 2
        {
            return Err(Error::Params);
        }
        let (session, transfer, mut bytes) = if part.offset == 0 {
            (part.session_id.clone(), part.transfer.clone(), Vec::new())
        } else {
            self.active.take().ok_or(Error::Params)?
        };
        if session != part.session_id || transfer != part.transfer || bytes.len() != part.offset {
            return Err(Error::Params);
        }
        for i in (0..part.data.len()).step_by(2) {
            bytes.push(u8::from_str_radix(&part.data[i..i + 2], 16).map_err(|_| Error::Params)?);
        }
        if part.done {
            self.active = None;
            Ok(Some((session, bytes)))
        } else {
            self.active = Some((session, transfer, bytes));
            Ok(None)
        }
    }

    pub async fn receive(&mut self, paths: &Paths, params: Value, text: bool) -> Result<Value> {
        let part: Part = serde_json::from_value(params).map_err(|_| Error::Params)?;
        if text != part.transfer.starts_with("txt_") {
            return Err(Error::Params);
        }
        let Some((id, bytes)) = self.append(part)? else {
            return Ok(json!({"path":null}));
        };
        let root = paths.state.join("files");
        let path = tokio::task::spawn_blocking(move || {
            if text {
                save_text(&root, &id, &bytes)
            } else {
                save(&root, &id, &bytes)
            }
        })
        .await??;
        Ok(json!({"path":path}))
    }
}

fn extension(bytes: &[u8]) -> Result<&'static str> {
    match bytes {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => Ok("png"),
        [255, 216, 255, ..] => Ok("jpg"),
        [71, 73, 70, 56, 55 | 57, 97, ..] => Ok("gif"),
        [82, 73, 70, 70, _, _, _, _, 87, 69, 66, 80, ..] => Ok("webp"),
        _ => Err(Error::Params),
    }
}

fn sweep(root: &Path, now: SystemTime) -> Result<()> {
    for entry in fs::read_dir(root)? {
        let dir = entry?;
        if !dir.file_type()?.is_dir() || !contracts::id(&dir.file_name().to_string_lossy(), "ses_")
        {
            continue;
        }
        for item in fs::read_dir(dir.path())? {
            let item = item?;
            if !item.file_type()?.is_file()
                || !item.file_name().to_string_lossy().starts_with("paste-")
            {
                continue;
            }
            if now
                .duration_since(item.metadata()?.modified()?)
                .is_ok_and(|age| age >= TTL)
            {
                fs::remove_file(item.path())?;
            }
        }
        if fs::read_dir(dir.path())?.next().is_none() {
            fs::remove_dir(dir.path())?;
        }
    }
    Ok(())
}

fn save(root: &Path, id: &str, bytes: &[u8]) -> Result<String> {
    store(root, id, bytes, extension(bytes)?)
}

fn save_text(root: &Path, id: &str, bytes: &[u8]) -> Result<String> {
    if bytes.contains(&0) || std::str::from_utf8(bytes).is_err() {
        return Err(Error::Params);
    }
    store(root, id, bytes, "txt")
}

fn store(root: &Path, id: &str, bytes: &[u8], ext: &str) -> Result<String> {
    files::private_dir(root)?;
    let _guard = files::try_lock(&root.join(".lock"))?.ok_or(Error::Conflict)?;
    let now = SystemTime::now();
    sweep(root, now)?;
    let dir = root.join(id);
    files::private_dir(&dir)?;
    let mut random = [0; 8];
    getrandom::fill(&mut random)?;
    let stamp = now
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let dest = dir.join(format!("paste-{stamp}-{}.{ext}", files::hex(&random)));
    let path = dest
        .to_str()
        .filter(|s| !s.chars().any(char::is_control))
        .ok_or(Error::Params)?;
    files::atomic(&dest, bytes, 0o600, true)?;
    Ok(path.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};
    fn part(offset: usize, data: &str, done: bool) -> Part {
        Part {
            session_id: "ses_demo".into(),
            transfer: "img_demo".into(),
            offset,
            data: data.into(),
            done,
        }
    }
    #[test]
    fn rejects_invalid_and_interleaved_transfers() {
        let mut upload = Upload::default();
        for bad in [
            part(1, "00", true),
            part(0, "xx", true),
            part(MAX, "00", true),
            part(0, "1", false),
            Part {
                session_id: "ses_../escape".into(),
                ..part(0, "00", true)
            },
        ] {
            assert!(upload.append(bad).is_err());
        }
        upload.append(part(0, "8950", false)).unwrap();
        assert!(
            upload
                .append(Part {
                    transfer: "img_other".into(),
                    ..part(2, "4e47", true)
                })
                .is_err()
        );
    }
    #[test]
    fn private_atomic_image_and_expiry_do_not_follow_links() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("files");
        let mut upload = Upload::default();
        assert!(upload.append(part(0, "89504e47", false)).unwrap().is_none());
        let (id, bytes) = upload.append(part(4, "0d0a1a0a", true)).unwrap().unwrap();
        assert!(save(&root, &id, b"text").is_err());
        let path = save(&root, &id, &bytes).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let other = temp.path().join("other");
        fs::write(&other, "keep").unwrap();
        symlink(&other, root.join(&id).join("paste-link")).unwrap();
        sweep(&root, SystemTime::now() + TTL).unwrap();
        assert!(!Path::new(&path).exists());
        assert_eq!(fs::read_to_string(other).unwrap(), "keep");
    }
}
