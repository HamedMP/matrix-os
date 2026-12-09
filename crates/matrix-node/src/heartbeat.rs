//! The signed heartbeat that carries liveness and the CJ-1 capacity report
//! to the platform (`POST /api/compute-nodes/heartbeat`, spec 2798 §5.2),
//! and the pacing rules around it.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::capacity::CapacityReport;
use crate::error::{Error, Result};
use crate::http::{Method, PlatformClient};
use crate::identity::Identity;
use crate::node::NodeRecord;
use crate::reach::Reach;
use crate::validate;

pub const HEARTBEAT_PATH: &str = "/api/compute-nodes/heartbeat";
/// The platform's limit is 16 KiB; stay under it with room for headers.
pub const MAX_BODY_BYTES: usize = 15 * 1024;

pub const ACTIVE_INTERVAL: Duration = Duration::from_secs(15);
pub const IDLE_INTERVAL: Duration = Duration::from_secs(60);
const RATE_LIMIT_FLOOR: Duration = Duration::from_secs(30);
const MAX_BACKOFF: Duration = Duration::from_secs(300);
/// The platform accepts one heartbeat per node every 10 s, so no retry,
/// however urgent, is scheduled sooner than that.
pub const MIN_GAP: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatBody<'a> {
    pub agent_version: &'static str,
    pub uptime_sec: u64,
    pub capacity: &'a CapacityReport,
    pub reach: &'a Reach,
    /// Set when the smallest agent footprints were dropped to fit the limit.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub agent_footprints_truncated: bool,
    /// Present once the owner approved this machine as a full host: the
    /// identity the platform issued, reported back so it can see that the
    /// machine it approved is the one that is running.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<&'a crate::host::HostReport>,
    /// "Ubuntu 24.04": what the owner would call this system.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_label: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_type: Option<crate::machine::MachineType>,
    /// The herdr-core this node keeps running, while it is running.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engine_version: Option<&'a str>,
}

/// What a heartbeat may carry beside liveness, capacity and reach. Every
/// part is optional, and a platform that does not know one ignores it.
#[derive(Debug, Clone, Copy, Default)]
pub struct Extras<'a> {
    /// The full-host identity, for a machine that holds a grant.
    pub host: Option<&'a crate::host::HostReport>,
    pub os_label: Option<&'a str>,
    pub machine_type: Option<crate::machine::MachineType>,
    pub engine_version: Option<&'a str>,
}

/// What the platform said, reduced to what the node acts on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Ok {
        display_name: Option<String>,
        /// The platform took back this machine's full-host grant.
        host_withdrawn: bool,
    },
    /// Our clock is too far from the platform's; retry with this offset.
    ClockSkew {
        server_time_ms: u64,
    },
    /// The owner removed this machine. Stop for good.
    Revoked,
    RateLimited,
    /// Unreachable, or an error worth retrying. Carries a short code.
    Failed(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OkReply {
    status: Option<String>,
    display_name: Option<String>,
    host: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ErrorReply {
    error: Option<String>,
    server_time_ms: Option<u64>,
}

/// Serializes the body, dropping the smallest agent footprints (largest
/// first is what placement needs) until it fits [`MAX_BODY_BYTES`].
pub fn encode_body(uptime_sec: u64, capacity: &CapacityReport, reach: &Reach) -> Result<Vec<u8>> {
    encode_body_with(uptime_sec, capacity, reach, &Extras::default())
}

/// The same, with the optional parts a running node adds.
pub fn encode_body_with(
    uptime_sec: u64,
    capacity: &CapacityReport,
    reach: &Reach,
    extras: &Extras<'_>,
) -> Result<Vec<u8>> {
    let encode = |capacity: &CapacityReport, truncated: bool| {
        serde_json::to_vec(&HeartbeatBody {
            agent_version: crate::VERSION,
            uptime_sec,
            capacity,
            reach,
            agent_footprints_truncated: truncated,
            host: extras.host,
            os_label: extras.os_label,
            machine_type: extras.machine_type,
            // Only a plain version string: the platform refuses anything else.
            engine_version: extras.engine_version.filter(|version| is_version(version)),
        })
        .map_err(|err| Error::local(format!("Could not encode the heartbeat: {err}")))
    };
    let bytes = encode(capacity, false)?;
    if bytes.len() <= MAX_BODY_BYTES {
        return Ok(bytes);
    }
    let mut trimmed = capacity.clone();
    trimmed
        .agent_footprints
        .sort_by(|a, b| b.rss_bytes.cmp(&a.rss_bytes).then_with(|| a.node_id.cmp(&b.node_id)));
    loop {
        let keep = trimmed.agent_footprints.len() / 2;
        trimmed.agent_footprints.truncate(keep);
        let bytes = encode(&trimmed, true)?;
        if bytes.len() <= MAX_BODY_BYTES || keep == 0 {
            return Ok(bytes);
        }
    }
}

fn is_version(text: &str) -> bool {
    (1..=64).contains(&text.len())
        && text.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'+' | b'-'))
}

