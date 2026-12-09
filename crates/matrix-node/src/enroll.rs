//! Device-code enrollment against the platform (spec 2798 §5.2):
//! `POST /api/compute-nodes/enroll/start`, then `.../enroll/poll` until the
//! owner approves or denies on their own device.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::hostinfo::HostReport;
use crate::http::PlatformClient;
use crate::validate;

pub const START_PATH: &str = "/api/compute-nodes/enroll/start";
pub const POLL_PATH: &str = "/api/compute-nodes/enroll/poll";

const MIN_INTERVAL_SECS: u64 = 1;
const MAX_INTERVAL_SECS: u64 = 60;
const SLOW_DOWN_STEP_SECS: u64 = 5;
/// The spec's code lifetime is 15 minutes; never wait longer than an hour
/// whatever the platform says.
const MAX_WAIT_SECS: u64 = 3600;
const MAX_CONSECUTIVE_FAILURES: u32 = 5;
const MAX_URI_BYTES: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Transport {
    Ssh,
    Tailscale,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest<'a> {
    /// Ed25519 public key, 43 URL-safe base64 characters.
    pub public_key: String,
    pub host: &'a HostReport,
    pub footprint: &'static str,
    pub transport: Transport,
    /// The code from the "Add a computer" wizard, when the owner started there.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pair_code: Option<String>,
    /// `matrix_headscale` when the owner asked, on this machine, to join
    /// Matrix's own private network. The platform shows that on the
    /// approval screen and only an approval of it lets the node ask for a
    /// key later.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub network_mode: Option<&'static str>,
}

