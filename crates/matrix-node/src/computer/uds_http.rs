//! One small HTTP/1.1 request to the gateway's private Unix socket.
//!
//! The headers are exactly what the gateway's local-owner check accepts:
//! `Host: localhost`, an optional bearer, and nothing that names an
//! origin, a forwarder or an identity.

use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

/// The most a reply may be, headers included.
pub const MAX_REPLY_BYTES: usize = 64 * 1024;
const WAIT: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq)]
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    /// Nothing listens, or the connection failed or timed out.
    Unreachable,
    /// What came back is not a bounded HTTP reply.
    Malformed,
    /// Someone other than the expected process listens there. Nothing was sent.
    WrongPeer,
}

/// The process that listens on the other end of `stream`.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn peer_pid(stream: &UnixStream) -> Option<u32> {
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
    (rc == 0 && len as usize == std::mem::size_of::<libc::ucred>())
        .then(|| u32::try_from(cred.pid).ok())
        .flatten()
        .filter(|pid| *pid != 0)
}

/// The process that listens on the other end of `stream`.
#[cfg(any(target_os = "macos", target_os = "ios"))]
fn peer_pid(stream: &UnixStream) -> Option<u32> {
    use std::os::unix::io::AsRawFd;
    let mut pid: libc::pid_t = 0;
    let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    // SAFETY: `pid` and `len` are valid for the call and sized as
    // LOCAL_PEERPID expects; the descriptor is open for its duration.
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_LOCAL,
            libc::LOCAL_PEERPID,
            std::ptr::addr_of_mut!(pid).cast(),
            &mut len,
        )
    };
    (rc == 0).then(|| u32::try_from(pid).ok()).flatten().filter(|pid| *pid != 0)
}

/// Where the system cannot say who listens, nobody is the expected process.
#[cfg(not(any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios")))]
fn peer_pid(_stream: &UnixStream) -> Option<u32> {
    None
}

/// Sends one request, but only to `listener`: the process that must be
/// the one listening. A secret is never written to anyone else.
pub fn request(
    socket: &Path,
    listener: u32,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&[u8]>,
) -> Result<Reply, Failure> {
    request_within(socket, listener, method, path, bearer, body, WAIT)
}

/// Like `request`, for the few calls the gateway is allowed to take
/// longer than a moment to answer: the whole reply must arrive within `wait`.
pub fn request_within(
    socket: &Path,
    listener: u32,
    method: &str,
    path: &str,
    bearer: Option<&str>,
    body: Option<&[u8]>,
    wait: Duration,
) -> Result<Reply, Failure> {
    let by = Instant::now() + wait;
    let mut stream = super::server::connect_once(socket).map_err(|_| Failure::Unreachable)?;
    if peer_pid(&stream) != Some(listener) {
        return Err(Failure::WrongPeer);
    }
    // The head can carry the bearer and the reply can carry a new one:
    // both are wiped when this returns.
    let mut head = zeroize::Zeroizing::new(format!(
        "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n"
    ));
    if let Some(bearer) = bearer {
        head.push_str(&format!("Authorization: Bearer {bearer}\r\n"));
    }
    if let Some(body) = body {
        head.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
    }
    head.push_str("\r\n");
    for bytes in [head.as_bytes(), body.unwrap_or_default()] {
        let left = by.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_write_timeout(Some(left)).is_err() {
            return Err(Failure::Unreachable);
        }
        stream.write_all(bytes).map_err(|_| Failure::Unreachable)?;
    }

    let mut raw = zeroize::Zeroizing::new(Vec::new());
    let mut chunk = zeroize::Zeroizing::new([0u8; 4096]);
    loop {
        let left = by.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            return Err(Failure::Unreachable);
        }
        match stream.read(chunk.as_mut_slice()) {
            Ok(0) => break,
            Ok(read) => raw.extend_from_slice(&chunk[..read]),
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
            // A reset after a complete reply still leaves the reply.
            Err(_) if complete(&raw) => break,
            Err(_) => return Err(Failure::Unreachable),
        }
        if raw.len() > MAX_REPLY_BYTES {
            return Err(Failure::Malformed);
        }
        if complete(&raw) {
            break;
        }
    }
    parse(&raw).ok_or(Failure::Malformed)
}

fn split(raw: &[u8]) -> Option<(&str, &[u8])> {
    let end = raw.windows(4).position(|window| window == b"\r\n\r\n")?;
    Some((std::str::from_utf8(&raw[..end]).ok()?, &raw[end + 4..]))
}

fn header<'a>(head: &'a str, name: &str) -> Option<&'a str> {
    head.lines().skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim().eq_ignore_ascii_case(name).then(|| value.trim())
    })
}

fn chunked(head: &str) -> bool {
    header(head, "transfer-encoding").is_some_and(|value| value.eq_ignore_ascii_case("chunked"))
}

