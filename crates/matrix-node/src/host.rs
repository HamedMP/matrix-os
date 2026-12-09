//! Becoming a full Matrix computer: the identity side (spec 2798 §3.4.1).
//!
//! A paired node can ask to be a full host. Asking grants nothing. The
//! owner approves in Matrix, and only then does the platform issue a
//! runtime slot and bind it to this machine. The node collects that grant
//! with a signed request, keeps it beside its pairing, and reports it in
//! every signed heartbeat, so the platform can see that the machine it
//! approved is the machine that is running.
//!
//! This module handles the identity only. It downloads and starts nothing.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::cli::Context;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::http::{Method, PlatformClient, Reply};
use crate::identity::Identity;
use crate::node::NodeRecord;
use crate::paths::NodePaths;
use crate::policy::{self, Action};

pub const REQUEST_PATH: &str = "/api/compute-nodes/host/request";
pub const GRANT_PATH: &str = "/api/compute-nodes/host/grant";
const MAX_RECORD_BYTES: u64 = 4 * 1024;
/// The running node asks about a pending or held grant this often, counted
/// in its once-a-minute chores: every five minutes.
const POLL_EVERY_TICKS: u32 = 5;

/// What this machine holds about being a full host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HostRecord {
    /// The owner asked, on this machine, for it to become a full host.
    pub requested: bool,
    /// What the platform issued once the owner approved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grant: Option<Grant>,
    /// The pairing this record belongs to. A record left from another
    /// pairing says nothing about this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
}

/// The platform's bounds on a host epoch.
const MAX_HOST_EPOCH: u64 = 2_147_483_647;

fn is_host_epoch(epoch: u64) -> bool {
    (1..=MAX_HOST_EPOCH).contains(&epoch)
}

/// The identity the platform bound to this machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    /// Issued by the platform: `owned-` and eight hex digits. Never made up here.
    pub runtime_slot: String,
    /// Goes up whenever the platform withdraws and re-issues.
    pub host_epoch: u64,
}

impl HostRecord {
    fn file(paths: &NodePaths) -> PathBuf {
        paths.config_dir.join("host.json")
    }

    /// A missing or unreadable record reads as "never asked". So does one
    /// this user did not write, one other accounts can write to, and one
    /// that belongs to another pairing than the current one.
    pub fn load(paths: &NodePaths) -> HostRecord {
        let paired = NodeRecord::load(paths).ok().flatten().map(|node| node.node_id);
        // Someone who can move this directory, or one above it, aside
        // can put this user's own record back after a withdrawal. Where
        // that is possible nothing held is believed.
        if !storage_is_safe(paths) {
            return HostRecord::default();
        }
        read_own_file(&HostRecord::file(paths))
            .and_then(|bytes| serde_json::from_slice::<HostRecord>(&bytes).ok())
            .filter(|record| {
                record.grant.as_ref().is_none_or(|grant| {
                    is_runtime_slot(&grant.runtime_slot) && is_host_epoch(grant.host_epoch)
                })
            })
            .filter(|record| record.node_id.is_none() || record.node_id == paired)
            .unwrap_or_default()
    }

    fn save(&mut self, paths: &NodePaths) -> Result<()> {
        self.node_id = NodeRecord::load(paths)?.map(|node| node.node_id);
        fsutil::ensure_private_dir(&paths.config_dir)?;
        if !storage_is_safe(paths) {
            return Err(unsafe_storage(paths));
        }
        let mut bytes = serde_json::to_vec_pretty(self)
            .map_err(|err| Error::local(format!("Could not encode the host record: {err}")))?;
        bytes.push(b'\n');
        fsutil::write_private_atomic(&HostRecord::file(paths), &bytes)
    }

    pub fn remove(paths: &NodePaths) -> Result<()> {
        fsutil::remove_file_if_exists(&HostRecord::file(paths))
    }
}

/// True when no other account can replace the directory the record lives
/// in, or any directory on the way to it.
fn storage_is_safe(paths: &NodePaths) -> bool {
    fsutil::dir_is_unreplaceable(&paths.config_dir, crate::privilege::current_uid())
}

fn unsafe_storage(paths: &NodePaths) -> Error {
    Error::local(format!(
        "{} or a directory above it can be changed by other accounts on this machine, so matrix-node will \
         not keep a full-computer approval there. Remove group and other write access from those \
         directories (for example `chmod go-w` on each), then try again.",
        paths.config_dir.display()
    ))
}

