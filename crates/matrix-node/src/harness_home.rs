//! Which home folders a full computer may give its native harnesses
//! (spec 2798 §3.5.2, "Use my home folder").
//!
//! The owner chooses between two: the real home of the account that runs
//! this node, where their existing sign-ins live, and a separate one that
//! Matrix keeps. The choice itself is the gateway's. This module only says
//! whether the machine can offer it, and names the two folders from what
//! the operating system says about this account: never from `HOME`, a
//! flag, or anything sent to the machine.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::paths::NodePaths;

/// The two folders, for the process that starts the gateway. They go to it
/// in its environment and nowhere else: not to the platform, not to logs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HarnessHomes {
    /// The account's own home, as the operating system records it.
    pub native: PathBuf,
    /// The home Matrix keeps for harnesses, inside the node's own state.
    pub managed: PathBuf,
}

/// Why this machine does not offer the choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unsupported {
    /// The node runs as root: there is no personal home to use.
    Root,
    /// The owner has not made this machine a full computer.
    NotAFullComputer,
    /// The operating system names no usable home for this account.
    NoHome,
    /// The home is not a folder this account alone controls.
    HomeNotOwned,
}

/// The folders this machine may offer, or why it offers none. Creates
/// nothing.
pub fn resolve(paths: &NodePaths) -> Result<HarnessHomes, Unsupported> {
    let uid = crate::privilege::current_uid();
    if uid == 0 {
        return Err(Unsupported::Root);
    }
    if crate::host::report(paths).is_none() {
        return Err(Unsupported::NotAFullComputer);
    }
    let native = checked_home(account_home(uid).as_deref(), uid)?;
    Ok(HarnessHomes { native, managed: paths.state_dir.join("harness-home") })
}

pub const NATIVE_HOME_ENV: &str = "MATRIX_NATIVE_HARNESS_HOME";
pub const MANAGED_HOME_ENV: &str = "MATRIX_MANAGED_HARNESS_HOME";