/// True once `raw` holds a whole reply whose length is declared.
fn complete(raw: &[u8]) -> bool {
    let Some((head, body)) = split(raw) else { return false };
    if chunked(head) {
        return unchunk(body).is_some();
    }
    header(head, "content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .is_some_and(|length| body.len() >= length)
}

/// Decodes a chunked body. `None` until the last chunk has arrived.
fn unchunk(mut rest: &[u8]) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    loop {
        let line_end = rest.windows(2).position(|window| window == b"\r\n")?;
        let size_text = std::str::from_utf8(&rest[..line_end]).ok()?;
        let size = usize::from_str_radix(size_text.split(';').next()?.trim(), 16).ok()?;
        rest = &rest[line_end + 2..];
        if size == 0 {
            return Some(body);
        }
        if size > MAX_REPLY_BYTES || rest.len() < size + 2 {
            return None;
        }
        body.extend_from_slice(&rest[..size]);
        rest = &rest[size + 2..];
    }
}

fn parse(raw: &[u8]) -> Option<Reply> {
    let (head, body) = split(raw)?;
    let mut status_line = head.lines().next()?.split(' ');
    if !status_line.next()?.starts_with("HTTP/1.") {
        return None;
    }
    let status = status_line.next()?.parse::<u16>().ok().filter(|code| (100..600).contains(code))?;
    let body = if chunked(head) {
        unchunk(body)?
    } else {
        match header(head, "content-length").map(str::parse::<usize>) {
            Some(Ok(length)) if body.len() >= length => body[..length].to_vec(),
            Some(_) => return None,
            // No length: the body is everything up to the close.
            None => body.to_vec(),
        }
    };
    Some(Reply { status, body })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    /// Answers one connection with `reply` and returns what was asked.
    fn serve_once(reply: &'static [u8]) -> (tempfile::TempDir, std::thread::JoinHandle<String>) {
        let dir = tempfile::tempdir().unwrap();
        let listener = UnixListener::bind(dir.path().join("s")).unwrap();
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut asked = Vec::new();
            let mut chunk = [0u8; 1024];
            while !asked.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = stream.read(&mut chunk).unwrap();
                asked.extend_from_slice(&chunk[..read]);
            }
            stream.write_all(reply).unwrap();
            // Give the client EOF without closing its request side. On
            // Darwin a full close can reset the socket before the client
            // reads the reply, particularly when a POST body is in flight.
            stream.shutdown(std::net::Shutdown::Write).unwrap();
            stream.read_to_end(&mut asked).unwrap();
            String::from_utf8(asked).unwrap()
        });
        (dir, thread)
    }

    #[test]
    fn sends_only_the_headers_the_local_owner_check_accepts() {
        let (dir, server) = serve_once(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
        let reply = request(
            &dir.path().join("s"),
            std::process::id(),
            "GET",
            "/health",
            Some("b".repeat(43).as_str()),
            None,
        );
        assert_eq!(reply, Ok(Reply { status: 200, body: b"{}".to_vec() }));
        let asked = server.join().unwrap();
        let mut headers: Vec<&str> =
            asked.lines().skip(1).filter_map(|line| line.split_once(':')).map(|(name, _)| name).collect();
        headers.sort_unstable();
        assert_eq!(headers, ["Authorization", "Connection", "Host"]);
        assert!(asked.starts_with("GET /health HTTP/1.1\r\nHost: localhost\r\n"), "{asked}");
    }

    #[test]
    fn reads_bodies_by_length_by_chunks_and_up_to_the_close() {
        for reply in [
            &b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 5\r\n\r\nhellotrailing"[..],
            b"HTTP/1.1 401 Unauthorized\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nhel\r\n2\r\nlo\r\n0\r\n\r\n",
            b"HTTP/1.0 401 Unauthorized\r\n\r\nhello",
        ] {
            let (dir, server) = serve_once(reply);
            let got = request(&dir.path().join("s"), std::process::id(), "POST", "/bootstrap", None, Some(b"{}"));
            assert_eq!(got, Ok(Reply { status: 401, body: b"hello".to_vec() }));
            let asked = server.join().unwrap();
            assert!(asked.contains("Content-Length: 2\r\n"), "{asked}");
            assert!(!asked.contains("Authorization"), "{asked}");
        }
    }

    #[test]
    fn nothing_is_sent_to_a_listener_that_is_not_the_expected_process() {
        let dir = tempfile::tempdir().unwrap();
        let listener = UnixListener::bind(dir.path().join("s")).unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut received = Vec::new();
            stream.read_to_end(&mut received).unwrap();
            received
        });
        // This test process listens; the caller expects some other one.
        let got = request(
            &dir.path().join("s"),
            std::process::id() + 1,
            "POST",
            "/bootstrap",
            Some("bearer"),
            Some(b"{\"secret\":\"s\"}"),
        );
        assert_eq!(got, Err(Failure::WrongPeer));
        assert!(server.join().unwrap().is_empty(), "not one byte reached the wrong listener");
    }

    #[test]
    fn nothing_listening_and_nonsense_are_told_apart() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            request(&dir.path().join("none"), std::process::id(), "GET", "/health", None, None),
            Err(Failure::Unreachable)
        );
        for reply in [&b"SSH-2.0-OpenSSH\r\n\r\n"[..], b"HTTP/1.1 abc\r\n\r\n", b"no header end"] {
            let (dir, server) = serve_once(reply);
            assert_eq!(
                request(&dir.path().join("s"), std::process::id(), "GET", "/health", None, None),
                Err(Failure::Malformed)
            );
            server.join().unwrap();
        }
    }
}
