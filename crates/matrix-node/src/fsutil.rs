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
    write_atomic(path, bytes, 0o600)
}

/// Replaces `path` atomically with `bytes` and the given mode.
pub fn write_atomic(path: &Path, bytes: &[u8], mode: u32) -> Result<()> {
    let dir =
        path.parent().ok_or_else(|| Error::local(format!("{} has no parent directory.", path.display())))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| Error::local(format!("{} has no file name.", path.display())))?;
    let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    let result = write_new(&tmp, bytes, mode)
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
    write_new(path, bytes, 0o600)
}

fn write_new(path: &Path, bytes: &[u8], mode: u32) -> Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(path)
        .map_err(|err| Error::io("create", path, err))?;
    file.write_all(bytes).map_err(|err| Error::io("write", path, err))?;
    // The process umask may have narrowed the mode; set it exactly.
    file.set_permissions(fs::Permissions::from_mode(mode)).map_err(|err| Error::io("restrict", path, err))?;
    file.sync_all().map_err(|err| Error::io("flush", path, err))
}

/// Tries once to take an exclusive `flock` on `path` (created `0600` if
/// missing). `None` means another process holds it. The kernel drops the
/// lock when the holder exits or crashes, so a lock is never stale.
pub fn try_flock(path: &Path) -> Result<Option<File>> {
    use std::os::unix::io::AsRawFd;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
        .map_err(|err| Error::io("open", path, err))?;
    // SAFETY: flock only takes the descriptor, which `file` keeps open.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(Some(file));
    }
    let err = std::io::Error::last_os_error();
    if err.kind() == ErrorKind::WouldBlock {
        Ok(None)
    } else {
        Err(Error::io("lock", path, err))
    }
}

