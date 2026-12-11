//! File helpers that keep node files private to the invoking user and never
//! follow a symlink someone else could have planted.

use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

use crate::error::{Error, Result};

/// Creates `path` (and missing parents) as `0700`, or tightens an existing
/// directory we own. Refuses a symlink or a directory owned by someone else.
pub fn ensure_private_dir(path: &Path) -> Result<()> {
    match DirBuilder::new().recursive(true).mode(0o700).create(path) {
        Ok(()) => {}
        Err(err) => return Err(Error::io("create", path, err)),
    }
    let meta = fs::symlink_metadata(path).map_err(|err| Error::io("inspect", path, err))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(Error::local(format!(
            "{} must be a real directory, not a symlink or file.",
            path.display()
        )));
    }
    if meta.uid() != crate::privilege::current_uid() {
        return Err(Error::local(format!("{} is owned by another user.", path.display())));
    }
    if meta.mode() & 0o077 != 0 {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|err| Error::io("restrict", path, err))?;
    }
    Ok(())
}

/// Reads a small regular file without following a symlink at `path`.
/// Returns `None` when the file does not exist.
pub fn read_private_file(path: &Path, max_bytes: u64) -> Result<Option<Vec<u8>>> {
    let file =
        match OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path) {
            Ok(file) => file,
            Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
            // O_NOFOLLOW reports a symlink as ELOOP (EMLINK on some BSDs).
            Err(err) if matches!(err.raw_os_error(), Some(libc::ELOOP) | Some(libc::EMLINK)) => {
                return Err(Error::local(format!(
                    "{} is a symlink. matrix-node only reads its own regular files.",
                    path.display()
                )));
            }
            Err(err) => return Err(Error::io("open", path, err)),
        };
    let meta = file.metadata().map_err(|err| Error::io("inspect", path, err))?;
    if !meta.is_file() {
        return Err(Error::local(format!("{} is not a regular file.", path.display())));
    }
    if meta.len() > max_bytes {
        return Err(Error::local(format!(
            "{} is larger than the {max_bytes} bytes matrix-node accepts.",
            path.display()
        )));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    // Bound the read as well: the file can grow after the size check.
    file.take(max_bytes + 1).read_to_end(&mut bytes).map_err(|err| Error::io("read", path, err))?;
    if bytes.len() as u64 > max_bytes {
        return Err(Error::local(format!(
            "{} is larger than the {max_bytes} bytes matrix-node accepts.",
            path.display()
        )));
    }
    Ok(Some(bytes))
}

/// Removes `path` itself (never what a symlink points at). Missing is fine.
pub fn remove_file_if_exists(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(Error::io("remove", path, err)),
    }
}

/// True when `path` exists as a regular file (a symlink does not count).
pub fn regular_file_exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(meta.is_file()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(err) => Err(Error::io("inspect", path, err)),
    }
}

/// Replaces `path` atomically with `bytes`, mode `0600`. A crash leaves
/// either the old file or the new one, never a partial write.
pub fn write_private_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir =
        path.parent().ok_or_else(|| Error::local(format!("{} has no parent directory.", path.display())))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| Error::local(format!("{} has no file name.", path.display())))?;
    let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    let result = write_new_private(&tmp, bytes)
        .and_then(|()| fs::rename(&tmp, path).map_err(|err| Error::io("replace", path, err)));
    if result.is_err() {
        // Best effort: the temp file is ours and private; a leftover is harmless.
        if let Err(err) = fs::remove_file(&tmp) {
            if err.kind() != ErrorKind::NotFound {
                return result.map_err(|first| {
                    Error::local(format!(
                        "{first} (and the temporary file {} could not be removed: {err})",
                        tmp.display()
                    ))
                });
            }
        }
        return result;
    }
    sync_dir(dir)
}

/// Creates `path` with `bytes`, mode `0600`, failing if anything is already
/// there (`O_EXCL`), so an existing key or a planted symlink is never reused.
pub fn write_new_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|err| Error::io("create", path, err))?;
    file.write_all(bytes).map_err(|err| Error::io("write", path, err))?;
    file.sync_all().map_err(|err| Error::io("flush", path, err))
}

fn sync_dir(dir: &Path) -> Result<()> {
    File::open(dir).and_then(|handle| handle.sync_all()).map_err(|err| Error::io("flush", dir, err))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().mode() & 0o777
    }

    #[test]
    fn private_dir_is_created_0700_and_loose_ones_are_tightened() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("a/b");
        ensure_private_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
    }

    #[test]
    fn private_dir_refuses_a_symlink() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        fs::create_dir(&real).unwrap();
        let link = root.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(ensure_private_dir(&link).unwrap_err().to_string().contains("symlink"));
    }

    #[test]
    fn atomic_write_is_0600_replaces_and_leaves_no_temp_file() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("config.json");
        write_private_atomic(&file, b"one").unwrap();
        write_private_atomic(&file, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        assert_eq!(mode(&file), 0o600);
        let names: Vec<_> = fs::read_dir(root.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("config.json")]);
    }

    #[test]
    fn exclusive_create_never_overwrites() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("identity.key");
        write_new_private(&file, b"first").unwrap();
        assert!(write_new_private(&file, b"second").is_err());
        assert_eq!(fs::read(&file).unwrap(), b"first");
        assert_eq!(mode(&file), 0o600);
    }

    #[test]
    fn exclusive_create_refuses_a_dangling_symlink() {
        let root = tempfile::tempdir().unwrap();
        let link = root.path().join("identity.key");
        std::os::unix::fs::symlink(root.path().join("target"), &link).unwrap();
        assert!(write_new_private(&link, b"secret").is_err());
        assert!(!root.path().join("target").exists());
    }

    #[test]
    fn read_handles_missing_oversized_symlinked_and_non_regular_files() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(read_private_file(&root.path().join("none"), 10).unwrap(), None);
        let file = root.path().join("f");
        fs::write(&file, b"12345").unwrap();
        assert_eq!(read_private_file(&file, 5).unwrap().unwrap(), b"12345");
        assert!(read_private_file(&file, 4).unwrap_err().to_string().contains("larger"));
        let link = root.path().join("l");
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert!(read_private_file(&link, 10).unwrap_err().to_string().contains("symlink"));
        assert!(read_private_file(root.path(), 10).unwrap_err().to_string().contains("regular"));
        assert!(regular_file_exists(&file).unwrap());
        assert!(!regular_file_exists(&link).unwrap());
        assert!(!regular_file_exists(&root.path().join("none")).unwrap());
    }
}