/// Reads the record only if it is a small regular file of this user's that
/// nobody else may write to. Checked on the open file, so what is checked
/// is what is read. Another account that can create files in the
/// directory (an access rule on macOS) cannot plant a record this way.
fn read_own_file(path: &std::path::Path) -> Option<Vec<u8>> {
    use std::io::Read;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    let ours = meta.is_file()
        && meta.uid() == crate::privilege::current_uid()
        && meta.mode() & 0o022 == 0
        && meta.len() <= MAX_RECORD_BYTES;
    if !ours {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_RECORD_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_RECORD_BYTES).then_some(bytes)
}

/// Drops the grant this machine holds, but only if it is still `sent`: the
/// one a heartbeat reported and the platform answered about. A request the
/// owner made since then is not that grant's to take down.
pub fn drop_grant_if_still(paths: &NodePaths, sent: &HostReport) -> Result<bool> {
    let held = report(paths);
    if held.as_ref() != Some(sent) {
        return Ok(false);
    }
    HostRecord::remove(paths)?;
    Ok(true)
}

/// `owned-` followed by exactly eight lowercase hex digits (spec 2707).
pub fn is_runtime_slot(slot: &str) -> bool {
    slot.strip_prefix("owned-").is_some_and(|hex| {
        hex.len() == 8 && hex.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

/// What the node says about itself as a host in each signed heartbeat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostReport {
    pub runtime_slot: String,
    pub host_epoch: u64,
    pub state: HostState,
}

/// `Granted` says only that this machine holds the identity. It does not
/// say a gateway is running: the node reports `Ready` only for something
/// it has checked itself, and it checks nothing yet. A grant-only report
/// carries no connection epoch, because there is no gateway connection to
/// number; the platform accepts exactly this shape for `granted` and
/// requires the epoch for every operational state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostState {
    Granted,
}

/// The heartbeat's `host` field, when this machine holds a grant.
pub fn report(paths: &NodePaths) -> Option<HostReport> {
    HostRecord::load(paths).grant.map(|grant| HostReport {
        runtime_slot: grant.runtime_slot,
        host_epoch: grant.host_epoch,
        state: HostState::Granted,
    })
}

/// One signed POST from this node to the platform it paired with.
fn signed_post(paths: &NodePaths, path: &str, body: &[u8]) -> Result<(NodeRecord, Reply)> {
    let node = NodeRecord::load(paths)?
        .ok_or_else(|| Error::local("Pair this machine first with `matrix-node pair`."))?;
    let identity = Identity::load(paths)?.ok_or_else(|| {
        Error::local(
            "This machine's key is missing. Run `matrix-node disconnect --yes --local`, then pair again.",
        )
    })?;
    let client = PlatformClient::new(&node.platform_url);
    let send = |timestamp_ms: u64| -> Result<Reply> {
        let signed = identity.sign_request(
            &node.signing_context(),
            Method::Post.as_str(),
            path,
            body,
            timestamp_ms,
        )?;
        let headers = [
            ("content-type", "application/json".to_string()),
            ("x-matrix-node-id", node.node_id.clone()),
            ("x-matrix-node-timestamp", signed.timestamp_ms.to_string()),
            ("x-matrix-node-nonce", signed.nonce),
            ("x-matrix-node-signature", signed.signature),
        ];
        client.send(Method::Post, path, Some(body), &headers)
    };
    let mut reply = send(crate::pairing::now_ms())?;
    // A machine with a wrong clock is told the platform's time once.
    if let Some(server_time_ms) =
        crate::pairing::auth_error(&reply).filter(|(code, _)| code == "clock_skew").and_then(|(_, at)| at)
    {
        reply = send(server_time_ms)?;
    }
    Ok((node, reply))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrantReply {
    status: String,
    /// Where the owner approves, on the platform this machine paired with.
    approval_path: Option<String>,
    machine_id: Option<String>,
    runtime_slot: Option<String>,
    host_epoch: Option<u64>,
}

#[derive(Deserialize)]
struct DeniedReply {
    error: Option<String>,
}

/// How asking the platform about the grant went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Collected {
    /// The owner has approved; the grant is saved.
    Granted(Grant),
    /// Asked for, not approved yet.
    Pending,
    /// A grant this machine held was withdrawn. It is dropped.
    Denied,
    /// The platform could not be asked, or answered something unusable.
    /// What is saved stays as it is.
    Unknown(String),
}

/// Reads a grant out of a reply. A grant counts only if it names this very
/// machine and carries a well-formed slot.
fn read_grant(node: &NodeRecord, reply: &Reply) -> Option<Collected> {
    let body: GrantReply = reply.json().ok()?;
    match body.status.as_str() {
        "pending" => Some(Collected::Pending),
        "granted" => {
            let slot = body.runtime_slot.filter(|slot| is_runtime_slot(slot))?;
            let epoch = body.host_epoch.filter(|epoch| is_host_epoch(*epoch))?;
            (body.machine_id.as_deref() == Some(node.node_id.as_str()))
                .then_some(Collected::Granted(Grant { runtime_slot: slot, host_epoch: epoch }))
        }
        _ => None,
    }
}

/// Where the owner approves: a path on the platform this machine paired
/// with, and nowhere else. Anything that is not a plain local path (another
/// origin, odd characters) is not shown.
fn approval_link(node: &NodeRecord, reply: &Reply) -> Option<String> {
    let path = reply.json::<GrantReply>().ok()?.approval_path?;
    let plain = path.starts_with('/')
        && !path.starts_with("//")
        && path.len() <= 200
        && path.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"/?=&._-".contains(&byte));
    plain.then(|| format!("{}{path}", node.platform_url))
}