/// The one managed network mode there is.
pub const MATRIX_NETWORK_MODE: &str = "matrix_headscale";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartResponse {
    /// Bearer secret for polling. Never printed, logged or put in the QR code.
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub qr_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadyNode {
    pub node_id: String,
    pub owner_id: String,
    pub display_name: String,
    pub revision: u64,
    /// The private network (Matrix's own Headscale) this machine may join
    /// to be reachable. An address only; the key to join comes separately.
    #[serde(default)]
    pub tailscale_login_server: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum PollResponse {
    Pending,
    SlowDown,
    Expired,
    Denied,
    Ready(ReadyNode),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PollOutcome {
    Ready(ReadyNode),
    Denied,
    Expired,
}

/// Starts an enrollment and checks every field of the reply before any of
/// it is shown: the platform is not trusted to send printable text.
pub fn start(client: &PlatformClient, request: &StartRequest<'_>) -> Result<StartResponse> {
    let reply = client.post_json(START_PATH, request, &[])?;
    match reply.status {
        200 | 201 => {}
        429 => {
            return Err(Error::remote(
                "Too many pairing attempts from this network. Wait a minute, then try again.",
            ));
        }
        400 | 404 | 409 | 410 if request.pair_code.is_some() => {
            return Err(Error::remote(
                "That pairing code is not valid any more. Copy a fresh command from Add a computer in Matrix.",
            ));
        }
        status => {
            return Err(Error::remote(format!(
                "Matrix could not start pairing (HTTP {status}). Try again in a moment."
            )));
        }
    }
    let response: StartResponse = reply.json()?;
    validate_start(&response, client.base())?;
    Ok(response)
}

fn validate_start(response: &StartResponse, platform_base: &str) -> Result<()> {
    let bad = || Error::remote("Matrix sent a pairing reply that failed safety checks. Nothing was paired.");
    if !validate::is_device_code(&response.device_code) || !validate::is_user_code(&response.user_code) {
        return Err(bad());
    }
    for uri in [&response.verification_uri, &response.qr_uri] {
        // No percent-escapes at all: an opaque handle needs none, and an
        // escaped copy of the device code would slip past a plain search.
        if !is_safe_uri(uri, platform_base) || uri.contains('%') || uri.contains(&response.device_code) {
            return Err(bad());
        }
    }
    if response.expires_in == 0 {
        return Err(bad());
    }
    Ok(())
}

/// A URI we are willing to print and encode in a QR code: short, printable,
/// and on the exact platform origin this node already talks to. The owner
/// signs in on that page, so a reply must never be able to send them to any
/// other site.
fn is_safe_uri(uri: &str, platform_base: &str) -> bool {
    validate::is_token(uri, MAX_URI_BYTES)
        && (uri == platform_base
            || uri.strip_prefix(platform_base).is_some_and(|rest| rest.starts_with(['/', '?'])))
}

/// Polls until the owner decides or the code runs out. `sleep` is injected
/// so tests do not wait in real time. The deadline counts both the sleeps
/// and the real time each request takes, so slow replies cannot stretch a
/// pairing past its expiry.
pub fn poll_until_done(
    client: &PlatformClient,
    start: &StartResponse,
    sleep: &mut dyn FnMut(Duration),
) -> Result<PollOutcome> {
    let mut interval = start.interval.clamp(MIN_INTERVAL_SECS, MAX_INTERVAL_SECS);
    let deadline = Duration::from_secs(start.expires_in.min(MAX_WAIT_SECS));
    let body = serde_json::json!({ "deviceCode": start.device_code });
    let mut waited = Duration::ZERO;
    let mut failures = 0u32;
    loop {
        if waited >= deadline {
            return Ok(PollOutcome::Expired);
        }
        // Never sleep past the deadline, and count a sleep that ran long.
        let nap = Duration::from_secs(interval).min(deadline - waited);
        let slept = std::time::Instant::now();
        sleep(nap);
        waited += nap.max(slept.elapsed());
        if waited >= deadline {
            return Ok(PollOutcome::Expired);
        }
        // The request itself may not outlive the code either: a poll that
        // could only finish after expiry would consume the platform's one
        // delivery of `ready` and then be thrown away.
        let remaining = deadline - waited;
        let short_client;
        let client = if remaining < crate::http::CALL_TIMEOUT {
            short_client =
                PlatformClient::with_timeout(client.base(), remaining.max(Duration::from_millis(100)));
            &short_client
        } else {
            client
        };
        let asked = std::time::Instant::now();
        let result = client.post_json(POLL_PATH, &body, &[]);
        waited += asked.elapsed();
        // An answer that arrives after the code ran out is not acted on.
        let late = waited >= deadline;
        let reply = match result {
            Ok(reply) => reply,
            Err(err) if err.is_network() => {
                failures += 1;
                if failures > MAX_CONSECUTIVE_FAILURES {
                    return Err(err);
                }
                continue;
            }
            Err(err) => return Err(err),
        };
        match reply.status {
            200 => {
                failures = 0;
                match reply.json::<PollResponse>()? {
                    PollResponse::Pending => {}
                    PollResponse::SlowDown => {
                        interval = (interval + SLOW_DOWN_STEP_SECS).min(MAX_INTERVAL_SECS)
                    }
                    PollResponse::Expired => return Ok(PollOutcome::Expired),
                    PollResponse::Denied => return Ok(PollOutcome::Denied),
                    PollResponse::Ready(_) if late => return Ok(PollOutcome::Expired),
                    PollResponse::Ready(node) => {
                        validate_ready(&node)?;
                        return Ok(PollOutcome::Ready(node));
                    }
                }
            }
            429 => interval = (interval + SLOW_DOWN_STEP_SECS).min(MAX_INTERVAL_SECS),
            500..=599 => {
                failures += 1;
                if failures > MAX_CONSECUTIVE_FAILURES {
                    return Err(Error::remote(format!(
                        "Matrix kept failing while waiting for approval (HTTP {}). Run `matrix-node pair` again.",
                        reply.status
                    )));
                }
            }
            status => {
                return Err(Error::remote(format!(
                    "Matrix stopped this pairing (HTTP {status}). Run `matrix-node pair` again for a fresh code."
                )));
            }
        }
    }
}

fn validate_ready(node: &ReadyNode) -> Result<()> {
    if validate::is_uuid(&node.node_id)
        && validate::is_owner_id(&node.owner_id)
        && validate::is_display_text(&node.display_name, 64)
        && node.tailscale_login_server.as_deref().is_none_or(|server| {
            crate::tailscale::normalize_login_server(server).is_ok_and(|ok| ok == server)
        })
    {
        Ok(())
    } else {
        Err(Error::remote("Matrix approved the pairing but sent node details that failed safety checks. Nothing was paired."))
    }
}

/// Renders `uri` as a QR code made of half-block characters, for SSH, WSL
/// and Pi terminals. The caller has already validated the URI.
pub fn render_qr(uri: &str) -> Result<String> {
    use qrcode::render::unicode::Dense1x2;
    let code = qrcode::QrCode::new(uri.as_bytes()).map_err(|err| {
        Error::local(format!("Could not draw the QR code ({err}); use the code above instead."))
    })?;
    Ok(code.render::<Dense1x2>().quiet_zone(true).build())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "http://127.0.0.1:4010";

    fn response() -> StartResponse {
        StartResponse {
            device_code: "a".repeat(43),
            user_code: "K7M4-P9Q2".into(),
            verification_uri: format!("{BASE}/connect"),
            qr_uri: format!("{BASE}/connect?s=handle"),
            expires_in: 900,
            interval: 5,
        }
    }

    #[test]
    fn a_normal_start_reply_passes() {
        assert!(validate_start(&response(), BASE).is_ok());
        let production = StartResponse {
            verification_uri: "https://app.matrix-os.com/connect".into(),
            qr_uri: "https://app.matrix-os.com/connect?s=handle".into(),
            ..response()
        };
        assert!(validate_start(&production, "https://app.matrix-os.com").is_ok());
        // The owner signs in on the approval page, so a reply may only ever
        // point at the platform this node talks to, never another site.
        assert!(validate_start(&production, BASE).is_err());
        assert!(validate_start(&production, "https://app.matrix-os.com.evil.example").is_err());
        let local = StartResponse {
            verification_uri: format!("{BASE}/connect"),
            qr_uri: format!("{BASE}?s=h"),
            ..response()
        };
        assert!(validate_start(&local, BASE).is_ok());
    }

    #[test]
    fn unsafe_start_replies_are_refused() {
        let device_code = "a".repeat(43);
        let cases = [
            StartResponse { device_code: "short".into(), ..response() },
            StartResponse { user_code: "K7M4-\u{1b}[2J".into(), ..response() },
            StartResponse { verification_uri: "http://evil.example/connect".into(), ..response() },
            StartResponse { verification_uri: format!("{BASE}.evil.example/connect"), ..response() },
            StartResponse { verification_uri: format!("{BASE}0/connect"), ..response() },
            StartResponse { qr_uri: "javascript:alert(1)".into(), ..response() },
            StartResponse { qr_uri: format!("{BASE}/\u{1b}]0;x"), ..response() },
            StartResponse { qr_uri: format!("{BASE}/?d={device_code}"), ..response() },
            StartResponse { qr_uri: format!("{BASE}/{}", "x".repeat(600)), ..response() },
            StartResponse { verification_uri: "https://phish.example/connect".into(), ..response() },
            StartResponse { qr_uri: format!("{BASE}/connect?d=%61%61%61"), ..response() },
            StartResponse { expires_in: 0, ..response() },
        ];
        for (index, bad) in cases.iter().enumerate() {
            assert!(validate_start(bad, BASE).is_err(), "case {index} should be refused");
        }
    }

    #[test]
    fn poll_replies_decode_by_status() {
        let parse = |text: &str| serde_json::from_str::<PollResponse>(text);
        assert_eq!(parse(r#"{"status":"pending"}"#).unwrap(), PollResponse::Pending);
        assert_eq!(parse(r#"{"status":"slow_down"}"#).unwrap(), PollResponse::SlowDown);
        assert_eq!(parse(r#"{"status":"expired"}"#).unwrap(), PollResponse::Expired);
        assert_eq!(parse(r#"{"status":"denied"}"#).unwrap(), PollResponse::Denied);
        let ready = parse(
            r#"{"status":"ready","nodeId":"0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77","ownerId":"user_1","displayName":"pi","revision":2}"#,
        )
        .unwrap();
        assert!(matches!(ready, PollResponse::Ready(ReadyNode { revision: 2, .. })));
        assert!(parse(r#"{"status":"ready"}"#).is_err());
        assert!(parse(r#"{"status":"surprise"}"#).is_err());
    }

    #[test]
    fn ready_nodes_are_validated() {
        let good = ReadyNode {
            node_id: "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77".into(),
            owner_id: "user_1".into(),
            display_name: "pi".into(),
            revision: 1,
            tailscale_login_server: Some("https://net.matrix-os.com".into()),
        };
        assert!(validate_ready(&good).is_ok());
        assert!(validate_ready(&ReadyNode { node_id: "x".into(), ..good.clone() }).is_err());
        assert!(validate_ready(&ReadyNode { owner_id: "a\nb".into(), ..good.clone() }).is_err());
        assert!(validate_ready(&ReadyNode { display_name: "\u{7}".into(), ..good.clone() }).is_err());
        // The network address is checked like everything else the platform sends.
        for bad in
            ["http://net.example", "https://net.example/path", "https://net.example --flag", "net.example"]
        {
            let node = ReadyNode { tailscale_login_server: Some(bad.into()), ..good.clone() };
            assert!(validate_ready(&node).is_err(), "{bad}");
        }
        assert!(validate_ready(&ReadyNode { tailscale_login_server: None, ..good }).is_ok());
    }

    #[test]
    fn the_start_request_has_the_documented_shape() {
        let host = HostReport {
            hostname: "pi".into(),
            os: "linux",
            arch: "armv7",
            ram_bytes: 1,
            disk_free_bytes: 2,
            uid: 1000,
            agent_version: "0.1.0",
            wsl: false,
        };
        let request = StartRequest {
            public_key: "k".repeat(43),
            host: &host,
            footprint: "lightweight",
            transport: Transport::Tailscale,
            pair_code: None,
            network_mode: None,
        };
        assert_eq!(
            serde_json::to_value(&request).unwrap(),
            serde_json::json!({
                "publicKey": "k".repeat(43),
                "host": {
                    "hostname": "pi", "os": "linux", "arch": "armv7", "ramBytes": 1, "diskFreeBytes": 2,
                    "uid": 1000, "agentVersion": "0.1.0", "wsl": false
                },
                "footprint": "lightweight",
                "transport": "tailscale"
            })
        );
    }

    #[test]
    fn the_start_request_matches_the_shared_fixture() {
        let host = HostReport {
            hostname: "old-thinkpad".into(),
            os: "linux",
            arch: "x86_64",
            ram_bytes: 8_201_940_992,
            disk_free_bytes: 120_034_123_776,
            uid: 1000,
            agent_version: "0.1.0",
            wsl: false,
        };
        let request = StartRequest {
            public_key: "6oW7m3Yw1Qx0b2n4c6d8e0f2g4h6i8j0k2l4m6n8o0A".into(),
            host: &host,
            footprint: "lightweight",
            transport: Transport::Ssh,
            pair_code: Some("K7M4-P9Q2".into()),
            network_mode: None,
        };
        crate::fixtures::check("enroll-start-request.json", &serde_json::to_value(&request).unwrap());
        // Asking for Matrix's network adds exactly one field.
        let managed = StartRequest { network_mode: Some(MATRIX_NETWORK_MODE), ..request };
        let mut expected = crate::fixtures::read("enroll-start-request.json");
        expected["networkMode"] = "matrix_headscale".into();
        assert_eq!(serde_json::to_value(&managed).unwrap(), expected);
    }

    #[test]
    fn platform_replies_in_the_shared_fixtures_are_accepted() {
        let start: StartResponse =
            serde_json::from_value(crate::fixtures::read("enroll-start-response.json")).unwrap();
        validate_start(&start, "https://app.matrix-os.com").unwrap();
        let polls = crate::fixtures::read("enroll-poll-responses.json");
        let parsed: Vec<PollResponse> = serde_json::from_value(polls).unwrap();
        assert_eq!(parsed.len(), 6);
        assert_eq!(
            &parsed[..4],
            [PollResponse::Pending, PollResponse::SlowDown, PollResponse::Expired, PollResponse::Denied]
        );
        let PollResponse::Ready(node) = &parsed[4] else { panic!("the fifth fixture is the ready reply") };
        validate_ready(node).unwrap();
        assert_eq!(node.tailscale_login_server, None);
        // The same reply from a platform that offers its own network.
        let PollResponse::Ready(offered) = &parsed[5] else { panic!("the last fixture is a ready reply") };
        validate_ready(offered).unwrap();
        assert_eq!(offered.tailscale_login_server.as_deref(), Some("https://net.matrix-os.com"));
    }

    #[test]
    fn qr_renders_blocks_with_a_quiet_zone() {
        let qr = render_qr("https://app.matrix-os.com/connect?s=handle").unwrap();
        assert!(qr.lines().count() > 10);
        assert!(qr.contains('█') || qr.contains('▀') || qr.contains('▄'));
    }
}