/// Sends one signed heartbeat. Never returns `Err` for anything the platform
/// or the network did: those are `Outcome`s the caller paces around.
pub fn send(
    client: &PlatformClient,
    identity: &Identity,
    node: &NodeRecord,
    body: &[u8],
    timestamp_ms: u64,
) -> Result<Outcome> {
    let signed = identity.sign_request(
        &node.signing_context(),
        Method::Post.as_str(),
        HEARTBEAT_PATH,
        body,
        timestamp_ms,
    )?;
    let headers = [
        ("x-matrix-node-id", node.node_id.clone()),
        ("x-matrix-node-timestamp", signed.timestamp_ms.to_string()),
        ("x-matrix-node-nonce", signed.nonce),
        ("x-matrix-node-signature", signed.signature),
    ];
    let reply = match client.send(Method::Post, HEARTBEAT_PATH, Some(body), &headers) {
        Ok(reply) => reply,
        Err(err) if err.is_network() => return Ok(Outcome::Failed("network".to_string())),
        Err(err) => return Err(err),
    };
    Ok(match reply.status {
        // Only the platform's own `{"status":"ok"}` counts as delivered: a
        // proxy's or captive portal's 200 page must not read as healthy.
        200..=299 => match reply.json::<OkReply>().ok() {
            Some(ok) if ok.status.as_deref() == Some("ok") => Outcome::Ok {
                host_withdrawn: ok.host.as_deref() == Some("withdrawn"),
                display_name: ok.display_name.filter(|name| validate::is_display_text(name, 64)),
            },
            _ => Outcome::Failed("bad_reply".to_string()),
        },
        // Stopping for good needs the platform to say so in words. A bare
        // 404 can be a route mid-rollout and is retried like any failure.
        401 | 403 | 404 | 410 => match reply.json::<ErrorReply>().ok() {
            Some(ErrorReply { error: Some(code), .. }) if code == "revoked" => Outcome::Revoked,
            Some(ErrorReply { error: Some(code), server_time_ms: Some(server_time_ms) })
                if code == "clock_skew" =>
            {
                Outcome::ClockSkew { server_time_ms }
            }
            _ => Outcome::Failed(format!("http_{}", reply.status)),
        },
        429 => Outcome::RateLimited,
        status => Outcome::Failed(format!("http_{status}")),
    })
}

/// Decides how long to wait before the next heartbeat. Failures back off
/// exponentially with jitter so a fleet that lost the platform together
/// does not come back in one wave.
#[derive(Debug, Default)]
pub struct Schedule {
    failures: u32,
    clock_retried: bool,
}

impl Schedule {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn failures(&self) -> u32 {
        self.failures
    }

    /// `active`: agents are running here. `jitter` is uniform in `[0, 1)`.
    pub fn next_delay(&mut self, outcome: &Outcome, active: bool, jitter: f64) -> Duration {
        match outcome {
            Outcome::Ok { .. } => {
                self.failures = 0;
                self.clock_retried = false;
                if active {
                    ACTIVE_INTERVAL
                } else {
                    IDLE_INTERVAL
                }
            }
            // One quick retry with the corrected clock; if the platform still
            // objects, treat it like any other failure.
            Outcome::ClockSkew { .. } if !self.clock_retried => {
                self.clock_retried = true;
                MIN_GAP
            }
            Outcome::ClockSkew { .. } | Outcome::Failed(_) => self.backoff(jitter, MIN_GAP),
            // A first 429 is usually just the per-node 10 s limit (a node
            // restarted right after its predecessor reported): wait that
            // out. Only a repeated one earns the long floor.
            Outcome::RateLimited if self.failures == 0 => self.backoff(jitter, MIN_GAP),
            Outcome::RateLimited => self.backoff(jitter, RATE_LIMIT_FLOOR),
            // The caller stops on `Revoked`; this only keeps the type total.
            Outcome::Revoked => MAX_BACKOFF,
        }
    }

    fn backoff(&mut self, jitter: f64, floor: Duration) -> Duration {
        self.failures = self.failures.saturating_add(1);
        let exponent = self.failures.saturating_sub(1).min(8);
        let cap = (ACTIVE_INTERVAL * 2u32.pow(exponent)).min(MAX_BACKOFF);
        // "Equal jitter": half fixed, half random.
        let half = cap / 2;
        (half + half.mul_f64(jitter.clamp(0.0, 1.0))).max(floor)
    }
}