/// Takes the lock to own it. A `status` or `health` command probes the same
/// lock for an instant; a few short retries keep such a probe from making
/// an owner believe another one is running.
pub fn flock_to_own(path: &Path) -> Result<Option<File>> {
    for attempt in 0..10 {
        if let Some(file) = try_flock(path)? {
            return Ok(Some(file));
        }
        if attempt < 9 {
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
    }
    Ok(None)
}

/// Waits up to `wait` for the lock on `path`. Used to run the commands that
/// change this machine's setup (pair, install, update, uninstall, ...) one
/// at a time.
pub fn flock_wait(path: &Path, wait: std::time::Duration) -> Result<Option<File>> {
    let deadline = std::time::Instant::now() + wait;
    loop {
        if let Some(file) = try_flock(path)? {
            return Ok(Some(file));
        }
        if std::time::Instant::now() >= deadline {
            return Ok(None);
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Copies `source` to a new file at `dest` (`O_EXCL`, so a planted symlink
/// or leftover is never followed or overwritten) with the given mode.
pub fn copy_exclusive(source: &Path, dest: &Path, mode: u32) -> Result<()> {
    let mut input = File::open(source).map_err(|err| Error::io("open", source, err))?;
    let mut output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(dest)
        .map_err(|err| Error::io("create", dest, err))?;
    let copied = std::io::copy(&mut input, &mut output)
        .and_then(|_| output.set_permissions(fs::Permissions::from_mode(mode)))
        .and_then(|()| output.sync_all());
    if let Err(err) = copied {
        // The partial copy is useless; removing it is best effort.
        let _ = fs::remove_file(dest);
        return Err(Error::io("copy to", dest, err));
    }
    Ok(())
}

/// True when `path` is a real directory (a symlink to one does not count).
pub fn is_real_dir(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

/// Lowercase hex SHA-256 of a regular file, read without following a
/// symlink at `path`.
pub fn sha256_file(path: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|err| Error::io("open", path, err))?;
    if !file.metadata().map_err(|err| Error::io("inspect", path, err))?.is_file() {
        return Err(Error::local(format!("{} is not a regular file.", path.display())));
    }
    let mut hasher = Sha256::new();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        match file.read(&mut chunk).map_err(|err| Error::io("read", path, err))? {
            0 => break,
            read => hasher.update(&chunk[..read]),
        }
    }
    Ok(hasher.finalize().iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Refuses a directory that someone else could swap files in: it must be a
/// real directory owned by this user and writable by nobody else. Group
/// write is refused outright: whether a group is private to one user
/// cannot be told from the directory, and on machines where users share a
/// group it would let another user swap a verified program.
pub fn check_trusted_dir(dir: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(dir).map_err(|err| Error::io("inspect", dir, err))?;
    let trusted = meta.is_dir() && meta.uid() == crate::privilege::current_uid() && meta.mode() & 0o022 == 0;
    if trusted {
        Ok(())
    } else {
        Err(Error::local(format!(
            "{} must be your own directory and not writable by other users before matrix-node installs or \
             updates a program there. Fix it with: chmod go-w {}",
            dir.display(),
            dir.display()
        )))
    }
}

/// True when no other ordinary user can replace `dir` or anything on the
/// way to it: `dir` is a directory of user `uid` that nobody else can
/// write to; every directory above it belongs to root or to `uid` and is
/// either closed to others or sticky (like `/tmp`, where only the owner of
/// an entry can rename it); and any symlink on the way was put there by
/// root (`/tmp` on macOS). Whoever passes a path through this may open it
/// twice and get the same thing.
pub fn dir_is_unreplaceable(dir: &Path, uid: u32) -> bool {
    let Some(real) = resolve_through_closed_dirs(dir, uid) else {
        return false;
    };
    fs::symlink_metadata(&real)
        .is_ok_and(|meta| meta.is_dir() && meta.uid() == uid && meta.mode() & 0o022 == 0)
}

/// Follows `path` one name at a time, the way the kernel will, and
/// returns where it ends. `None` unless every directory passed through,
/// on either side of every link, belongs to root or `uid` and is closed
/// to other writers (or sticky), and every link was made by root. So
/// nobody else can change what any name on the way refers to.
fn resolve_through_closed_dirs(path: &Path, uid: u32) -> Option<std::path::PathBuf> {
    use std::collections::VecDeque;
    use std::ffi::OsString;
    use std::path::Component;
    const MAX_LINKS: usize = 40;
    if !path.is_absolute() {
        return None;
    }
    let closed = |dir: &Path| {
        fs::symlink_metadata(dir).is_ok_and(|meta| {
            meta.is_dir()
                && (meta.uid() == 0 || meta.uid() == uid)
                && (meta.mode() & 0o022 == 0 || meta.mode() & 0o1000 != 0)
        })
    };
    let names = |path: &Path| -> VecDeque<OsString> {
        path.components().map(|part| part.as_os_str().to_os_string()).collect()
    };
    let mut pending = names(path);
    let mut current = std::path::PathBuf::from("/");
    let mut links = 0;
    if !closed(&current) {
        return None;
    }
    // Every directory passed, the ones a link or `..` leaves behind too:
    // on macOS each is also asked for access rules at the end.
    let mut passed = vec![current.clone()];
    while let Some(name) = pending.pop_front() {
        match Path::new(&name).components().next() {
            Some(Component::RootDir) => current = std::path::PathBuf::from("/"),
            Some(Component::CurDir) | None => {}
            Some(Component::ParentDir) => {
                current.pop();
            }
            Some(_) => {
                let next = current.join(&name);
                let meta = fs::symlink_metadata(&next).ok()?;
                if meta.file_type().is_symlink() {
                    links += 1;
                    if meta.uid() != 0 || links > MAX_LINKS {
                        return None;
                    }
                    // What the link says comes next, before the rest.
                    let mut target = names(&fs::read_link(&next).ok()?);
                    target.append(&mut pending);
                    pending = target;
                } else if closed(&next) {
                    passed.push(next.clone());
                    current = next;
                } else {
                    return None;
                }
            }
        }
    }
    let passed: Vec<&Path> = passed.iter().map(std::path::PathBuf::as_path).collect();
    (!crate::acl::grants_access(&passed)).then_some(current)
}

/// True when another process holds the lock on `path`. Never creates it.
pub fn is_flocked(path: &Path) -> Result<bool> {
    if !regular_file_exists(path)? {
        return Ok(false);
    }
    Ok(try_flock(path)?.is_none())
}

fn sync_dir(dir: &Path) -> Result<()> {
    File::open(dir).and_then(|handle| handle.sync_all()).map_err(|err| Error::io("flush", dir, err))
}

#[cfg(test)]
mod replace_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn chmod(path: &Path, mode: u32) {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn a_directory_is_unreplaceable_only_if_nobody_else_can_write_on_the_way_to_it() {
        let me = crate::privilege::current_uid();
        let root = tempfile::tempdir().unwrap();
        // Whatever the umask of the test run made it.
        chmod(root.path(), 0o700);
        let dir = root.path().join("a/b");
        fs::create_dir_all(&dir).unwrap();
        chmod(&root.path().join("a"), 0o755);
        chmod(&dir, 0o700);
        assert!(dir_is_unreplaceable(&dir, me));
        // Somebody else's, as far as the caller is concerned.
        assert!(!dir_is_unreplaceable(&dir, me.wrapping_add(1)));
        // Writable by others, itself or one level up.
        chmod(&dir, 0o777);
        assert!(!dir_is_unreplaceable(&dir, me));
        chmod(&dir, 0o700);
        chmod(&root.path().join("a"), 0o777);
        assert!(!dir_is_unreplaceable(&dir, me), "a parent others can write lets them swap the child");
        // The same parent with the sticky bit: only owners can rename entries.
        chmod(&root.path().join("a"), 0o1777);
        assert!(dir_is_unreplaceable(&dir, me));
        chmod(&root.path().join("a"), 0o755);
        // Reached through this user's own symlink: not accepted.
        let link = root.path().join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        assert!(!dir_is_unreplaceable(&link, me));
        assert!(!dir_is_unreplaceable(Path::new("relative"), me));
        assert!(!dir_is_unreplaceable(&root.path().join("missing"), me));
    }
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
    fn exclusive_copy_never_follows_a_planted_symlink() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("bin");
        fs::write(&source, b"program").unwrap();
        let victim = root.path().join("victim");
        fs::write(&victim, b"precious").unwrap();
        let planted = root.path().join(".prev.tmp");
        std::os::unix::fs::symlink(&victim, &planted).unwrap();
        assert!(copy_exclusive(&source, &planted, 0o755).is_err());
        assert_eq!(fs::read(&victim).unwrap(), b"precious");
        let fresh = root.path().join("copy");
        copy_exclusive(&source, &fresh, 0o755).unwrap();
        assert_eq!(fs::read(&fresh).unwrap(), b"program");
        assert_eq!(mode(&fresh), 0o755);
    }

    #[test]
    fn a_directory_others_can_write_to_is_not_trusted() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("bin");
        fs::create_dir(&dir).unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        check_trusted_dir(&dir).unwrap();
        for open_mode in [0o775, 0o757, 0o777] {
            fs::set_permissions(&dir, fs::Permissions::from_mode(open_mode)).unwrap();
            assert!(check_trusted_dir(&dir).unwrap_err().to_string().contains("chmod go-w"), "{open_mode:o}");
        }
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        let link = root.path().join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        assert!(check_trusted_dir(&link).is_err());
    }

    #[test]
    fn waiting_for_a_lock_gives_up_at_the_deadline_and_succeeds_once_free() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("lock");
        let held = flock_wait(&path, std::time::Duration::from_millis(10)).unwrap().unwrap();
        assert!(flock_wait(&path, std::time::Duration::from_millis(150)).unwrap().is_none());
        drop(held);
        assert!(flock_wait(&path, std::time::Duration::from_millis(150)).unwrap().is_some());
    }

    #[test]
    fn sha256_of_a_file_matches_a_known_value_and_refuses_symlinks() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("f");
        fs::write(&file, b"abc").unwrap();
        assert_eq!(
            sha256_file(&file).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let link = root.path().join("l");
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert!(sha256_file(&link).is_err());
        assert!(sha256_file(root.path()).is_err());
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
