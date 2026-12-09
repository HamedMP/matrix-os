//! The little of herdr-core's socket protocol that matrix-node needs: ask a
//! core who it is, and ask an older one for a planned restart.
//!
//! The wire format is the one `packages/herdr-core-client` speaks. A
//! connection opens with one line of JSON-RPC (`hello`); after the core's
//! one-line reply everything is framed: a 9-byte header (channel `u32` LE,
//! kind `u8`, length `u32` LE) and a payload. JSON-RPC calls travel as DATA
//! frames on channel 0.
//!
//! Whatever answers on the socket is untrusted: sizes are capped, every
//! read has a deadline, and anything that is not a clean handshake is "not
//! a core", never a crash.

use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::error::{Error, Result};

const MAX_HELLO_BYTES: usize = 64 * 1024;
const MAX_FRAME_BYTES: usize = 1024 * 1024;
const FRAME_HEADER: usize = 9;
const FRAME_DATA: u8 = 0;
/// The only protocol generation this client understands.
const GENERATION: i64 = 1;
const RESTART_CALL_ID: i64 = 2;

/// What a core says about itself in the handshake.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Hello {
    pub version: String,
    pub generation: i64,
    #[serde(default)]
    pub methods: Vec<String>,
}

#[derive(Deserialize)]
struct Reply<T> {
    id: Option<i64>,
    result: Option<T>,
    error: Option<serde_json::Value>,
}

/// What was found at a core's socket.
#[derive(Debug)]
pub enum Dial {
    /// Nothing is listening.
    NoCore,
    /// Something answered, but not with a handshake this client understands.
    NotACore,
    Core(Connection),
}

/// An open connection to a core that completed the handshake.
#[derive(Debug)]
pub struct Connection {
    stream: UnixStream,
    pub hello: Hello,
}

/// Connects to the core at `socket` and shakes hands, within `timeout`.
pub fn dial(socket: &Path, timeout: Duration) -> Result<Dial> {
    let stream = match UnixStream::connect(socket) {
        Ok(stream) => stream,
        Err(err)
            if matches!(err.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused) =>
        {
            return Ok(Dial::NoCore)
        }
        Err(err) => return Err(Error::io("connect to", socket, err)),
    };
    Ok(shake(stream, timeout))
}

/// The handshake, on a connection the caller already has (and may already
/// have checked the peer of).
pub fn shake(stream: UnixStream, timeout: Duration) -> Dial {
    let deadline = Instant::now() + timeout;
    let mut stream = stream;
    if stream.set_write_timeout(Some(timeout)).is_err()
        || stream
            .write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"hello\",\"params\":{\"framed\":true}}\n")
            .is_err()
    {
        return Dial::NotACore;
    }
    let Some(line) = read_line(&mut stream, deadline) else {
        return Dial::NotACore;
    };
    match serde_json::from_slice::<Reply<Hello>>(&line) {
        Ok(Reply { result: Some(hello), .. })
            if hello.generation == GENERATION && hello.version.len() <= 32 && hello.methods.len() <= 256 =>
        {
            Dial::Core(Connection { stream, hello })
        }
        _ => Dial::NotACore,
    }
}

/// One line, without its newline. `None` on a timeout, an early end, or a
/// line longer than a handshake can be.
fn read_line(stream: &mut UnixStream, deadline: Instant) -> Option<Vec<u8>> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        let left = deadline.checked_duration_since(Instant::now()).filter(|left| !left.is_zero())?;
        stream.set_read_timeout(Some(left)).ok()?;
        // One byte at a time: nothing after the newline may be consumed,
        // because frames follow it.
        match stream.read(&mut byte) {
            Ok(1) if byte[0] == b'\n' => return Some(line),
            Ok(1) if line.len() < MAX_HELLO_BYTES => line.push(byte[0]),
            _ => return None,
        }
    }
}

/// How a planned restart ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Restart {
    /// The core closed its connection: it has saved its terminals and gone.
    Stopped,
    /// The core answered that it will not restart.
    Refused,
    /// Neither happened before the deadline.
    TimedOut,
}

const LIST_CALL_ID: i64 = 3;

