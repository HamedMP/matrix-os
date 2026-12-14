use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    os::unix::{fs::MetadataExt, net::UnixStream},
    process::Command,
    thread::sleep,
    time::{Duration, Instant},
};
use tempfile::TempDir;

pub struct Profile(pub TempDir);
impl Drop for Profile {
    fn drop(&mut self) {
        self.command("stop");
    }
}
impl Profile {
    pub fn new() -> Self {
        let p = Self(tempfile::tempdir_in("/tmp").unwrap());
        p.command("start");
        p
    }
    pub fn command(&self, action: &str) {
        let out = Command::new(env!("CARGO_BIN_EXE_matrix-core"))
            .env("HOME", self.0.path())
            .env("SHELL", "/bin/sh")
            .env("MATRIX_CORE_HOME", self.0.path())
            .env(
                "MATRIX_ENGINE_CACHE",
                concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/engine"),
            )
            .arg(action)
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
    }
    pub fn connect(&self) -> Client {
        self.link(false)
    }

    pub fn link(&self, events: bool) -> Client {
        let path = self.0.path().join(".core/run/core.sock");
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
        let mut s = UnixStream::connect(path).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
        s.set_write_timeout(Some(Duration::from_secs(8))).unwrap();
        writeln!(
            s,
            "{}",
            json!({"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1,"framed":true,"features":if events {vec!["core.status"]}else{Vec::<&str>::new()}}})
        )
        .unwrap();
        let mut line = vec![];
        loop {
            let mut b = [0];
            s.read_exact(&mut b).unwrap();
            if b == [10] {
                break;
            }
            line.push(b[0]);
        }
        let hello: Value = serde_json::from_slice(&line).unwrap();
        assert_eq!(hello["result"]["generation"], 1);
        let mut client = Client {
            s,
            computer: hello["result"]["computerId"].clone(),
        };
        if events {
            return client;
        }
        let began = Instant::now();
        loop {
            let status = client.call("core.status", json!({}));
            if status["state"] == "ready" {
                break;
            }
            assert!(began.elapsed() < Duration::from_secs(20), "{status}");
            sleep(Duration::from_millis(10));
        }
        client
    }
}
pub struct Client {
    pub s: UnixStream,
    pub computer: Value,
}
impl Client {
    pub fn status_event(&mut self) -> Value {
        let (c, k, p) = self.frame();
        assert_eq!((c, k), (0, 0));
        let event: Value = serde_json::from_slice(&p).unwrap();
        assert_eq!(event["method"], "core.status");
        event["params"]["state"].clone()
    }
    pub fn send(&mut self, c: u32, k: u8, p: &[u8]) {
        self.s.write_all(&c.to_le_bytes()).unwrap();
        self.s.write_all(&[k]).unwrap();
        self.s.write_all(&(p.len() as u32).to_le_bytes()).unwrap();
        self.s.write_all(p).unwrap();
    }
    pub fn frame(&mut self) -> (u32, u8, Vec<u8>) {
        let mut h = [0; 9];
        self.s.read_exact(&mut h).unwrap();
        let mut p = vec![0; u32::from_le_bytes(h[5..].try_into().unwrap()) as usize];
        self.s.read_exact(&mut p).unwrap();
        (u32::from_le_bytes(h[..4].try_into().unwrap()), h[4], p)
    }
    pub fn request(&mut self, method: &str, params: Value) {
        self.send(
            0,
            0,
            &serde_json::to_vec(&json!({"jsonrpc":"2.0","id":2,"method":method,"params":params}))
                .unwrap(),
        );
    }
    pub fn call(&mut self, method: &str, params: Value) -> Value {
        self.request(method, params);
        let (c, k, p) = self.frame();
        assert_eq!((c, k), (0, 0));
        let reply: Value = serde_json::from_slice(&p).unwrap();
        assert_eq!(reply["id"], 2);
        assert!(reply.get("result").is_some(), "{method} {reply}");
        reply["result"].clone()
    }
    pub fn start(&mut self) -> Value {
        let mut params: Value =
            serde_json::from_str(include_str!("../../fixtures/StartTerminal.json")).unwrap();
        params["computerId"] = self.computer.clone();
        let result = self.call("terminals.start", params);
        assert_eq!(result.as_object().unwrap().len(), 1);
        assert!(result["sessionId"].as_str().unwrap().starts_with("ses_"));
        result["sessionId"].clone()
    }
    pub fn attach(&mut self, session: &Value) -> u32 {
        let mut params: Value =
            serde_json::from_str(include_str!("../../fixtures/AttachTerminal.json")).unwrap();
        params["sessionId"] = session.clone();
        let result = self.call("terminals.attach", params);
        assert_eq!(result.as_object().unwrap().len(), 1);
        u32::try_from(result["channel"].as_u64().unwrap()).unwrap()
    }
    pub fn until(&mut self, ch: u32, marker: &[u8]) {
        let mut data = vec![];
        while !data.windows(marker.len()).any(|w| w == marker) {
            let (c, k, p) = self.frame();
            assert_eq!((c, k), (ch, 0), "{p:?}");
            self.send(ch, 1, &(p.len() as u32).to_le_bytes());
            data.extend(p);
            assert!(data.len() < 1024 * 1024);
        }
    }
}

impl Profile {
    pub fn restart_engine(&self) {
        let pins: Value =
            serde_json::from_str(include_str!("../../../../engine/pins.json")).unwrap();
        let socket = self
            .0
            .path()
            .join(".core/run")
            .join(pins["name"].as_str().unwrap())
            .join("m2.sock");
        let s = UnixStream::connect(socket).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
        let mut engine = Client {
            s,
            computer: Value::Null,
        };
        writeln!(
            engine.s,
            "{}",
            json!({"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1,"framed":true}})
        )
        .unwrap();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(&mut engine.s),
            &mut String::new(),
        )
        .unwrap();
        engine.request("server.restart", json!({}));
        engine.s.read_to_end(&mut vec![]).unwrap();
    }
}
