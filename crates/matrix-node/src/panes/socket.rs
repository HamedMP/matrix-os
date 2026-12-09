//! Is this socket ours to talk to? (spec 2798 §6.5)
//!
//! Before matrix-node says one word to somebody's tmux, zellij or herdr, it
//! proves the session belongs to the user it runs as:
//!
//! 1. Without following any link, the path is a socket that this user owns
//!    and that no other user can reach.
//! 2. The process on the other end runs as this user (peer credentials).
//!
//! Either check failing means the session is skipped. Nothing is ever sent
//! to it.

use std::os::unix::fs::{FileTypeExt, MetadataExt};
use std::os::unix::net::UnixStream;
use std::path::Path;

use serde::Serialize;

/// Why a socket was left alone. The names are the wire codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    /// The path is a symbolic link.
    Symlink,
    /// The path is not a Unix socket.
    NotASocket,
    /// The socket, or the server behind it, belongs to another user.
    UidMismatch,
    /// Other users can reach the socket.
    OpenToOthers,
    /// Another user could swap it for a socket of theirs.
    Replaceable,
    /// Nothing is listening behind it any more.
    NotListening,
    /// It could not be inspected.
    Unreadable,
}

impl Refusal {
    pub fn describe(self) -> &'static str {
        match self {
            Refusal::Symlink => "it is a symlink",
            Refusal::NotASocket => "it is not a socket",
            Refusal::UidMismatch => {
                "it belongs to another user; Matrix only attaches sessions owned by your account"
            }
            Refusal::OpenToOthers => "other users can reach it",
            Refusal::Replaceable => "it is in a directory other users can write to, so it could be swapped",
            Refusal::NotListening => "nothing is listening behind it",
            Refusal::Unreadable => "it could not be inspected",
        }
    }
}

/// Checks the path only, without connecting: a real socket of this user
/// that other users cannot connect to. The socket gives group and others
/// nothing, or its directory does (tmux makes its socket `0660` inside a
/// `0700` directory).
pub fn check_path(socket: &Path, uid: u32) -> Result<(), Refusal> {
    let meta = match std::fs::symlink_metadata(socket) {
        Ok(meta) => meta,
        Err(_) => return Err(Refusal::Unreadable),
    };
    if meta.file_type().is_symlink() {
        return Err(Refusal::Symlink);
    }
    if !meta.file_type().is_socket() {
        return Err(Refusal::NotASocket);
    }
    if meta.uid() != uid {
        return Err(Refusal::UidMismatch);
    }
    if meta.mode() & 0o077 == 0 {
        return Ok(());
    }
    let dir_private = socket
        .parent()
        .and_then(|dir| std::fs::symlink_metadata(dir).ok())
        .is_some_and(|dir| dir.is_dir() && dir.uid() == uid && dir.mode() & 0o077 == 0);
    if dir_private {
        Ok(())
    } else {
        Err(Refusal::OpenToOthers)
    }
}

/// The check for a socket that will be connected to again by path, as the
/// multiplexer's own client does: besides [`verify`], no other user may be
/// able to swap the socket for one of theirs in between. Its directory
/// must be this user's and closed to writers, and so must the way to it
/// ([`crate::fsutil::dir_is_unreplaceable`]).
pub fn verify_for_reuse(socket: &Path, uid: u32) -> Result<(), Refusal> {
    verify(socket, uid).map(drop)?;
    if socket.parent().is_some_and(|dir| crate::fsutil::dir_is_unreplaceable(dir, uid)) {
        Ok(())
    } else {
        Err(Refusal::Replaceable)
    }
}

/// The full check: the path, then the user the listening process runs as.
/// Returns the open connection, which the caller may use or just drop.
pub fn verify(socket: &Path, uid: u32) -> Result<UnixStream, Refusal> {
    check_path(socket, uid)?;
    let stream = match UnixStream::connect(socket) {
        Ok(stream) => stream,
        Err(err)
            if matches!(err.kind(), std::io::ErrorKind::ConnectionRefused | std::io::ErrorKind::NotFound) =>
        {
            return Err(Refusal::NotListening)
        }
        Err(_) => return Err(Refusal::Unreadable),
    };
    match peer_uid(&stream) {
        Some(peer) if peer == uid => Ok(stream),
        Some(_) => Err(Refusal::UidMismatch),
        None => Err(Refusal::Unreadable),
    }
}

