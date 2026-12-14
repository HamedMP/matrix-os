//! The local socket the running node answers binding requests on.
//!
//! Only this user's own processes are answered: the socket is `0600` in
//! the node's private directory, and every accepted connection is checked
//! against the kernel's record of who is on the other end.

use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::{answer, Binding, MAX_REQUEST_BYTES};
use crate::error::{Error, Result};
use crate::fsutil;
use crate::paths::NodePaths;

/// Connections answered at the same time. One more is closed unanswered.
pub const MAX_CONNECTIONS: usize = 8;
/// Requests one connection may carry.
pub const MAX_REQUESTS: usize = 16;
/// A request must arrive whole within this long of the connection opening
/// or of the answer before it.
const REQUEST_WAIT: Duration = Duration::from_secs(30);
const WRITE_WAIT: Duration = Duration::from_secs(5);
const ACCEPT_PAUSE: Duration = Duration::from_millis(50);

const SOCKET_NAME: &str = "computer.sock";

fn socket_dir(paths: &NodePaths) -> PathBuf {
    // sun_path has room for 104 bytes on Darwin or 108 on Linux, including NUL.
    let capacity = if cfg!(target_os = "macos") { 104 } else { 108 };
    if paths.config_dir.as_os_str().len() + 1 + SOCKET_NAME.len() < capacity {
        return paths.config_dir.clone();
    }

    // Desktop profiles can live deep under Application Support. Hash the
    // config path so each profile keeps a distinct socket, even for one UID.
    let digest: String = Sha256::digest(paths.config_dir.as_os_str().as_encoded_bytes())
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    PathBuf::from(format!("/tmp/matrix-node-{}-{digest}", crate::privilege::current_uid()))
}

pub fn socket_path(paths: &NodePaths) -> PathBuf {
    socket_dir(paths).join(SOCKET_NAME)
}

/// The listening socket. Dropping it stops answering and removes the socket.
pub struct Server {
    path: PathBuf,
    short_dir: Option<PathBuf>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // The loop waits in `accept`; one connection of our own wakes it.
        // If that fails the thread is left to end with the process.
        let woken = connect_once(&self.path).is_ok();
        if let Some(thread) = self.thread.take().filter(|_| woken) {
            // A panicked accept loop has nothing left to clean up.
            let _ = thread.join();
        }
        // Best effort: a socket left behind is refused and replaced at the next start.
        let _ = fsutil::remove_file_if_exists(&self.path);
        if let Some(dir) = &self.short_dir {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

/// Starts answering on the node's socket. `live` reads the binding for
/// each request, so an answer is never older than the request.
pub fn start(paths: &NodePaths, live: impl Fn() -> Binding + Send + Sync + 'static) -> Result<Server> {
    fsutil::ensure_private_dir(&paths.config_dir)?;
    let dir = socket_dir(paths);
    let path = dir.join(SOCKET_NAME);
    let short_dir = (dir != paths.config_dir).then_some(dir);
    if let Some(dir) = &short_dir {
        fsutil::ensure_private_dir(dir)?;
    }
    clear_stale(&path)?;
    let listener = UnixListener::bind(&path).map_err(|err| Error::io("listen on", &path, err))?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
        .map_err(|err| Error::io("restrict", &path, err))?;

    let stop = Arc::new(AtomicBool::new(false));
    let stopping = Arc::clone(&stop);
    let uid = crate::privilege::current_uid();
    let live: Arc<dyn Fn() -> Binding + Send + Sync> = Arc::new(live);
    let thread = std::thread::Builder::new()
        .name("computer-socket".into())
        .spawn(move || accept_loop(&listener, &stopping, uid, &live))
        .map_err(|err| Error::local(format!("Could not start the computer socket thread: {err}")))?;
    Ok(Server { path, short_dir, stop, thread: Some(thread) })
}

pub(crate) fn start_for_node(paths: &NodePaths, live: super::profile::Live) -> Result<Server> {
    let owned = paths.clone();
    start(paths, move || live.status(&owned, &crate::env::process_env))
}

/// Reads the local node's current status without starting a supervisor.
pub(super) fn read_status(paths: &NodePaths) -> Option<Binding> {
    let mut stream = connect_once(&socket_path(paths)).ok()?;
    if crate::panes::socket::peer_uid(&stream) != Some(crate::privilege::current_uid()) {
        return None;
    }
    let wait = Duration::from_secs(1);
    stream.set_read_timeout(Some(wait)).ok()?;
    stream.set_write_timeout(Some(wait)).ok()?;
    stream.write_all(b"{\"v\":1,\"op\":\"status\"}\n").ok()?;
    let mut line = Vec::new();
    BufReader::new(stream.take(MAX_REQUEST_BYTES as u64)).read_until(b'\n', &mut line).ok()?;
    serde_json::from_slice(&line).ok()
}

/// Removes a socket nobody answers on. Anything else in the way is left alone.
pub(super) fn clear_stale(path: &Path) -> Result<()> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(Error::io("inspect", path, err)),
    };
    if !meta.file_type().is_socket() {
        return Err(Error::local(format!(
            "{} is in the way and is not a socket, so matrix-node left it alone.",
            path.display()
        )));
    }
    match connect_once(path) {
        Ok(_) => Err(Error::local(format!("Another process already answers on {}.", path.display()))),
        Err(err) if err.kind() == ErrorKind::ConnectionRefused => fsutil::remove_file_if_exists(path),
        Err(err) => Err(Error::io("probe", path, err)),
    }
}

