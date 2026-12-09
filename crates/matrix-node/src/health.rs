//! `matrix-node health`: the five readiness checks from spec 2798 §3.3
//! step 4, run on the machine itself. Each one says in plain words what is
//! wrong and what to do about it.

use std::time::{Duration, Instant};

use serde::Serialize;

use crate::capacity::Power;
use crate::daemon::{Phase, RunState};
use crate::node::NodeRecord;
use crate::reach::Reach;

/// A heartbeat this recent means capacity reports are flowing. The state
/// file is refreshed every five minutes while healthy, so allow a little more.
const FRESH_HEARTBEAT_MS: u64 = 6 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProbeStatus {
    Pass,
    Warn,
    Fail,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub id: &'static str,
    pub status: ProbeStatus,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    /// False when any check failed. Warnings do not fail the report.
    pub ok: bool,
    pub probes: Vec<Probe>,
}

/// Everything the checks look at, gathered by the caller so the verdicts
/// themselves are pure and testable.
pub struct Facts<'a> {
    pub node: Option<&'a NodeRecord>,
    pub identity_ok: bool,
    pub running: bool,
    pub state: Option<&'a RunState>,
    pub reach: &'a Reach,
    /// `Ok(elapsed)` if the platform answered, `Err(reason)` if not.
    pub platform: Result<Duration, String>,
    /// `None` when this machine's capacity could not be sampled.
    pub power: Option<&'a Power>,
    pub now_unix_ms: u64,
}

pub fn evaluate(facts: &Facts<'_>) -> HealthReport {
    let probes = vec![transport(facts), identity(facts), service(facts), capacity(facts), power(facts)];
    HealthReport { ok: probes.iter().all(|probe| probe.status != ProbeStatus::Fail), probes }
}

fn probe(id: &'static str, status: ProbeStatus, detail: impl Into<String>) -> Probe {
    Probe { id, status, detail: detail.into() }
}

fn transport(facts: &Facts<'_>) -> Probe {
    let elapsed = match &facts.platform {
        Ok(elapsed) => elapsed,
        Err(reason) => {
            return probe(
                "transport",
                ProbeStatus::Fail,
                format!("Can't reach Matrix from this machine ({reason}). Check its internet connection."),
            );
        }
    };
    let way_in = match (&facts.reach.tailscale, &facts.reach.ssh) {
        (Some(tailscale), _) if tailscale.online => "Tailscale is connected",
        (_, Some(ssh)) if ssh.listening => "SSH is accepting connections",
        _ => {
            return probe(
                "transport",
                ProbeStatus::Warn,
                "Matrix is reachable, but nothing can reach this machine back: Tailscale is off and SSH is not \
                 listening. Start Tailscale (`tailscale up`) or enable SSH so sessions can open here.",
            );
        }
    };
    probe("transport", ProbeStatus::Pass, format!("Matrix answered in {} ms; {way_in}.", elapsed.as_millis()))
}

fn identity(facts: &Facts<'_>) -> Probe {
    match (facts.node, facts.identity_ok) {
        (None, _) => probe("identity", ProbeStatus::Fail, "Not paired. Run `matrix-node pair`."),
        (Some(_), false) => probe(
            "identity",
            ProbeStatus::Fail,
            "This machine's key is missing or unreadable. Run `matrix-node disconnect --yes --local`, then pair again.",
        ),
        (Some(node), true) => probe(
            "identity",
            ProbeStatus::Pass,
            format!("Paired as \"{}\", running as an ordinary user.", node.display_name),
        ),
    }
}

fn service(facts: &Facts<'_>) -> Probe {
    if facts.running {
        return probe("service", ProbeStatus::Pass, "matrix-node is running.");
    }
    match facts.state.map(|state| state.phase) {
        Some(Phase::Revoked) => probe(
            "service",
            ProbeStatus::Fail,
            "This machine was removed from your Matrix, so matrix-node stopped. \
             Run `matrix-node disconnect --yes --local`, then `matrix-node pair` to add it again.",
        ),
        _ => probe(
            "service",
            ProbeStatus::Fail,
            "matrix-node is not running. Start it with `matrix-node run`.",
        ),
    }
}