impl Connection {
    /// The terminals the core holds (`terminal.list`), as it describes
    /// them. `None` when it does not answer in time or answers with an
    /// error; each entry is untrusted and for the caller to read.
    pub fn list_terminals(&mut self, wait: Duration) -> Option<Vec<serde_json::Value>> {
        #[derive(Deserialize)]
        struct Listed {
            terminals: Vec<serde_json::Value>,
        }
        let deadline = Instant::now() + wait;
        let call = format!(
            "{{\"jsonrpc\":\"2.0\",\"id\":{LIST_CALL_ID},\"method\":\"terminal.list\",\"params\":{{}}}}"
        );
        self.stream.write_all(&frame(call.as_bytes())).ok()?;
        loop {
            match self.read_frame(deadline) {
                Frame::Got { channel: 0, kind: FRAME_DATA, payload } => {
                    let Ok(reply) = serde_json::from_slice::<Reply<Listed>>(&payload) else {
                        continue;
                    };
                    if reply.id == Some(LIST_CALL_ID) {
                        return reply.result.map(|listed| listed.terminals);
                    }
                }
                Frame::Got { .. } => {}
                Frame::End | Frame::Late => return None,
            }
        }
    }

    /// Asks the core for a planned restart (`server.restart`: it saves every
    /// screen and leaves the programs running in their holders, for the next
    /// core to adopt) and waits until it has closed this connection.
    ///
    /// A lost or late answer is not a failure: the core may be saving
    /// screens on its way out, so only a closed connection, an explicit
    /// refusal or the deadline decides.
    pub fn restart(mut self, wait: Duration) -> Restart {
        let deadline = Instant::now() + wait;
        let call = format!(
            "{{\"jsonrpc\":\"2.0\",\"id\":{RESTART_CALL_ID},\"method\":\"server.restart\",\"params\":{{}}}}"
        );
        if self.stream.write_all(&frame(call.as_bytes())).is_err() {
            // Already gone.
            return Restart::Stopped;
        }
        loop {
            match self.read_frame(deadline) {
                Frame::End => return Restart::Stopped,
                Frame::Late => return Restart::TimedOut,
                Frame::Got { channel: 0, kind: FRAME_DATA, payload } => {
                    let refused = serde_json::from_slice::<Reply<serde_json::Value>>(&payload)
                        .is_ok_and(|reply| reply.id == Some(RESTART_CALL_ID) && reply.error.is_some());
                    if refused {
                        return Restart::Refused;
                    }
                }
                Frame::Got { .. } => {}
            }
        }
    }

    fn read_frame(&mut self, deadline: Instant) -> Frame {
        let mut header = [0u8; FRAME_HEADER];
        match read_exact_by(&mut self.stream, &mut header, deadline) {
            Filled::Yes => {}
            Filled::End => return Frame::End,
            Filled::Late => return Frame::Late,
        }
        let channel = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
        let length = u32::from_le_bytes([header[5], header[6], header[7], header[8]]) as usize;
        if length > MAX_FRAME_BYTES {
            // Not something to buffer; and nothing after it can be trusted.
            return Frame::End;
        }
        let mut payload = vec![0u8; length];
        match read_exact_by(&mut self.stream, &mut payload, deadline) {
            Filled::Yes => Frame::Got { channel, kind: header[4], payload },
            Filled::End => Frame::End,
            Filled::Late => Frame::Late,
        }
    }
}

/// One DATA frame on the control channel.
fn frame(payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(FRAME_HEADER + payload.len());
    frame.extend_from_slice(&0u32.to_le_bytes());
    frame.push(FRAME_DATA);
    frame.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    frame.extend_from_slice(payload);
    frame
}

enum Frame {
    Got { channel: u32, kind: u8, payload: Vec<u8> },
    End,
    Late,
}

enum Filled {
    Yes,
    End,
    Late,
}