/// The user the process on the other end of `stream` runs as.
#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn peer_uid(stream: &UnixStream) -> Option<u32> {
    use std::os::unix::io::AsRawFd;
    let mut cred = libc::ucred { pid: 0, uid: 0, gid: 0 };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: `cred` and `len` are valid for the call and sized as
    // SO_PEERCRED expects; the descriptor is open for its duration.
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            std::ptr::addr_of_mut!(cred).cast(),
            &mut len,
        )
    };
    (rc == 0 && len as usize == std::mem::size_of::<libc::ucred>()).then_some(cred.uid)
}

/// The user the process on the other end of `stream` runs as.
#[cfg(not(any(target_os = "linux", target_os = "android")))]
pub fn peer_uid(stream: &UnixStream) -> Option<u32> {
    use std::os::unix::io::AsRawFd;
    let (mut uid, mut gid): (libc::uid_t, libc::gid_t) = (0, 0);
    // SAFETY: both out-pointers are valid for the call; the descriptor is
    // open for its duration. This is LOCAL_PEERCRED on macOS and the BSDs.
    let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
    (rc == 0).then_some(uid)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;

    fn me() -> u32 {
        crate::privilege::current_uid()
    }

    fn chmod(path: &Path, mode: u32) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }

    /// A private directory with a listening socket in it.
    fn listening(mode: u32) -> (tempfile::TempDir, std::path::PathBuf, UnixListener) {
        let dir = tempfile::tempdir().unwrap();
        chmod(dir.path(), 0o700);
        let socket = dir.path().join("default");
        let listener = UnixListener::bind(&socket).unwrap();
        chmod(&socket, mode);
        (dir, socket, listener)
    }

    #[test]
    fn a_socket_of_this_user_with_this_user_behind_it_is_accepted() {
        let (_dir, socket, _listener) = listening(0o600);
        assert_eq!(check_path(&socket, me()), Ok(()));
        let stream = verify(&socket, me()).unwrap();
        assert_eq!(peer_uid(&stream), Some(me()));
    }

    #[test]
    fn tmux_style_group_bits_are_fine_inside_a_private_directory_only() {
        let (dir, socket, _listener) = listening(0o660);
        assert_eq!(check_path(&socket, me()), Ok(()));
        // The same socket where others can get to it.
        chmod(dir.path(), 0o755);
        assert_eq!(check_path(&socket, me()), Err(Refusal::OpenToOthers));
        assert_eq!(verify(&socket, me()).unwrap_err(), Refusal::OpenToOthers);
        // Closed on the socket itself: nobody else can connect.
        chmod(&socket, 0o600);
        assert_eq!(check_path(&socket, me()), Ok(()));
    }

    #[test]
    fn a_socket_that_is_connected_to_again_must_not_be_swappable() {
        let (dir, socket, _listener) = listening(0o600);
        assert_eq!(verify_for_reuse(&socket, me()), Ok(()));
        // Nobody else can connect to it, but in a directory others can
        // write to they could put their own socket in its place.
        chmod(dir.path(), 0o777);
        assert_eq!(verify(&socket, me()).map(drop), Ok(()));
        assert_eq!(verify_for_reuse(&socket, me()), Err(Refusal::Replaceable));
        assert_eq!(serde_json::to_string(&Refusal::Replaceable).unwrap(), "\"replaceable\"");
    }

    #[test]
    fn a_socket_owned_by_someone_else_is_a_uid_mismatch() {
        let (_dir, socket, _listener) = listening(0o600);
        let somebody_else = me().wrapping_add(1);
        assert_eq!(check_path(&socket, somebody_else), Err(Refusal::UidMismatch));
        assert_eq!(verify(&socket, somebody_else).unwrap_err(), Refusal::UidMismatch);
        assert_eq!(serde_json::to_string(&Refusal::UidMismatch).unwrap(), "\"uid_mismatch\"");
    }

    #[test]
    fn a_link_is_never_followed_to_a_socket() {
        let (dir, socket, _listener) = listening(0o600);
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&socket, &link).unwrap();
        assert_eq!(check_path(&link, me()), Err(Refusal::Symlink));
        assert_eq!(verify(&link, me()).unwrap_err(), Refusal::Symlink);
    }

    #[test]
    fn files_directories_and_missing_paths_are_not_sockets() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("file");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(check_path(&file, me()), Err(Refusal::NotASocket));
        assert_eq!(check_path(dir.path(), me()), Err(Refusal::NotASocket));
        assert_eq!(check_path(&dir.path().join("gone"), me()), Err(Refusal::Unreadable));
    }

    #[test]
    fn a_socket_nobody_listens_on_is_reported_as_such() {
        let (_dir, socket, listener) = listening(0o600);
        drop(listener);
        assert_eq!(verify(&socket, me()).unwrap_err(), Refusal::NotListening);
    }
}