fn capacity(facts: &Facts<'_>) -> Probe {
    let Some(state) = facts.state.filter(|_| facts.running) else {
        return probe("capacity", ProbeStatus::Fail, "No capacity reports: matrix-node is not running.");
    };
    let fresh =
        state.last_ok_unix_ms.is_some_and(|at| facts.now_unix_ms.saturating_sub(at) <= FRESH_HEARTBEAT_MS);
    match (&state.last_error, fresh) {
        (None, true) => probe("capacity", ProbeStatus::Pass, "Capacity reports are reaching Matrix."),
        (Some(code), true) => probe(
            "capacity",
            ProbeStatus::Warn,
            format!("The last report did not get through ({code}); matrix-node is retrying."),
        ),
        (error, false) => probe(
            "capacity",
            ProbeStatus::Fail,
            format!(
                "No capacity report has reached Matrix recently ({}). matrix-node keeps retrying.",
                error.as_deref().unwrap_or("none sent yet")
            ),
        ),
    }
}

fn power(facts: &Facts<'_>) -> Probe {
    let Some(power) = facts.power else {
        return probe(
            "power",
            ProbeStatus::Warn,
            "This machine's memory and power could not be read, so capacity is not being reported.",
        );
    };
    match (power.on_ac, power.battery_pct) {
        (true, _) => probe("power", ProbeStatus::Pass, "Plugged in."),
        (false, pct) => probe(
            "power",
            ProbeStatus::Warn,
            format!(
                "On battery{}. If this machine sleeps, queued jobs are held until it wakes; nothing is lost.",
                pct.map(|pct| format!(" ({pct}%)")).unwrap_or_default()
            ),
        ),
    }
}

pub fn render(report: &HealthReport) -> String {
    let mut text = String::new();
    for probe in &report.probes {
        let mark = match probe.status {
            ProbeStatus::Pass => "ok  ",
            ProbeStatus::Warn => "warn",
            ProbeStatus::Fail => "FAIL",
        };
        text.push_str(&format!("{mark}  {:<9} {}\n", probe.id, probe.detail));
    }
    text.push_str(if report.ok {
        "\nThis machine is ready.\n"
    } else {
        "\nThis machine is not ready yet.\n"
    });
    text
}