/// A uniform value in `[0, 1)` from the system random source. Falls back to
/// no jitter if that source fails: pacing must never stop the node.
pub fn random_jitter() -> f64 {
    getrandom::u32().map_or(0.0, |value| f64::from(value) / (f64::from(u32::MAX) + 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capacity::testing::{sample, Scripted};
    use crate::capacity::{AgentFootprint, Monitor};

    fn report(footprints: usize) -> CapacityReport {
        let mut s = sample();
        s.agent_footprints = (0..footprints)
            .map(|i| AgentFootprint {
                node_id: format!("node-{i:04}-{}", "x".repeat(40)),
                rss_bytes: i as u64,
            })
            .collect();
        Monitor::new(Box::new(Scripted(vec![s])), "x86_64").tick(0, std::time::UNIX_EPOCH).unwrap()
    }

    fn reach() -> Reach {
        Reach { user: Some("pi".into()), ssh: None, tailscale: None }
    }

    #[test]
    fn the_body_matches_the_shared_fixture() {
        use crate::capacity::{AgentFootprint, Power, PressureReading};
        use crate::reach::{HostKey, SshReach, TailscaleReach};
        let mut s = sample();
        s.pressure = PressureReading::LinuxPsi { some_avg10: 12.5, full_avg10: 2.25 };
        s.power = Power { on_ac: false, battery_pct: Some(81), lid_inhibit_active: false };
        s.agent_footprints = vec![
            AgentFootprint { node_id: "node_01HZX8K2".into(), rss_bytes: 1_610_612_736 },
            AgentFootprint { node_id: "node_01HZX8K3".into(), rss_bytes: 805_306_368 },
        ];
        let wall = std::time::UNIX_EPOCH + Duration::from_millis(1_796_752_805_123);
        let capacity = Monitor::new(Box::new(Scripted(vec![s])), "x86_64").tick(0, wall).unwrap();
        let reach = Reach {
            user: Some("hamed".into()),
            ssh: Some(SshReach {
                listening: true,
                host_keys: vec![HostKey {
                    algorithm: "ssh-ed25519".into(),
                    fingerprint: "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8".into(),
                }],
            }),
            tailscale: Some(TailscaleReach {
                online: true,
                ips: vec!["100.101.102.103".into()],
                dns_name: Some("old-thinkpad.tail1234.ts.net".into()),
            }),
        };
        let body: serde_json::Value =
            serde_json::from_slice(&encode_body(3600, &capacity, &reach).unwrap()).unwrap();
        crate::fixtures::check("heartbeat-request.json", &body);
    }

    #[test]
    fn platform_replies_in_the_shared_fixture_are_understood() {
        let replies = crate::fixtures::read("heartbeat-responses.json");
        let ok: Vec<OkReply> = serde_json::from_value(replies["ok"].clone()).unwrap();
        assert_eq!(ok[0].display_name, None);
        assert_eq!(ok[1].display_name.as_deref(), Some("study-laptop"));
        let errors: Vec<ErrorReply> = serde_json::from_value(replies["errors"].clone()).unwrap();
        assert_eq!(errors[0].error.as_deref(), Some("revoked"));
        assert_eq!(errors[1].error.as_deref(), Some("clock_skew"));
        assert_eq!(errors[1].server_time_ms, Some(1_796_752_805_123));
    }

    #[test]
    fn body_has_the_documented_top_level_shape() {
        let body: serde_json::Value =
            serde_json::from_slice(&encode_body(42, &report(1), &reach()).unwrap()).unwrap();
        let object = body.as_object().unwrap();
        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, vec!["agentVersion", "capacity", "reach", "uptimeSec"]);
        assert_eq!(body["agentVersion"], crate::VERSION);
        assert_eq!(body["uptimeSec"], 42);
        assert_eq!(body["capacity"]["agentFootprints"][0]["rssBytes"], 0);
        assert_eq!(body["reach"]["user"], "pi");
    }

    #[test]
    fn a_running_node_describes_the_machine_and_its_engine() {
        use crate::machine::MachineType;
        let extras = Extras {
            os_label: Some("Ubuntu 24.04"),
            machine_type: Some(MachineType::Laptop),
            engine_version: Some("0.1.23"),
            ..Extras::default()
        };
        let body: serde_json::Value =
            serde_json::from_slice(&encode_body_with(42, &report(1), &reach(), &extras).unwrap()).unwrap();
        assert_eq!(body["osLabel"], "Ubuntu 24.04");
        assert_eq!(body["machineType"], "laptop");
        assert_eq!(body["engineVersion"], "0.1.23");
        assert!(body.get("host").is_none());
        crate::fixtures::check("heartbeat-request-described.json", &body);
    }

    #[test]
    fn an_engine_version_the_platform_would_refuse_is_left_out() {
        for bad in ["", "0.1.23 (dirty)", "v\n1", &"9".repeat(65)] {
            let extras = Extras { engine_version: Some(bad), ..Extras::default() };
            let body: serde_json::Value =
                serde_json::from_slice(&encode_body_with(1, &report(1), &reach(), &extras).unwrap()).unwrap();
            assert!(body.get("engineVersion").is_none(), "{bad:?}");
        }
    }

    #[test]
    fn an_oversized_body_keeps_the_largest_agents_and_says_so() {
        let bytes = encode_body(1, &report(1000), &reach()).unwrap();
        assert!(bytes.len() <= MAX_BODY_BYTES, "{} bytes", bytes.len());
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["agentFootprintsTruncated"], true);
        let kept = body["capacity"]["agentFootprints"].as_array().unwrap();
        assert!(!kept.is_empty() && kept.len() < 1000);
        assert_eq!(kept[0]["rssBytes"], 999, "the largest footprint is kept first");
        let smallest_kept = kept.iter().map(|f| f["rssBytes"].as_u64().unwrap()).min().unwrap();
        assert_eq!(smallest_kept as usize, 1000 - kept.len(), "only the smallest were dropped");
    }

    #[test]
    fn steady_state_follows_the_spec_intervals() {
        let mut schedule = Schedule::new();
        let ok = Outcome::Ok { display_name: None, host_withdrawn: false };
        assert_eq!(schedule.next_delay(&ok, true, 0.9), Duration::from_secs(15));
        assert_eq!(schedule.next_delay(&ok, false, 0.9), Duration::from_secs(60));
    }

    #[test]
    fn failures_back_off_exponentially_to_five_minutes_and_reset_on_success() {
        let mut schedule = Schedule::new();
        let failed = Outcome::Failed("network".into());
        let no_jitter: Vec<u64> =
            (0..8).map(|_| schedule.next_delay(&failed, true, 0.0).as_millis() as u64).collect();
        // The first step would be 7.5 s; the platform's rate limit lifts it to 10 s.
        assert_eq!(no_jitter, vec![10_000, 15_000, 30_000, 60_000, 120_000, 150_000, 150_000, 150_000]);
        assert_eq!(schedule.failures(), 8);
        assert_eq!(
            schedule.next_delay(&Outcome::Ok { display_name: None, host_withdrawn: false }, true, 0.0),
            ACTIVE_INTERVAL
        );
        assert_eq!(schedule.failures(), 0);
        assert_eq!(schedule.next_delay(&failed, true, 0.0), Duration::from_secs(10));
    }

    #[test]
    fn jitter_spreads_each_step_between_half_and_the_full_cap() {
        let failed = Outcome::Failed("network".into());
        for (jitter, expected_ms) in [(0.0, 10_000), (0.5, 11_250), (0.999, 14_992)] {
            let mut schedule = Schedule::new();
            assert_eq!(schedule.next_delay(&failed, true, jitter).as_millis(), expected_ms);
        }
        let mut schedule = Schedule::new();
        for _ in 0..20 {
            let delay = schedule.next_delay(&failed, true, 2.0);
            assert!(delay <= MAX_BACKOFF, "{delay:?}");
        }
    }

    #[test]
    fn rate_limits_wait_at_least_thirty_seconds() {
        let mut schedule = Schedule::new();
        // The first is the ordinary 10 s per-node limit; repeats wait 30 s or more.
        assert_eq!(schedule.next_delay(&Outcome::RateLimited, true, 0.0), Duration::from_secs(10));
        assert_eq!(schedule.next_delay(&Outcome::RateLimited, true, 0.0), Duration::from_secs(30));
        assert_eq!(schedule.next_delay(&Outcome::RateLimited, true, 1.0), Duration::from_secs(60));
    }

    #[test]
    fn clock_skew_gets_one_fast_retry_then_backs_off() {
        let mut schedule = Schedule::new();
        let skew = Outcome::ClockSkew { server_time_ms: 1 };
        assert_eq!(schedule.next_delay(&skew, true, 0.0), MIN_GAP);
        assert_eq!(schedule.next_delay(&skew, true, 0.0), Duration::from_secs(10));
        schedule.next_delay(&Outcome::Ok { display_name: None, host_withdrawn: false }, true, 0.0);
        assert_eq!(schedule.next_delay(&skew, true, 0.0), MIN_GAP);
    }

    #[test]
    fn jitter_source_stays_in_range() {
        for _ in 0..100 {
            let value = random_jitter();
            assert!((0.0..1.0).contains(&value), "{value}");
        }
    }
}