fn read_exact_by(stream: &mut UnixStream, buffer: &mut [u8], deadline: Instant) -> Filled {
    let mut filled = 0;
    while filled < buffer.len() {
        let Some(left) = deadline.checked_duration_since(Instant::now()).filter(|left| !left.is_zero())
        else {
            return Filled::Late;
        };
        if stream.set_read_timeout(Some(left)).is_err() {
            return Filled::End;
        }
        match stream.read(&mut buffer[filled..]) {
            Ok(0) => return Filled::End,
            Ok(read) => filled += read,
            Err(err)
                if matches!(err.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) =>
            {
                return Filled::Late
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return Filled::End,
        }
    }
    Filled::Yes
}

/// Whether a running core of version `found` may be restarted into
/// `pinned`: only an older core on the same `0.1` line. A newer or unknown
/// core is left alone.
pub fn is_older_same_line(found: &str, pinned: &str) -> bool {
    match (patch_of(found), patch_of(pinned)) {
        (Some(found), Some(pinned)) => found < pinned,
        _ => false,
    }
}

/// The `N` of `0.1.N` (one to four digits), or `None` for anything else.
fn patch_of(version: &str) -> Option<u32> {
    let patch = version.strip_prefix("0.1.")?;
    if patch.is_empty() || patch.len() > 4 || !patch.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    patch.parse().ok()
}

#[cfg(test)]
pub(crate) mod testing {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::os::unix::net::UnixListener;
    use std::path::Path;

    /// What the fake core does after the handshake.
    #[derive(Clone, Copy)]
    pub enum After {
        /// Close on `server.restart`, as a real core does.
        StopOnRestart,
        /// Answer `server.restart` with an error.
        Refuse,
        /// Read the call and then do nothing.
        Stall,
    }

    /// A core that answers one connection with `hello_line`, then follows
    /// `after`. Returns the calls it received on channel 0.
    pub fn fake_core(socket: &Path, hello_line: &str, after: After) -> std::thread::JoinHandle<Vec<String>> {
        fake_core_serving(socket, hello_line, after, 1)
    }

    /// The same, for `connections` connections one after another. The
    /// socket file is removed when the core is done, as a real core does.
    pub fn fake_core_serving(
        socket: &Path,
        hello_line: &str,
        after: After,
        connections: usize,
    ) -> std::thread::JoinHandle<Vec<String>> {
        let listener = UnixListener::bind(socket).unwrap();
        let hello_line = hello_line.to_string();
        let socket = socket.to_path_buf();
        std::thread::spawn(move || {
            let mut calls = Vec::new();
            for _ in 0..connections {
                calls.extend(serve_one(&listener, &hello_line, after));
            }
            drop(listener);
            let _ = std::fs::remove_file(socket);
            calls
        })
    }

    fn serve_one(listener: &UnixListener, hello_line: &str, after: After) -> Vec<String> {
        {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut stream = stream;
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            if first.is_empty() {
                // Someone connected only to see who is listening.
                return Vec::new();
            }
            assert!(first.contains("\"method\":\"hello\"") && first.contains("\"framed\":true"), "{first}");
            stream.write_all(hello_line.as_bytes()).unwrap();
            stream.write_all(b"\n").unwrap();
            let mut calls = Vec::new();
            let mut header = [0u8; 9];
            while reader.read_exact(&mut header).is_ok() {
                let length = u32::from_le_bytes([header[5], header[6], header[7], header[8]]) as usize;
                let mut payload = vec![0u8; length];
                reader.read_exact(&mut payload).unwrap();
                assert_eq!((&header[0..4], header[4]), (&[0u8, 0, 0, 0][..], 0), "channel 0, DATA");
                calls.push(String::from_utf8(payload).unwrap());
                if calls.last().is_some_and(|call| call.contains("terminal.list")) {
                    let reply = br#"{"jsonrpc":"2.0","id":3,"result":{"terminals":[{"address":"t1","state":"live","title":"claude","argv":["claude"]},{"address":"t2","state":"exited"},"junk"]}}"#;
                    let mut frame = vec![0, 0, 0, 0, 0];
                    frame.extend_from_slice(&(reply.len() as u32).to_le_bytes());
                    frame.extend_from_slice(reply);
                    stream.write_all(&frame).unwrap();
                    continue;
                }
                match after {
                    After::StopOnRestart => break,
                    After::Refuse => {
                        let reply =
                            br#"{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"data":{"kind":"busy"}}}"#;
                        let mut frame = vec![0, 0, 0, 0, 0];
                        frame.extend_from_slice(&(reply.len() as u32).to_le_bytes());
                        frame.extend_from_slice(reply);
                        stream.write_all(&frame).unwrap();
                    }
                    After::Stall => {}
                }
            }
            calls
        }
    }

    pub fn hello(version: &str) -> String {
        format!(
            r#"{{"jsonrpc":"2.0","id":1,"result":{{"version":"{version}","generation":1,"framed":true,"features":[],"methods":["server.restart","terminal.list"]}}}}"#
        )
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{fake_core, hello, After};
    use super::*;

    const SOON: Duration = Duration::from_secs(5);

    fn connect(socket: &Path) -> Connection {
        match dial(socket, SOON).unwrap() {
            Dial::Core(connection) => connection,
            other => panic!("expected a core, got {other:?}"),
        }
    }

    #[test]
    fn a_core_says_who_it_is() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("mx.sock");
        let core = fake_core(&socket, &hello("0.1.23"), After::StopOnRestart);
        let connection = connect(&socket);
        assert_eq!(connection.hello.version, "0.1.23");
        assert!(connection.hello.methods.contains(&"server.restart".to_string()));
        drop(connection);
        assert!(core.join().unwrap().is_empty(), "looking asks for nothing");
    }

    #[test]
    fn no_socket_and_a_dead_socket_both_mean_no_core() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("mx.sock");
        assert!(matches!(dial(&socket, SOON).unwrap(), Dial::NoCore));
        // A socket file nobody listens on any more.
        drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
        assert!(matches!(dial(&socket, SOON).unwrap(), Dial::NoCore));
    }

    #[test]
    fn anything_but_a_clean_handshake_is_not_a_core() {
        let long = format!(r#"{{"result":"{}"}}"#, "a".repeat(MAX_HELLO_BYTES));
        let cases = [
            "not json".to_string(),
            r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32601}}"#.to_string(),
            // Another protocol generation.
            r#"{"id":1,"result":{"version":"0.2.0","generation":2,"framed":true,"features":[]}}"#.to_string(),
            r#"{"id":1,"result":{"generation":1}}"#.to_string(),
            long,
        ];
        for line in cases {
            let dir = tempfile::tempdir().unwrap();
            let socket = dir.path().join("mx.sock");
            let core = fake_core(&socket, &line, After::StopOnRestart);
            assert!(matches!(dial(&socket, SOON).unwrap(), Dial::NotACore), "{:.60}", line);
            let _ = core.join();
        }
    }

    #[test]
    fn a_silent_listener_is_given_up_on_at_the_deadline() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("mx.sock");
        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let started = Instant::now();
        assert!(matches!(dial(&socket, Duration::from_millis(200)).unwrap(), Dial::NotACore));
        assert!(started.elapsed() < Duration::from_secs(3));
        drop(listener);
    }

    #[test]
    fn the_terminals_a_core_holds_can_be_listed() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("mx.sock");
        let core = fake_core(&socket, &hello("0.1.23"), After::Stall);
        let mut connection = connect(&socket);
        let terminals = connection.list_terminals(SOON).unwrap();
        assert_eq!(terminals.len(), 3, "entries are handed over as they came");
        assert_eq!(terminals[0]["address"], "t1");
        drop(connection);
        let _ = core.join();
    }

    #[test]
    fn a_planned_restart_is_one_call_and_ends_when_the_core_hangs_up() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("mx.sock");
        let core = fake_core(&socket, &hello("0.1.20"), After::StopOnRestart);
        assert_eq!(connect(&socket).restart(SOON), Restart::Stopped);
        let calls = core.join().unwrap();
        assert_eq!(
            calls,
            vec![r#"{"jsonrpc":"2.0","id":2,"method":"server.restart","params":{}}"#.to_string()]
        );
    }

    #[test]
    fn a_refusal_and_a_stall_are_told_apart() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("mx.sock");
        let core = fake_core(&socket, &hello("0.1.20"), After::Refuse);
        assert_eq!(connect(&socket).restart(SOON), Restart::Refused);
        let _ = core.join();

        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("mx.sock");
        let core = fake_core(&socket, &hello("0.1.20"), After::Stall);
        assert_eq!(connect(&socket).restart(Duration::from_millis(200)), Restart::TimedOut);
        let _ = core.join();
    }

    #[test]
    fn only_an_older_core_on_the_same_line_is_handed_over() {
        assert!(is_older_same_line("0.1.14", "0.1.23"));
        assert!(is_older_same_line("0.1.9", "0.1.10"), "compared as numbers, not text");
        for (found, pinned) in [
            ("0.1.23", "0.1.23"),
            ("0.1.24", "0.1.23"),
            ("0.2.0", "0.1.23"),
            ("1.0.0", "0.1.23"),
            ("0.1.x", "0.1.23"),
            ("0.1.", "0.1.23"),
            ("0.1.12345", "0.1.23"),
            ("0.1.2-beta", "0.1.23"),
            ("", "0.1.23"),
            ("0.1.14", "0.2.0"),
        ] {
            assert!(!is_older_same_line(found, pinned), "{found} -> {pinned}");
        }
    }
}
