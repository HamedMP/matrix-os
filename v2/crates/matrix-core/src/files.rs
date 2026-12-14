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