/// `matrix-node health`: gathers the facts from this machine, prints the
/// verdicts, and fails (exit 1) when any check failed.
pub fn command(
    ctx: &crate::cli::Context<'_, '_>,
    json: bool,
    stdout: &mut dyn std::io::Write,
) -> crate::error::Result<()> {
    use crate::error::Error;
    use crate::http::PlatformClient;

    let node = NodeRecord::load(&ctx.paths)?;
    let identity_ok = matches!(crate::identity::Identity::load(&ctx.paths), Ok(Some(_)));
    let running = crate::daemon::is_running(&ctx.paths)?;
    let state = RunState::read(&ctx.paths)?;
    let reach = crate::reach::collect(&ctx.paths, ctx.env);
    let base = node.as_ref().map_or(ctx.config.platform_url.as_str(), |node| node.platform_url.as_str());
    let client = PlatformClient::new(base);
    // Any HTTP answer, whatever its status or size, proves the platform is
    // reachable: only the response headers are waited for.
    let started = Instant::now();
    let platform =
        if client.answers("/") { Ok(started.elapsed()) } else { Err(format!("no answer from {base}")) };
    // A machine whose capacity cannot be read still gets its other checks.
    let power =
        crate::capacity::system_sampler(&ctx.paths.config_dir).sample().map(|sample| sample.power).ok();
    let report = evaluate(&Facts {
        node: node.as_ref(),
        identity_ok,
        running,
        state: state.as_ref(),
        reach: &reach,
        platform,
        power: power.as_ref(),
        now_unix_ms: crate::daemon::unix_ms(std::time::SystemTime::now()),
    });
    let text = if json {
        let mut text = serde_json::to_string_pretty(&report)
            .map_err(|err| Error::local(format!("Could not encode the health report: {err}")))?;
        text.push('\n');
        text
    } else {
        render(&report)
    };
    crate::cli::print(stdout, &text)?;
    if report.ok {
        Ok(())
    } else {
        let failed: Vec<&str> = report
            .probes
            .iter()
            .filter(|probe| probe.status == ProbeStatus::Fail)
            .map(|probe| probe.id)
            .collect();
        Err(Error::local(format!("Health checks failed: {}.", failed.join(", "))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capacity::pressure::PressureLevel;
    use crate::reach::{SshReach, TailscaleReach};

    const NOW: u64 = 1_796_752_805_123;

    fn node() -> NodeRecord {
        NodeRecord {
            node_id: "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77".into(),
            owner_id: "user_1".into(),
            display_name: "old-thinkpad".into(),
            revision: 1,
            platform_url: "https://app.matrix-os.com".into(),
            paired_at: "2026-12-08T18:00:05.123Z".into(),
            tailscale_login_server: None,
        }
    }

    fn state() -> RunState {
        RunState {
            phase: Phase::Running,
            pid: 1,
            version: "0.1.0".into(),
            started_at: "t".into(),
            last_ok_at: Some("t".into()),
            last_ok_unix_ms: Some(NOW - 30_000),
            consecutive_failures: 0,
            last_error: None,
            pressure_level: Some(PressureLevel::Ok),
            reachable: true,
        }
    }

    fn ssh_reach() -> Reach {
        Reach { user: None, ssh: Some(SshReach { listening: true, host_keys: vec![] }), tailscale: None }
    }

    const AC: Power = Power { on_ac: true, battery_pct: None, lid_inhibit_active: false };

    fn statuses(report: &HealthReport) -> Vec<(&'static str, ProbeStatus)> {
        report.probes.iter().map(|probe| (probe.id, probe.status)).collect()
    }

    #[test]
    fn a_healthy_paired_running_machine_passes_all_five() {
        let (node, state, reach) = (node(), state(), ssh_reach());
        let report = evaluate(&Facts {
            node: Some(&node),
            identity_ok: true,
            running: true,
            state: Some(&state),
            reach: &reach,
            platform: Ok(Duration::from_millis(42)),
            power: Some(&AC),
            now_unix_ms: NOW,
        });
        assert!(report.ok);
        assert_eq!(
            statuses(&report),
            vec![
                ("transport", ProbeStatus::Pass),
                ("identity", ProbeStatus::Pass),
                ("service", ProbeStatus::Pass),
                ("capacity", ProbeStatus::Pass),
                ("power", ProbeStatus::Pass),
            ]
        );
        let text = render(&report);
        assert!(text.contains("Matrix answered in 42 ms; SSH is accepting connections."), "{text}");
        assert!(text.ends_with("This machine is ready.\n"), "{text}");
    }

    #[test]
    fn a_fresh_unpaired_machine_fails_with_the_next_step() {
        let reach = Reach { user: None, ssh: None, tailscale: None };
        let report = evaluate(&Facts {
            node: None,
            identity_ok: false,
            running: false,
            state: None,
            reach: &reach,
            platform: Err("the connection was refused".into()),
            power: Some(&AC),
            now_unix_ms: NOW,
        });
        assert!(!report.ok);
        let text = render(&report);
        assert!(text.contains("Can't reach Matrix"), "{text}");
        assert!(text.contains("Run `matrix-node pair`"), "{text}");
        assert!(text.contains("Start it with `matrix-node run`"), "{text}");
        assert!(text.ends_with("This machine is not ready yet.\n"), "{text}");
    }

    #[test]
    fn behind_nat_with_no_way_in_is_a_warning_with_the_fix() {
        let (node, state) = (node(), state());
        let reach = Reach {
            user: None,
            ssh: Some(SshReach { listening: false, host_keys: vec![] }),
            tailscale: Some(TailscaleReach { online: false, ips: vec![], dns_name: None }),
        };
        let report = evaluate(&Facts {
            node: Some(&node),
            identity_ok: true,
            running: true,
            state: Some(&state),
            reach: &reach,
            platform: Ok(Duration::from_millis(5)),
            power: Some(&AC),
            now_unix_ms: NOW,
        });
        assert!(report.ok, "a warning does not fail the report");
        assert_eq!(report.probes[0].status, ProbeStatus::Warn);
        assert!(report.probes[0].detail.contains("tailscale up"), "{}", report.probes[0].detail);
    }

    #[test]
    fn tailscale_online_counts_as_a_way_in() {
        let (node, state) = (node(), state());
        let reach = Reach {
            user: None,
            ssh: None,
            tailscale: Some(TailscaleReach { online: true, ips: vec![], dns_name: None }),
        };
        let report = evaluate(&Facts {
            node: Some(&node),
            identity_ok: true,
            running: true,
            state: Some(&state),
            reach: &reach,
            platform: Ok(Duration::from_millis(5)),
            power: Some(&AC),
            now_unix_ms: NOW,
        });
        assert!(report.probes[0].detail.contains("Tailscale is connected"));
    }

    #[test]
    fn capacity_distinguishes_retrying_from_stale_from_never() {
        let (node, reach) = (node(), ssh_reach());
        let check = |state: &RunState| {
            evaluate(&Facts {
                node: Some(&node),
                identity_ok: true,
                running: true,
                state: Some(state),
                reach: &reach,
                platform: Ok(Duration::from_millis(5)),
                power: Some(&AC),
                now_unix_ms: NOW,
            })
            .probes[3]
                .clone()
        };
        let retrying = RunState { last_error: Some("http_503".into()), consecutive_failures: 1, ..state() };
        assert_eq!(check(&retrying).status, ProbeStatus::Warn);
        assert!(check(&retrying).detail.contains("http_503"));
        let stale = RunState {
            last_ok_unix_ms: Some(NOW - 7 * 60 * 1000),
            last_error: Some("network".into()),
            ..state()
        };
        assert_eq!(check(&stale).status, ProbeStatus::Fail);
        let never = RunState { last_ok_unix_ms: None, last_ok_at: None, ..state() };
        assert_eq!(check(&never).status, ProbeStatus::Fail);
        assert!(check(&never).detail.contains("none sent yet"));
    }

    #[test]
    fn a_revoked_node_is_told_how_to_come_back() {
        let (node, reach) = (node(), ssh_reach());
        let revoked = RunState { phase: Phase::Revoked, ..state() };
        let report = evaluate(&Facts {
            node: Some(&node),
            identity_ok: true,
            running: false,
            state: Some(&revoked),
            reach: &reach,
            platform: Ok(Duration::from_millis(5)),
            power: Some(&AC),
            now_unix_ms: NOW,
        });
        assert!(!report.ok);
        assert!(report.probes[2].detail.contains("was removed from your Matrix"));
        assert_eq!(report.probes[3].status, ProbeStatus::Fail, "a stopped node streams nothing");
    }

    #[test]
    fn a_machine_whose_capacity_cannot_be_read_still_gets_every_other_check() {
        let (node, state, reach) = (node(), state(), ssh_reach());
        let report = evaluate(&Facts {
            node: Some(&node),
            identity_ok: true,
            running: true,
            state: Some(&state),
            reach: &reach,
            platform: Ok(Duration::from_millis(5)),
            power: None,
            now_unix_ms: NOW,
        });
        assert_eq!(report.probes.len(), 5);
        assert_eq!(report.probes[4].status, ProbeStatus::Warn);
        assert!(report.probes[4].detail.contains("could not be read"), "{}", report.probes[4].detail);
        assert!(report.probes[..4].iter().all(|probe| probe.status == ProbeStatus::Pass));
    }

    #[test]
    fn battery_is_a_warning_that_says_nothing_is_lost() {
        let (node, state, reach) = (node(), state(), ssh_reach());
        let battery = Power { on_ac: false, battery_pct: Some(81), lid_inhibit_active: false };
        let report = evaluate(&Facts {
            node: Some(&node),
            identity_ok: true,
            running: true,
            state: Some(&state),
            reach: &reach,
            platform: Ok(Duration::from_millis(5)),
            power: Some(&battery),
            now_unix_ms: NOW,
        });
        assert!(report.ok);
        assert_eq!(report.probes[4].status, ProbeStatus::Warn);
        assert!(
            report.probes[4].detail.contains("(81%)") && report.probes[4].detail.contains("nothing is lost")
        );
    }

    #[test]
    fn a_missing_key_on_a_paired_machine_fails_identity() {
        let (node, state, reach) = (node(), state(), ssh_reach());
        let report = evaluate(&Facts {
            node: Some(&node),
            identity_ok: false,
            running: true,
            state: Some(&state),
            reach: &reach,
            platform: Ok(Duration::from_millis(5)),
            power: Some(&AC),
            now_unix_ms: NOW,
        });
        assert_eq!(report.probes[1].status, ProbeStatus::Fail);
        assert!(report.probes[1].detail.contains("disconnect --yes --local"));
    }
}