/// Asks the platform for this machine's grant and brings the saved record
/// in line with the answer.
pub fn collect(paths: &NodePaths) -> Result<Collected> {
    let before = HostRecord::load(paths);
    let (node, reply) = match signed_post(paths, GRANT_PATH, b"{}") {
        Ok(sent) => sent,
        Err(err) if err.is_network() => {
            return Ok(Collected::Unknown("the platform could not be reached".into()))
        }
        Err(err) => return Err(err),
    };
    let mut record = HostRecord::load(paths);
    // The answer is about what this machine held when it asked. If the
    // owner withdrew or asked again here in the meantime, it is not applied.
    if record != before {
        return Ok(Collected::Unknown("the request changed on this machine meanwhile".into()));
    }
    // Only the platform's own "denied" counts. Any other 403 (a proxy in
    // between, a signature the platform could not check) changes nothing.
    let denied = reply.status == 403
        && reply.json::<DeniedReply>().is_ok_and(|body| body.error.as_deref() == Some("denied"));
    let outcome = match reply.status {
        200 => read_grant(&node, &reply).unwrap_or_else(|| Collected::Unknown("an unusable answer".into())),
        // The platform says "denied" both before the owner has approved
        // and after a withdrawal. Which it is depends on what this machine
        // holds: with a grant it is a withdrawal; without one the owner
        // simply has not decided yet, and the request stands.
        403 if denied && record.grant.is_some() => Collected::Denied,
        403 if denied => Collected::Pending,
        status => Collected::Unknown(format!("HTTP {status}")),
    };
    match &outcome {
        Collected::Granted(grant) if record.grant.as_ref() != Some(grant) => {
            record.grant = Some(grant.clone());
            record.save(paths)?;
        }
        Collected::Denied => {
            // Withdrawn: nothing is held any longer, and the machine goes
            // back to not asking. The owner asks again to start over.
            HostRecord::remove(paths)?;
        }
        _ => {}
    }
    Ok(outcome)
}

/// The running node's part: while a request is open or a grant is held, ask
/// now and then, so an approval arrives and a withdrawal is noticed without
/// the owner doing anything on the machine.
pub struct Upkeep {
    paths: NodePaths,
    ticks: u32,
}

impl Upkeep {
    pub fn new(paths: &NodePaths) -> Upkeep {
        Upkeep { paths: paths.clone(), ticks: 0 }
    }

    /// Called about once a minute. Returns the outcome when the platform was asked.
    pub fn tick(&mut self) -> Option<Collected> {
        let due = self.ticks.is_multiple_of(POLL_EVERY_TICKS);
        self.ticks = self.ticks.wrapping_add(1);
        let record = HostRecord::load(&self.paths);
        if !due || !(record.requested || record.grant.is_some()) {
            return None;
        }
        collect(&self.paths).ok()
    }
}