/// A full Unix accept queue must fail promptly instead of blocking shutdown.
#[cfg(target_os = "linux")]
pub(super) fn connect_once(path: &Path) -> std::io::Result<UnixStream> {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;

    let bytes = path.as_os_str().as_bytes();
    // SAFETY: sockaddr_un is a plain C struct whose empty form is all zeroes.
    let mut addr: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    if bytes.is_empty() || bytes.len() >= addr.sun_path.len() || bytes.contains(&0) {
        return Err(std::io::Error::new(ErrorKind::InvalidInput, "Invalid Unix socket path"));
    }
    addr.sun_family = libc::AF_UNIX as libc::sa_family_t;
    for (out, byte) in addr.sun_path.iter_mut().zip(bytes) {
        *out = *byte as libc::c_char;
    }
    // SAFETY: socket returns an owned descriptor on success.
    let fd = unsafe {
        libc::socket(libc::AF_UNIX, libc::SOCK_STREAM | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC, 0)
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: fd was created above and has no other owner.
    let fd = unsafe { OwnedFd::from_raw_fd(fd) };
    let size = std::mem::size_of_val(&addr) as libc::socklen_t;
    // SAFETY: addr is initialized and valid for size bytes for the duration of connect.
    if unsafe { libc::connect(fd.as_raw_fd(), std::ptr::addr_of!(addr).cast(), size) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let stream = UnixStream::from(fd);
    stream.set_nonblocking(false)?;
    Ok(stream)
}

#[cfg(not(target_os = "linux"))]
pub(super) fn connect_once(path: &Path) -> std::io::Result<UnixStream> {
    UnixStream::connect(path)
}

/// Counts one connection for as long as it is being served.
struct Slot(Arc<AtomicUsize>);

impl Slot {
    fn take(active: &Arc<AtomicUsize>) -> Option<Slot> {
        active
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
                (count < MAX_CONNECTIONS).then_some(count + 1)
            })
            .ok()
            .map(|_| Slot(Arc::clone(active)))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn accept_loop(
    listener: &UnixListener,
    stop: &AtomicBool,
    uid: u32,
    live: &Arc<dyn Fn() -> Binding + Send + Sync>,
) {
    let active = Arc::new(AtomicUsize::new(0));
    loop {
        // Waits here, asleep, until someone connects.
        let accepted = listener.accept();
        if stop.load(Ordering::SeqCst) {
            return;
        }
        let stream = match accepted {
            Ok((stream, _)) => stream,
            Err(_) => {
                // A failure that a pause may clear (out of descriptors).
                std::thread::sleep(ACCEPT_PAUSE);
                continue;
            }
        };
        // Over the cap, the connection is closed unanswered.
        let Some(slot) = Slot::take(&active) else { continue };
        let live = Arc::clone(live);
        // If no thread can be started the connection closes unanswered
        // and its slot is freed with the closure.
        let _ = std::thread::Builder::new().name("computer-conn".into()).spawn(move || {
            let _slot = slot;
            serve(stream, uid, &*live);
        });
    }
}

/// Serves one connection. A caller that is not `uid` gets no answer at all.
pub fn serve(mut stream: UnixStream, uid: u32, live: &dyn Fn() -> Binding) {
    if crate::panes::socket::peer_uid(&stream) != Some(uid) {
        return;
    }
    if stream.set_write_timeout(Some(WRITE_WAIT)).is_err() {
        return;
    }
    let mut pending = Vec::new();
    for _ in 0..MAX_REQUESTS {
        let reply = match next_line(&mut stream, &mut pending, Instant::now() + REQUEST_WAIT) {
            Line::Whole(line) => answer(&line, &live()),
            // Reported with the same answer as any other oversized request.
            Line::TooLong => answer(&[b' '; MAX_REQUEST_BYTES + 1], &live()),
            Line::Gone => return,
        };
        if stream.write_all(format!("{}\n", reply.body).as_bytes()).is_err() || reply.close {
            return;
        }
    }
}

enum Line {
    Whole(Vec<u8>),
    TooLong,
    /// The caller left, sent nothing in time, or the read failed.
    Gone,
}

/// Reads up to the next newline, keeping what follows it in `pending`.
fn next_line(stream: &mut UnixStream, pending: &mut Vec<u8>, deadline: Instant) -> Line {
    let mut chunk = [0u8; 1024];
    loop {
        if let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
            if end > MAX_REQUEST_BYTES {
                return Line::TooLong;
            }
            let mut line: Vec<u8> = pending.drain(..=end).collect();
            line.pop();
            return Line::Whole(line);
        }
        if pending.len() > MAX_REQUEST_BYTES {
            return Line::TooLong;
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            return Line::Gone;
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Line::Gone,
            Ok(read) => pending.extend_from_slice(&chunk[..read]),
            Err(err) if err.kind() == ErrorKind::Interrupted => {}
            Err(_) => return Line::Gone,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::computer::State;
    use std::io::{BufRead, BufReader};

    fn paths(root: &Path) -> NodePaths {
        NodePaths { config_dir: root.join("c"), state_dir: root.join("s"), bin_dir: root.join("b") }
    }

    fn unpaired() -> Binding {
        Binding {
            state: State::NotPaired,
            machine_id: None,
            owner_id: None,
            revision: None,
            runtime_slot: None,
            host_epoch: None,
            connection_epoch: None,
        }
    }

    fn connect(paths: &NodePaths) -> UnixStream {
        let stream = UnixStream::connect(socket_path(paths)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        stream
    }

    fn read_line(stream: &UnixStream) -> String {
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).unwrap();
        line
    }

    #[test]
    fn long_desktop_profiles_get_separate_private_binding_sockets() {
        let home = tempfile::tempdir().unwrap();
        let support = home.path().join("Users/firstname.lastname.contractor/Library/Application Support");
        let profiles = ["Matrix OS", "Matrix OS Canary"].map(|profile| NodePaths {
            config_dir: support.join(profile).join("matrix-node/config"),
            state_dir: support.join(profile).join("matrix-node/state"),
            bin_dir: support.join(profile).join("matrix-node/bin"),
        });

        let stable = start(&profiles[0], unpaired).unwrap();
        let canary =
            start(&profiles[1], || Binding { owner_id: Some("canary".into()), ..unpaired() }).unwrap();
        for profile in &profiles {
            let socket = socket_path(profile);
            assert!(socket.as_os_str().len() < 104, "{socket:?}");
            let mode = |path| std::fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(socket.parent().unwrap()), 0o700);
            assert_eq!(mode(socket.as_path()), 0o600);
            assert!(profile.config_dir.is_dir());
        }
        assert_ne!(socket_path(&profiles[0]), socket_path(&profiles[1]));
        assert_eq!(read_status(&profiles[0]).unwrap().owner_id, None);
        assert_eq!(read_status(&profiles[1]).unwrap().owner_id.as_deref(), Some("canary"));

        drop(canary);
        assert!(!socket_path(&profiles[1]).exists());
        assert!(read_status(&profiles[0]).is_some());
        drop(stable);
        assert!(!socket_path(&profiles[0]).exists());
    }

    #[test]
    fn another_user_gets_no_answer() {
        let (mut ours, theirs) = UnixStream::pair().unwrap();
        ours.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        ours.write_all(b"{\"v\":1,\"op\":\"status\"}\n").unwrap();
        // The caller is this user; the node is told to expect someone else.
        serve(theirs, crate::privilege::current_uid() + 1, &unpaired);
        let mut answer = Vec::new();
        // Closing with the request unread can surface as a reset; either
        // way nothing was sent back.
        let _ = ours.read_to_end(&mut answer);
        assert!(answer.is_empty(), "{:?}", String::from_utf8_lossy(&answer));
    }

    #[test]
    fn requests_sent_together_are_answered_one_by_one_up_to_the_cap() {
        let (mut ours, theirs) = UnixStream::pair().unwrap();
        ours.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let burst = "{\"v\":1,\"op\":\"status\"}\n".repeat(MAX_REQUESTS + 3);
        ours.write_all(burst.as_bytes()).unwrap();
        serve(theirs, crate::privilege::current_uid(), &unpaired);
        let mut answers = String::new();
        ours.read_to_string(&mut answers).unwrap();
        assert_eq!(answers.lines().count(), MAX_REQUESTS);
        assert!(answers.lines().all(|line| line.contains("\"not_paired\"")), "{answers}");
    }

    #[test]
    fn a_stale_socket_is_replaced_and_anything_else_in_the_way_is_kept() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        fsutil::ensure_private_dir(&paths.config_dir).unwrap();

        // Left behind by a node that was killed.
        drop(UnixListener::bind(socket_path(&paths)).unwrap());
        let server = start(&paths, unpaired).unwrap();
        let mut stream = connect(&paths);
        stream.write_all(b"{\"v\":1,\"op\":\"status\"}\n").unwrap();
        assert!(read_line(&stream).contains("\"not_paired\""));

        // A second node must not take the socket from one that answers.
        let err = start(&paths, unpaired).err().expect("refused").to_string();
        assert!(err.contains("already answers"), "{err}");
        assert!(socket_path(&paths).exists());

        drop(server);
        assert!(!socket_path(&paths).exists());

        std::fs::write(socket_path(&paths), "mine").unwrap();
        let err = start(&paths, unpaired).err().expect("refused").to_string();
        assert!(err.contains("not a socket"), "{err}");
        assert_eq!(std::fs::read(socket_path(&paths)).unwrap(), b"mine");
    }

    #[test]
    fn connections_over_the_cap_are_closed_unanswered_and_the_rest_keep_working() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let _server = start(&paths, unpaired).unwrap();

        let ask = |stream: &mut UnixStream| {
            stream.write_all(b"{\"v\":1,\"op\":\"status\"}\n").unwrap();
            read_line(stream)
        };
        // Each held connection has been answered, so it holds its slot.
        let mut held: Vec<UnixStream> = (0..MAX_CONNECTIONS).map(|_| connect(&paths)).collect();
        for stream in &mut held {
            assert!(ask(stream).contains("\"not_paired\""));
        }
        let mut extra = connect(&paths);
        // The node may close before the request is written.
        let _ = extra.write_all(b"{\"v\":1,\"op\":\"status\"}\n");
        let mut answer = Vec::new();
        let _ = extra.read_to_end(&mut answer);
        assert!(answer.is_empty(), "{:?}", String::from_utf8_lossy(&answer));

        // A freed slot is usable again.
        held.pop();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let mut again = connect(&paths);
            let _ = again.write_all(b"{\"v\":1,\"op\":\"status\"}\n");
            let mut line = String::new();
            let _ = BufReader::new(&again).read_line(&mut line);
            if line.contains("\"not_paired\"") {
                break;
            }
            assert!(Instant::now() < deadline, "the freed slot was never usable");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
