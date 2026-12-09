//! A fake Matrix platform on loopback and helpers to run the real binary
//! against it. Each integration test file includes this module.
#![allow(dead_code, clippy::expect_used, clippy::unwrap_used)]

use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Output};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

#[derive(Debug, Clone)]
pub struct Recorded {
    pub method: String,
    pub path: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

impl Recorded {
    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).expect("request body is JSON")
    }

    pub fn header(&self, name: &str) -> &str {
        self.headers.get(name).map(String::as_str).unwrap_or_else(|| panic!("missing header {name}"))
    }
}

pub struct FakePlatform {
    pub url: String,
    requests: Arc<Mutex<Vec<Recorded>>>,
    server: Arc<tiny_http::Server>,
    thread: Option<JoinHandle<()>>,
}

impl FakePlatform {
    /// `handler(request, n)` answers the `n`th request (from 0) to that
    /// request's path with a status and a JSON body.
    pub fn start(handler: impl Fn(&Recorded, usize) -> (u16, String) + Send + 'static) -> FakePlatform {
        FakePlatform::start_bytes(move |request, nth| {
            let (status, body) = handler(request, nth);
            (status, body.into_bytes())
        })
    }

    /// Like `start`, for replies that are not text (release archives).
    pub fn start_bytes(
        handler: impl Fn(&Recorded, usize) -> (u16, Vec<u8>) + Send + 'static,
    ) -> FakePlatform {
        let server = Arc::new(tiny_http::Server::http("127.0.0.1:0").expect("bind fake platform"));
        let port = server.server_addr().to_ip().expect("ip listener").port();
        let requests: Arc<Mutex<Vec<Recorded>>> = Arc::default();
        let thread = {
            let server = Arc::clone(&server);
            let requests = Arc::clone(&requests);
            std::thread::spawn(move || {
                for mut request in server.incoming_requests() {
                    let mut body = Vec::new();
                    request.as_reader().read_to_end(&mut body).expect("read body");
                    let recorded = Recorded {
                        method: request.method().as_str().to_string(),
                        path: request.url().to_string(),
                        headers: request
                            .headers()
                            .iter()
                            .map(|h| {
                                (h.field.as_str().as_str().to_ascii_lowercase(), h.value.as_str().to_string())
                            })
                            .collect(),
                        body,
                    };
                    let nth = {
                        let mut all = requests.lock().expect("lock");
                        let nth = all.iter().filter(|r| r.path == recorded.path).count();
                        all.push(recorded.clone());
                        nth
                    };
                    let (status, body) = handler(&recorded, nth);
                    let response = tiny_http::Response::from_data(body).with_status_code(status).with_header(
                        tiny_http::Header::from_bytes("content-type", "application/json").expect("header"),
                    );
                    // The client may have gone away (timeout tests); that is fine.
                    let _ = request.respond(response);
                }
            })
        };
        FakePlatform { url: format!("http://127.0.0.1:{port}"), requests, server, thread: Some(thread) }
    }

    pub fn requests(&self) -> Vec<Recorded> {
        self.requests.lock().expect("lock").clone()
    }

    pub fn requests_to(&self, path: &str) -> Vec<Recorded> {
        self.requests().into_iter().filter(|r| r.path == path).collect()
    }
}

impl Drop for FakePlatform {
    fn drop(&mut self) {
        self.server.unblock();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// A loopback URL nothing listens on.
pub fn dead_url() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = listener.local_addr().expect("addr").port();
    drop(listener);
    format!("http://127.0.0.1:{port}")
}

pub fn node(home: &Path, platform_url: &str) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_matrix-node"));
    command
        .env_clear()
        .env("HOME", home)
        .env("MATRIX_NODE_ALLOW_ROOT", "1")
        // No test may reach the real herdr-core release host. A test that
        // wants a core sets its own pin (debug builds only).
        .env("MATRIX_NODE_HERDR_CORE_PIN", "none")
        // Nor may one ask this machine's real Tailscale anything.
        .env("MATRIX_NODE_TAILSCALE_BIN_DIR", "/nonexistent-matrix-node-test")
        // Nor download the real Tailscale. A test that wants a download
        // names its own release host and checksum (debug builds only).
        .env("MATRIX_NODE_TAILSCALE_PIN", "none")
        .env("MATRIX_PLATFORM_URL", platform_url);
    command
}

pub fn run(home: &Path, platform_url: &str, args: &[&str]) -> Output {
    node(home, platform_url).args(args).output().expect("run matrix-node")
}

pub fn stdout(output: &Output) -> String {
    String::from_utf8(output.stdout.clone()).expect("utf8 stdout")
}

pub fn stderr(output: &Output) -> String {
    String::from_utf8(output.stderr.clone()).expect("utf8 stderr")
}

pub const DEVICE_CODE: &str = "dGhpcy1pcy1hLWZha2UtZGV2aWNlLWNvZGUtMDEyMzQ";
pub const NODE_ID: &str = "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77";
pub const OWNER_ID: &str = "user_2abcDEF";

pub fn start_body(base: &str) -> String {
    serde_json::json!({
        "deviceCode": DEVICE_CODE,
        "userCode": "K7M4-P9Q2",
        "verificationUri": format!("{base}/connect"),
        "qrUri": format!("{base}/connect?s=opaque-handle-1"),
        "expiresIn": 900,
        "interval": 1,
    })
    .to_string()
}

pub fn ready_body() -> String {
    serde_json::json!({
        "status": "ready",
        "nodeId": NODE_ID,
        "ownerId": OWNER_ID,
        "displayName": "old-thinkpad",
        "revision": 1,
    })
    .to_string()
}

/// A platform that approves on the second poll and accepts everything else.
pub fn approving_platform() -> FakePlatform {
    let url_cell: Arc<Mutex<String>> = Arc::default();
    let cell = Arc::clone(&url_cell);
    let platform = FakePlatform::start(move |request, nth| match request.path.as_str() {
        "/api/compute-nodes/enroll/start" => (200, start_body(&cell.lock().expect("lock"))),
        "/api/compute-nodes/enroll/poll" if nth == 0 => (200, r#"{"status":"pending"}"#.to_string()),
        "/api/compute-nodes/enroll/poll" => (200, ready_body()),
        "/api/compute-nodes/self" => (200, r#"{"status":"revoked"}"#.to_string()),
        "/api/compute-nodes/heartbeat" => (200, r#"{"status":"ok"}"#.to_string()),
        "/" => (200, "{}".to_string()),
        _ => (404, r#"{"error":"Not found"}"#.to_string()),
    });
    *url_cell.lock().expect("lock") = platform.url.clone();
    platform
}

/// Points an already paired node at another platform URL, the way a test
/// simulates that platform going away or revoking the node. (The node only
/// ever sends signed requests to the platform recorded at pairing.)
pub fn repoint(home: &Path, platform_url: &str) {
    let file = home.join(".config/matrix-node/node.json");
    let mut node: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).expect("node.json")).expect("node json");
    node["platformUrl"] = platform_url.into();
    std::fs::write(&file, node.to_string()).expect("write node.json");
}

/// Pairs `home` against `platform` and asserts it worked.
pub fn pair(home: &Path, platform: &FakePlatform) -> Output {
    let output = run(home, &platform.url, &["pair"]);
    assert!(output.status.success(), "pair failed: {}", stderr(&output));
    output
}