/// What `matrix-node host ...` was asked to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostCommand {
    Status { json: bool },
    Request { yes: bool },
    Withdraw,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusView {
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    machine_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runtime_slot: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host_epoch: Option<u64>,
    /// Whether this machine can offer "Use my home folder" to native
    /// harnesses. Never the folders themselves.
    harness_home: HarnessHomeView,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HarnessHomeView {
    supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<crate::harness_home::Unsupported>,
}

fn status_view(paths: &NodePaths) -> Result<StatusView> {
    let node = NodeRecord::load(paths)?;
    let record = HostRecord::load(paths);
    let state = match (&node, &record.grant, record.requested) {
        (None, _, _) => "not_paired",
        (Some(_), Some(_), _) => "granted",
        (Some(_), None, true) => "requested",
        (Some(_), None, false) => "off",
    };
    let grant = record.grant.filter(|_| node.is_some());
    Ok(StatusView {
        state,
        machine_id: node.as_ref().map(|node| node.node_id.clone()),
        owner_id: node.as_ref().map(|node| node.owner_id.clone()),
        revision: node.as_ref().map(|node| node.revision),
        runtime_slot: grant.as_ref().map(|grant| grant.runtime_slot.clone()),
        host_epoch: grant.as_ref().map(|grant| grant.host_epoch),
        harness_home: match crate::harness_home::resolve(paths) {
            Ok(_) => HarnessHomeView { supported: true, reason: None },
            Err(reason) => HarnessHomeView { supported: false, reason: Some(reason) },
        },
    })
}

pub fn command(
    ctx: &Context<'_, '_>,
    command: &HostCommand,
    input: &mut dyn std::io::BufRead,
    input_is_terminal: bool,
    out: &mut dyn std::io::Write,
) -> Result<()> {
    let text = match command {
        HostCommand::Status { json } => {
            let view = status_view(&ctx.paths)?;
            if *json {
                let mut text = serde_json::to_string_pretty(&view)
                    .map_err(|err| Error::local(format!("Could not encode the host status: {err}")))?;
                text.push('\n');
                text
            } else {
                match view.state {
                    "not_paired" => "This machine is not paired. Run `matrix-node pair` first.\n".to_string(),
                    "off" => {
                        "This machine is a compute node. To make it a full Matrix computer: matrix-node host \
                              request\n"
                            .to_string()
                    }
                    "requested" => {
                        "Asked to become a full Matrix computer. Waiting for you to approve it in \
                                    Matrix.\n"
                            .to_string()
                    }
                    _ => format!(
                        "Approved as a full Matrix computer (slot {}).\n",
                        view.runtime_slot.unwrap_or_default()
                    ),
                }
            }
        }
        HostCommand::Request { yes } => {
            // A full host serves the owner's Matrix from this machine.
            policy::load(ctx.env).check(Action::RemoteAccess)?;
            let node = NodeRecord::load(&ctx.paths)?
                .ok_or_else(|| Error::local("Pair this machine first with `matrix-node pair`."))?;
            write(
                out,
                &format!(
                    "This asks Matrix to make \"{}\" a full Matrix computer: Chat, Settings and agent runs would \
                     be served from this machine.\nNothing is installed or started by asking. You approve it in \
                     Matrix, and can withdraw it there or with `matrix-node host withdraw`.\n",
                    node.display_name
                ),
            )?;
            if !yes {
                if !input_is_terminal {
                    return Err(Error::local(
                        "Nothing was changed. Run `matrix-node host request --yes` to confirm without being asked.",
                    ));
                }
                write(out, "Continue? [y/N] ")?;
                let mut answer = String::new();
                let _ = input.read_line(&mut answer);
                if !matches!(answer.trim(), "y" | "Y" | "yes" | "Yes") {
                    return write(out, "Nothing was changed.\n");
                }
            }
            // Before anything is sent: an approval that could not be kept
            // here is not asked for.
            fsutil::ensure_private_dir(&ctx.paths.config_dir)?;
            if !storage_is_safe(&ctx.paths) {
                return Err(unsafe_storage(&ctx.paths));
            }
            let (node, reply) = signed_post(&ctx.paths, REQUEST_PATH, br#"{"profile":"full"}"#)?;
            let answer = match reply.status {
                200 | 202 => read_grant(&node, &reply),
                _ => None,
            };
            let mut record = HostRecord::load(&ctx.paths);
            match answer {
                Some(Collected::Granted(grant)) => {
                    let slot = grant.runtime_slot.clone();
                    record.requested = true;
                    record.grant = Some(grant);
                    record.save(&ctx.paths)?;
                    format!("Already approved. This machine is a full Matrix computer (slot {slot}).\n")
                }
                Some(_) => {
                    record.requested = true;
                    record.save(&ctx.paths)?;
                    let place = approval_link(&node, &reply)
                        .map_or_else(|| "in Matrix under Computers".to_string(), |link| format!("at {link}"));
                    format!(
                        "Asked. Approve it {place}. This machine picks the approval up by itself within a few \
                         minutes while matrix-node is running.\n"
                    )
                }
                None if reply.status == 403 => {
                    return Err(Error::remote(
                        "Matrix did not accept the request for this machine. Check that it is still paired \
                         (`matrix-node status`).",
                    ))
                }
                None => {
                    return Err(Error::remote(format!(
                        "Matrix could not take the request right now (HTTP {}). Nothing was changed.",
                        reply.status
                    )))
                }
            }
        }
        HostCommand::Withdraw => {
            // Local first: whatever the platform says, this machine stops
            // claiming the identity.
            HostRecord::remove(&ctx.paths)?;
            // Removed all the same; but where the directory itself can be
            // swapped, a copy someone set aside could come back.
            // A directory that is gone is judged by the one it was in.
            let uid = crate::privilege::current_uid();
            let protected = if fsutil::is_real_dir(&ctx.paths.config_dir) {
                storage_is_safe(&ctx.paths)
            } else {
                ctx.paths.config_dir.parent().is_some_and(|above| fsutil::dir_is_unreplaceable(above, uid))
            };
            if !protected {
                return Err(unsafe_storage(&ctx.paths));
            }
            "This machine no longer asks to be, or acts as, a full Matrix computer. To withdraw the approval \
             itself, remove it in Matrix under Computers.\n"
                .to_string()
        }
    };
    write(out, &text)
}

fn write(out: &mut dyn std::io::Write, text: &str) -> Result<()> {
    out.write_all(text.as_bytes())
        .and_then(|()| out.flush())
        .map_err(|err| Error::local(format!("Could not write output: {err}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(root: &std::path::Path) -> NodePaths {
        use std::os::unix::fs::PermissionsExt;
        // Whatever the umask made of it, the test's own directory is closed.
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700)).unwrap();
        NodePaths { config_dir: root.join("c"), state_dir: root.join("s"), bin_dir: root.join("b") }
    }

    fn node() -> NodeRecord {
        NodeRecord {
            node_id: "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77".into(),
            owner_id: "user_2abcDEF".into(),
            display_name: "old-thinkpad".into(),
            revision: 1,
            platform_url: "https://app.matrix-os.com".into(),
            paired_at: "2026-12-09T10:00:00Z".into(),
            tailscale_login_server: None,
        }
    }

    fn reply(status: u16, body: &str) -> Reply {
        Reply { status, body: body.as_bytes().to_vec() }
    }

    #[test]
    fn a_slot_is_owned_dash_and_eight_hex_digits_and_nothing_else() {
        assert!(is_runtime_slot("owned-3fa91c07"));
        assert!(is_runtime_slot("owned-00000000"));
        for bad in [
            "",
            "owned-",
            "owned-3fa91c0",
            "owned-3fa91c070",
            "owned-3FA91C07",
            "owned-3fa91c0g",
            "owned-0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77",
            "primary",
            "owned_3fa91c07",
            " owned-3fa91c07",
        ] {
            assert!(!is_runtime_slot(bad), "{bad:?}");
        }
    }

    #[test]
    fn a_grant_counts_only_for_this_machine_and_a_well_formed_slot() {
        let node = node();
        let granted = |machine: &str, slot: &str| {
            reply(
                200,
                &format!(
                    r#"{{"status":"granted","machineId":"{machine}","runtimeSlot":"{slot}","hostEpoch":3}}"#
                ),
            )
        };
        assert_eq!(
            read_grant(&node, &granted(&node.node_id, "owned-3fa91c07")),
            Some(Collected::Granted(Grant { runtime_slot: "owned-3fa91c07".into(), host_epoch: 3 }))
        );
        // A grant for another machine, or with a slot this machine would
        // have had to make up, is not a grant.
        assert_eq!(
            read_grant(&node, &granted("11111111-2222-4333-8444-555555555555", "owned-3fa91c07")),
            None
        );
        assert_eq!(read_grant(&node, &granted(&node.node_id, "owned-0b9f3c1e-7a52-4d6f")), None);
        assert_eq!(
            read_grant(&node, &reply(200, r#"{"status":"granted","runtimeSlot":"owned-3fa91c07"}"#)),
            None
        );
        assert_eq!(read_grant(&node, &reply(200, r#"{"status":"pending"}"#)), Some(Collected::Pending));
        assert_eq!(read_grant(&node, &reply(200, r#"{"status":"sure"}"#)), None);
        assert_eq!(read_grant(&node, &reply(200, "not json")), None);
    }

    #[test]
    fn the_approval_link_stays_on_the_platform_this_machine_paired_with() {
        let node = node();
        let pending = |path: &str| reply(200, &format!(r#"{{"status":"pending","approvalPath":"{path}"}}"#));
        assert_eq!(
            approval_link(&node, &pending("/connect?host=1&node=0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77"))
                .as_deref(),
            Some("https://app.matrix-os.com/connect?host=1&node=0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77")
        );
        // Another origin, or anything that is not a plain path, is not shown.
        for bad in [
            "https://evil.example/connect",
            "//evil.example/connect",
            "connect",
            "/connect#x y",
            "/a\\u001b[31m",
        ] {
            assert_eq!(approval_link(&node, &pending(bad)), None, "{bad}");
        }
        assert_eq!(approval_link(&node, &reply(200, r#"{"status":"pending"}"#)), None);
    }

    #[test]
    fn the_record_round_trips_privately_and_a_bad_one_reads_as_never_asked() {
        use std::os::unix::fs::MetadataExt;
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert_eq!(HostRecord::load(&paths), HostRecord::default());
        assert_eq!(report(&paths), None);

        let mut record = HostRecord {
            requested: true,
            grant: Some(Grant { runtime_slot: "owned-3fa91c07".into(), host_epoch: 3 }),
            node_id: None,
        };
        record.save(&paths).unwrap();
        assert_eq!(std::fs::metadata(HostRecord::file(&paths)).unwrap().mode() & 0o777, 0o600);
        assert_eq!(HostRecord::load(&paths), record);
        assert_eq!(
            serde_json::to_value(report(&paths).unwrap()).unwrap(),
            serde_json::json!({ "runtimeSlot": "owned-3fa91c07", "hostEpoch": 3, "state": "granted" })
        );

        // A slot that is not a slot (edited by hand, or from a bug) is not reported.
        std::fs::write(
            HostRecord::file(&paths),
            r#"{"requested":true,"grant":{"runtimeSlot":"owned-everything","hostEpoch":1}}"#,
        )
        .unwrap();
        assert_eq!(HostRecord::load(&paths), HostRecord::default());
        assert_eq!(report(&paths), None);

        // Nor is an epoch the platform could not have issued.
        for epoch in ["0", "2147483648"] {
            std::fs::write(
                HostRecord::file(&paths),
                format!(
                    r#"{{"requested":true,"grant":{{"runtimeSlot":"owned-3fa91c07","hostEpoch":{epoch}}}}}"#
                ),
            )
            .unwrap();
            assert_eq!(report(&paths), None, "epoch {epoch}");
        }

        HostRecord::remove(&paths).unwrap();
        assert_eq!(HostRecord::load(&paths), HostRecord::default());
    }

    #[test]
    fn a_record_other_accounts_could_have_written_is_not_believed() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let mut record = HostRecord { requested: true, grant: None, node_id: None };
        record.save(&paths).unwrap();
        assert!(HostRecord::load(&paths).requested);
        for mode in [0o660, 0o606] {
            std::fs::set_permissions(HostRecord::file(&paths), std::fs::Permissions::from_mode(mode))
                .unwrap();
            assert_eq!(HostRecord::load(&paths), HostRecord::default(), "mode {mode:o}");
        }
        // A link to a record somewhere else is not followed.
        let elsewhere = root.path().join("elsewhere.json");
        std::fs::rename(HostRecord::file(&paths), &elsewhere).unwrap();
        std::fs::set_permissions(&elsewhere, std::fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(&elsewhere, HostRecord::file(&paths)).unwrap();
        assert_eq!(HostRecord::load(&paths), HostRecord::default());
    }

    #[test]
    fn the_gateway_gets_both_homes_only_while_the_grant_is_held() {
        use crate::harness_home::{self, gateway_env, MANAGED_HOME_ENV, NATIVE_HOME_ENV};
        use std::os::unix::fs::MetadataExt;
        let uid = crate::privilege::current_uid();
        let account = harness_home::account_home(uid);
        if uid == 0 || harness_home::checked_home(account.as_deref(), uid).is_err() {
            // This account has no home of its own to offer (a build container).
            return;
        }
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        node().save(&paths).unwrap();
        assert_eq!(gateway_env(&paths), None);
        let mut record = HostRecord {
            requested: true,
            grant: Some(Grant { runtime_slot: "owned-3fa91c07".into(), host_epoch: 3 }),
            node_id: None,
        };
        record.save(&paths).unwrap();

        let [(native_name, native), (managed_name, managed)] = gateway_env(&paths).expect("offered");
        assert_eq!((native_name, managed_name), (NATIVE_HOME_ENV, MANAGED_HOME_ENV));
        assert_eq!(native, account.unwrap().canonicalize().unwrap());
        assert_eq!(managed, paths.state_dir.join("harness-home").canonicalize().unwrap());
        for path in [&native, &managed] {
            assert!(path.is_absolute() && path.canonicalize().unwrap() == *path, "{}", path.display());
        }
        let meta = std::fs::metadata(&managed).unwrap();
        assert!(meta.is_dir() && meta.uid() == uid);
        assert_eq!(meta.mode() & 0o777, 0o700);

        // Withdrawn: the next start gets neither.
        HostRecord::remove(&paths).unwrap();
        assert_eq!(gateway_env(&paths), None);
    }

    #[test]
    fn a_grant_belongs_to_the_pairing_it_was_issued_to() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        node().save(&paths).unwrap();
        let mut record = HostRecord {
            requested: true,
            grant: Some(Grant { runtime_slot: "owned-3fa91c07".into(), host_epoch: 3 }),
            node_id: None,
        };
        record.save(&paths).unwrap();
        assert_eq!(record.node_id.as_deref(), Some(node().node_id.as_str()));
        let sent = report(&paths).expect("held");

        // A withdrawal is applied only to the grant it was about.
        let other = HostReport { host_epoch: 2, ..sent.clone() };
        assert!(!drop_grant_if_still(&paths, &other).unwrap());
        assert!(report(&paths).is_some());

        // Paired again as another machine: the old grant is not this one's.
        let mut again = node();
        again.node_id = "11111111-2222-4333-8444-555555555555".into();
        again.save(&paths).unwrap();
        assert_eq!(HostRecord::load(&paths), HostRecord::default());
        assert_eq!(report(&paths), None);
        assert_eq!(status_view(&paths).unwrap().state, "off");

        node().save(&paths).unwrap();
        assert!(drop_grant_if_still(&paths, &sent).unwrap());
        assert_eq!(report(&paths), None);
    }

    #[test]
    fn the_running_node_asks_only_when_there_is_something_to_ask_about() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let mut upkeep = Upkeep::new(&paths);
        // Never asked, nothing held: the platform is not contacted at all
        // (this machine is not even paired, so contacting would be an error).
        for _ in 0..12 {
            assert_eq!(upkeep.tick(), None);
        }
    }

    #[test]
    fn status_says_which_of_the_four_states_applies() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert_eq!(status_view(&paths).unwrap().state, "not_paired");
        node().save(&paths).unwrap();
        assert_eq!(status_view(&paths).unwrap().state, "off");
        HostRecord { requested: true, grant: None, node_id: None }.save(&paths).unwrap();
        assert_eq!(status_view(&paths).unwrap().state, "requested");
        HostRecord {
            requested: true,
            grant: Some(Grant { runtime_slot: "owned-3fa91c07".into(), host_epoch: 3 }),
            node_id: None,
        }
        .save(&paths)
        .unwrap();
        let mut view = serde_json::to_value(status_view(&paths).unwrap()).unwrap();
        // Whether this account's home qualifies depends on the machine the
        // test runs on; what is fixed is that only a yes or no is shown.
        let harness_home = view.as_object_mut().unwrap().remove("harnessHome").unwrap();
        assert!(harness_home["supported"].is_boolean());
        assert!(!harness_home.to_string().contains('/'), "{harness_home}");
        assert_eq!(
            view,
            serde_json::json!({
                "state": "granted",
                "machineId": "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77",
                "ownerId": "user_2abcDEF",
                "revision": 1,
                "runtimeSlot": "owned-3fa91c07",
                "hostEpoch": 3,
            })
        );
    }
}