/// The pair of variables for the gateway this node starts, or `None` when
/// the machine does not offer the choice: then neither is set, and the
/// gateway reads that as unsupported. Asked at every start, so a grant
/// that was withdrawn since is no longer honoured. The managed folder is
/// made here, private to this account, before its name is handed over.
pub fn gateway_env(paths: &NodePaths) -> Option<[(&'static str, PathBuf); 2]> {
    let homes = resolve(paths).ok()?;
    if homes.managed.canonicalize().is_ok_and(|managed| managed == homes.native) {
        return None;
    }
    crate::fsutil::ensure_private_dir(&homes.managed).ok()?;
    // Ours, private, and nobody else can swap it or anything above it.
    let uid = crate::privilege::current_uid();
    let private = std::fs::symlink_metadata(&homes.managed).is_ok_and(|meta| {
        use std::os::unix::fs::MetadataExt;
        meta.is_dir() && meta.uid() == uid && meta.mode() & 0o077 == 0
    });
    if !private || !crate::fsutil::dir_is_unreplaceable(&homes.managed, uid) {
        return None;
    }
    // Both as the absolute paths they resolve to, links followed: what the
    // gateway checks is then exactly what it later uses.
    let managed = homes.managed.canonicalize().ok().filter(|path| path.is_absolute())?;
    Some([(NATIVE_HOME_ENV, homes.native), (MANAGED_HOME_ENV, managed)])
}

/// `home` must be an absolute path to a real folder that `uid` owns and
/// that group and others cannot write to. Returned with links resolved.
pub fn checked_home(home: Option<&Path>, uid: u32) -> Result<PathBuf, Unsupported> {
    use std::os::unix::fs::MetadataExt;
    let home = home.filter(|home| home.is_absolute()).ok_or(Unsupported::NoHome)?;
    let real = home.canonicalize().map_err(|_| Unsupported::NoHome)?;
    if real == Path::new("/") {
        return Err(Unsupported::NoHome);
    }
    let meta = std::fs::symlink_metadata(&real).map_err(|_| Unsupported::NoHome)?;
    if meta.is_dir()
        && meta.uid() == uid
        && meta.mode() & 0o022 == 0
        && crate::fsutil::dir_is_unreplaceable(&real, uid)
    {
        Ok(real)
    } else {
        Err(Unsupported::HomeNotOwned)
    }
}

/// The home directory in the account database for `uid`.
pub fn account_home(uid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut buffer = vec![0u8; 16 * 1024];
    let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    // SAFETY: `entry` and `buffer` are writable for the sizes given and
    // outlive the call; `found` is only read after a zero return.
    let rc = unsafe {
        libc::getpwuid_r(uid, entry.as_mut_ptr(), buffer.as_mut_ptr().cast(), buffer.len(), &mut found)
    };
    if rc != 0 || found.is_null() {
        return None;
    }
    // SAFETY: getpwuid_r returned 0 with a non-null result, so `entry` is
    // initialised and `pw_dir`, when not null, is a NUL-terminated string
    // inside `buffer`.
    let dir = unsafe {
        let entry = entry.assume_init();
        if entry.pw_dir.is_null() {
            return None;
        }
        std::ffi::CStr::from_ptr(entry.pw_dir).to_bytes().to_vec()
    };
    (!dir.is_empty()).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&dir)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn me() -> u32 {
        crate::privilege::current_uid()
    }

    #[test]
    fn the_account_database_names_this_accounts_home() {
        let home = account_home(me()).expect("this account has a home");
        assert!(home.is_absolute(), "{}", home.display());
        // An account that does not exist has none.
        assert_eq!(account_home(u32::MAX - 7), None);
    }

    #[test]
    fn a_home_counts_only_if_this_account_alone_controls_it() {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let home = root.path().join("ada");
        std::fs::create_dir(&home).unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o750)).unwrap();
        assert_eq!(checked_home(Some(&home), me()), Ok(home.canonicalize().unwrap()));

        assert_eq!(checked_home(Some(&home), me().wrapping_add(1)), Err(Unsupported::HomeNotOwned));
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o775)).unwrap();
        assert_eq!(checked_home(Some(&home), me()), Err(Unsupported::HomeNotOwned));

        assert_eq!(checked_home(None, me()), Err(Unsupported::NoHome));
        assert_eq!(checked_home(Some(Path::new("relative/home")), me()), Err(Unsupported::NoHome));
        assert_eq!(checked_home(Some(&root.path().join("missing")), me()), Err(Unsupported::NoHome));
        assert_eq!(checked_home(Some(Path::new("/")), 0), Err(Unsupported::NoHome));
        let file = root.path().join("file");
        std::fs::write(&file, b"").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(checked_home(Some(&file), me()), Err(Unsupported::HomeNotOwned));
    }

    #[test]
    fn a_private_home_beneath_a_writable_parent_is_not_eligible() {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let parent = root.path().join("shared");
        let home = parent.join("account");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o777)).unwrap();
        std::fs::set_permissions(&home, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(checked_home(Some(&home), me()), Err(Unsupported::HomeNotOwned));
    }

    #[test]
    fn a_machine_that_is_not_a_full_computer_offers_nothing() {
        let root = tempfile::tempdir().unwrap();
        let paths = NodePaths {
            config_dir: root.path().join("c"),
            state_dir: root.path().join("s"),
            bin_dir: root.path().join("b"),
        };
        let expected = if me() == 0 { Unsupported::Root } else { Unsupported::NotAFullComputer };
        assert_eq!(resolve(&paths), Err(expected));
        // No pair, and no folder made for a machine that may not use one.
        assert_eq!(gateway_env(&paths), None);
        assert!(!paths.state_dir.join("harness-home").exists());
        // HOME in the environment is never consulted: nothing here reads it.
    }
}
