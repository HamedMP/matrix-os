//! The full-computer binding: what this machine is to Matrix as a computer
//! that runs Chats itself, and the answers the node gives about it
//! (`matrix-node computer`, and the local socket in `server`).
//!

pub mod bundle;
pub mod keep;
pub mod launch;
pub(crate) mod profile;
pub mod runtime;
pub mod server;
pub mod uds_http;

pub(crate) use profile::{disable, enable};

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::host::HostRecord;
use crate::node::NodeRecord;
use crate::paths::NodePaths;

/// The envelope version every answer carries.
pub const ENVELOPE: u64 = 1;
/// A request line may be this long, newline excluded.
pub const MAX_REQUEST_BYTES: usize = 4096;
const MAX_EPOCH_FILE_BYTES: u64 = 4096;
/// The largest integer every JSON reader keeps exact.
const MAX_EPOCH: u64 = (1 << 53) - 1;

/// Where the runtime on this machine stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Approved as a full computer; no runtime is running.
    Off,
    Starting,
    Ready,
    Draining,
    Failing,
    /// An administrator's device policy forbids remote access here.
    BlockedByPolicy,
    NotPaired,
    /// Paired, but Matrix has not made this machine a full computer.
    NoSlot,
}

/// What a client binds to. Any change of machine, owner, revision, slot or
/// connection epoch is a new binding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Binding {
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<u64>,
    /// Issued by the platform, passed on unchanged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_slot: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_epoch: Option<u64>,
    /// The number of this binding on this machine. It never repeats.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection_epoch: Option<u64>,
}

/// How the connection epoch is obtained for an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Epoch {
    /// Report the number only if this exact binding already has one.
    /// Writes nothing: a command that only asks must not change anything.
    Peek,
    /// Give a binding that has no number its number. Only the running node
    /// does this.
    Settle,
}

/// What the number belongs to. A different value of any field is another binding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Numbered {
    epoch: u64,
    machine_id: String,
    owner_id: String,
    revision: u64,
    runtime_slot: String,
    host_epoch: u64,
}

fn epoch_file(paths: &NodePaths) -> PathBuf {
    paths.state_dir.join("computer-epoch.json")
}

/// The highest number ever given out here, kept apart from the record so
/// that losing or damaging one of the two files cannot bring a number back.
fn high_water_file(paths: &NodePaths) -> PathBuf {
    paths.state_dir.join("computer-epoch.high")
}

fn epoch_lock_file(paths: &NodePaths) -> PathBuf {
    paths.state_dir.join("computer-epoch.lock")
}

/// What one of the two epoch files holds.
enum Kept<T> {
    Absent,
    /// There, but not something this node wrote whole. Nothing is counted
    /// on from it.
    Damaged,
    Whole(T),
}

fn read_kept<T>(path: &std::path::Path, parse: impl Fn(&[u8]) -> Option<T>) -> Kept<T> {
    match fsutil::read_private_file(path, MAX_EPOCH_FILE_BYTES) {
        Ok(None) => Kept::Absent,
        Ok(Some(bytes)) => parse(&bytes).map_or(Kept::Damaged, Kept::Whole),
        Err(_) => Kept::Damaged,
    }
}

fn is_epoch(epoch: u64) -> bool {
    (1..=MAX_EPOCH).contains(&epoch)
}

fn read_numbered(paths: &NodePaths) -> Kept<Numbered> {
    read_kept(&epoch_file(paths), |bytes| {
        serde_json::from_slice::<Numbered>(bytes).ok().filter(|record| is_epoch(record.epoch))
    })
}

fn read_high_water(paths: &NodePaths) -> Kept<u64> {
    read_kept(&high_water_file(paths), |bytes| {
        std::str::from_utf8(bytes).ok()?.trim().parse::<u64>().ok().filter(|high| is_epoch(*high))
    })
}

fn unix_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(1, |elapsed| elapsed.as_secs().max(1))
}

fn same_binding(found: &Numbered, wanted: &Numbered) -> bool {
    Numbered { epoch: 0, ..found.clone() } == Numbered { epoch: 0, ..wanted.clone() }
}

/// The number for `wanted` (whose own `epoch` is ignored), giving it one
/// if it has none.
///
/// A new binding gets one more than the highest number known from the
/// record and the high-water file. A damaged file is never counted on
/// from: the binding then stays without a number, and so without a
/// session, until the owner removes the damaged file. Only when both
/// files are absent does the count start, at the current Unix time in
/// seconds, far above anything a count that moves once per change reaches.
/// (If every file is deleted and the clock is set back, a number could
/// repeat; nothing kept on this machine can rule that out.)
fn settle(paths: &NodePaths, wanted: &Numbered, new_launch: bool) -> Result<u64> {
    fsutil::ensure_private_dir(&paths.state_dir)?;
    let lock = epoch_lock_file(paths);
    let _held = fsutil::flock_wait(&lock, std::time::Duration::from_secs(5))?
        .ok_or_else(|| Error::local(format!("{} is held by another process.", lock.display())))?;
    let damaged = |path: PathBuf| {
        Error::local(format!(
            "{} is damaged, so this computer's binding cannot be numbered. Remove that file to start a new count.",
            path.display()
        ))
    };
    let record = match read_numbered(paths) {
        Kept::Damaged => return Err(damaged(epoch_file(paths))),
        Kept::Absent => None,
        Kept::Whole(record) => Some(record),
    };
    let high = match read_high_water(paths) {
        Kept::Damaged => return Err(damaged(high_water_file(paths))),
        Kept::Absent => None,
        Kept::Whole(high) => Some(high),
    };
    if let Some(found) = record.as_ref().filter(|found| {
        !new_launch && same_binding(found, wanted) && high.is_none_or(|high| high <= found.epoch)
    }) {
        return Ok(found.epoch);
    }
    let epoch = match record.map(|record| record.epoch).max(high) {
        Some(highest) => highest + 1,
        None => unix_seconds(),
    };
    if !is_epoch(epoch) {
        return Err(Error::local("This computer's binding numbers are used up."));
    }
    // The high-water mark first: if the record is then not written, the
    // number is spent, never given twice.
    fsutil::write_private_atomic(&high_water_file(paths), format!("{epoch}\n").as_bytes())?;
    let record = Numbered { epoch, ..wanted.clone() };
    let mut bytes = serde_json::to_vec_pretty(&record)
        .map_err(|err| Error::local(format!("Could not encode the computer binding: {err}")))?;
    bytes.push(b'\n');
    fsutil::write_private_atomic(&epoch_file(paths), &bytes)?;
    Ok(epoch)
}

fn peek(paths: &NodePaths, wanted: &Numbered) -> Option<u64> {
    match (read_numbered(paths), read_high_water(paths)) {
        (Kept::Whole(found), Kept::Whole(high)) if same_binding(&found, wanted) && high <= found.epoch => {
            Some(found.epoch)
        }
        (Kept::Whole(found), Kept::Absent) if same_binding(&found, wanted) => Some(found.epoch),
        _ => None,
    }
}

fn new_launch_epoch(paths: &NodePaths, binding: &Binding) -> Result<u64> {
    let numbered = || {
        Some(Numbered {
            epoch: 0,
            machine_id: binding.machine_id.clone()?,
            owner_id: binding.owner_id.clone()?,
            revision: binding.revision?,
            runtime_slot: binding.runtime_slot.clone()?,
            host_epoch: binding.host_epoch?,
        })
    };
    let wanted = numbered().ok_or_else(|| Error::local("The computer binding is incomplete."))?;
    settle(paths, &wanted, true)
}

/// What this machine is as a full computer, read from disk now.
pub fn status(paths: &NodePaths, env: EnvLookup<'_>, epoch: Epoch) -> Binding {
    // A damaged pairing record is reported by `matrix-node status`; here
    // it is a machine that cannot be bound to.
    let Some(node) = NodeRecord::load(paths).ok().flatten() else {
        return Binding {
            state: State::NotPaired,
            machine_id: None,
            owner_id: None,
            revision: None,
            runtime_slot: None,
            host_epoch: None,
            connection_epoch: None,
        };
    };
    let grant = HostRecord::load(paths).grant;
    let blocked = crate::policy::load(env).check(crate::policy::Action::RemoteAccess).is_err();
    let connection_epoch = grant.as_ref().and_then(|grant| {
        let wanted = Numbered {
            epoch: 0,
            machine_id: node.node_id.clone(),
            owner_id: node.owner_id.clone(),
            revision: node.revision,
            runtime_slot: grant.runtime_slot.clone(),
            host_epoch: grant.host_epoch,
        };
        match epoch {
            Epoch::Peek => peek(paths, &wanted),
            // A binding that has its number is only read: nothing is
            // locked or written unless the binding changed. Without a
            // number there is no session to ask for; the binding is
            // still reported.
            Epoch::Settle => peek(paths, &wanted).or_else(|| settle(paths, &wanted, false).ok()),
        }
    });
    Binding {
        state: match (blocked, &grant) {
            (true, _) => State::BlockedByPolicy,
            (false, None) => State::NoSlot,
            (false, Some(_)) => State::Off,
        },
        machine_id: Some(node.node_id),
        owner_id: Some(node.owner_id),
        revision: Some(node.revision),
        runtime_slot: grant.as_ref().map(|grant| grant.runtime_slot.clone()),
        host_epoch: grant.map(|grant| grant.host_epoch),
        connection_epoch,
    }
}

/// One answer line, and whether the connection ends after it.
#[derive(Debug, PartialEq)]
pub struct Answer {
    pub body: Value,
    pub close: bool,
}

fn refusal(error: &str, close: bool) -> Answer {
    Answer { body: json!({"v": ENVELOPE, "ok": false, "error": error}), close }
}

fn with_envelope(binding: &Binding, ok: bool) -> Value {
    let mut body = serde_json::to_value(binding).unwrap_or_else(|_| json!({}));
    if let Some(fields) = body.as_object_mut() {
        fields.insert("v".into(), json!(ENVELOPE));
        fields.insert("ok".into(), json!(ok));
    }
    body
}

/// Answers one request line against the live binding.
pub fn answer(line: &[u8], live: &Binding) -> Answer {
    if line.len() > MAX_REQUEST_BYTES {
        return refusal("bad_request", true);
    }
    let request = match serde_json::from_slice::<Value>(line) {
        Ok(Value::Object(request)) => request,
        _ => return refusal("bad_request", true),
    };
    if request.get("v").and_then(Value::as_u64) != Some(ENVELOPE) {
        return refusal("bad_request", false);
    }
    match request.get("op").and_then(Value::as_str) {
        Some("status") => Answer { body: with_envelope(live, true), close: false },
        Some("session") => session(request.get("expect"), live),
        _ => refusal("bad_request", false),
    }
}

/// A session is only ever for the binding the caller names, as it is now.
fn session(expect: Option<&Value>, live: &Binding) -> Answer {
    let text = |name: &str| expect.and_then(|expect| expect.get(name)).and_then(Value::as_str);
    let (Some(owner), Some(machine), Some(slot), Some(epoch)) = (
        text("ownerId"),
        text("machineId"),
        text("runtimeSlot"),
        expect.and_then(|expect| expect.get("connectionEpoch")).and_then(Value::as_u64),
    ) else {
        return refusal("bad_request", false);
    };
    let same = live.owner_id.as_deref() == Some(owner)
        && live.machine_id.as_deref() == Some(machine)
        && live.runtime_slot.as_deref() == Some(slot)
        && live.connection_epoch == Some(epoch);
    if !same {
        return Answer {
            body: json!({"v": ENVELOPE, "ok": false, "error": "binding_changed",
                         "binding": serde_json::to_value(live).unwrap_or_else(|_| json!({}))}),
            close: false,
        };
    }
    // The private gateway's supervisor credential is reserved for its own
    // bootstrap and lifecycle requests.
    Answer {
        body: json!({"v": ENVELOPE, "ok": false, "error": "not_ready", "state": live.state}),
        close: false,
    }
}

/// `matrix-node computer [--json]`.
pub fn command(
    paths: &NodePaths,
    env: EnvLookup<'_>,
    json: bool,
    out: &mut dyn std::io::Write,
) -> Result<()> {
    let binding = server::read_status(paths).unwrap_or_else(|| status(paths, env, Epoch::Peek));
    if json {
        let mut text = serde_json::to_string_pretty(&binding)
            .map_err(|err| Error::local(format!("Could not encode the computer status: {err}")))?;
        text.push('\n');
        return crate::cli::print(out, &text);
    }
    let text = match binding.state {
        State::NotPaired => "This machine is not paired. Run `matrix-node pair` first.\n".to_string(),
        State::NoSlot => "This machine is paired, but it is not a full Matrix computer. Ask for that with \
                          `matrix-node host request`, then approve it in Matrix.\n"
            .to_string(),
        State::BlockedByPolicy => {
            let reason = crate::policy::load(env)
                .check(crate::policy::Action::RemoteAccess)
                .err()
                .map_or_else(String::new, |blocked| format!(" {blocked}"));
            format!("This machine cannot run as a full Matrix computer.{reason}\n")
        }
        State::Off => "The computer runtime is off. Run `matrix-node computer on` to enable it.\n".to_string(),
        State::Starting => "The computer runtime is starting.\n".to_string(),
        State::Ready => "The computer runtime is ready.\n".to_string(),
        State::Draining => "The computer runtime is draining and will stop.\n".to_string(),
        State::Failing => "The computer runtime failed to start. Check the node log, then retry with `matrix-node computer on`.\n".to_string(),
    };
    crate::cli::print(out, &text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::testing::env_of;

    const NODE: &str = "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77";

    fn paths(root: &std::path::Path) -> NodePaths {
        use std::os::unix::fs::PermissionsExt;
        // Whatever the umask made of it, the test's own directory is closed.
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700)).unwrap();
        NodePaths { config_dir: root.join("c"), state_dir: root.join("s"), bin_dir: root.join("b") }
    }

    fn pair(paths: &NodePaths, revision: u64) {
        NodeRecord {
            node_id: NODE.into(),
            owner_id: "user_2abcDEF".into(),
            display_name: "old-thinkpad".into(),
            revision,
            platform_url: "https://app.matrix-os.com".into(),
            paired_at: "2026-12-09T10:00:00Z".into(),
            tailscale_login_server: None,
        }
        .save(paths)
        .unwrap();
    }

    fn grant(paths: &NodePaths, slot: &str, host_epoch: u64) {
        let record = json!({"requested": true, "nodeId": NODE,
                            "grant": {"runtimeSlot": slot, "hostEpoch": host_epoch}});
        fsutil::write_private_atomic(&paths.config_dir.join("host.json"), record.to_string().as_bytes())
            .unwrap();
    }

    fn live(paths: &NodePaths) -> Binding {
        status(paths, &env_of(&[]), Epoch::Settle)
    }

    #[test]
    fn the_state_follows_pairing_approval_and_policy() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        assert_eq!(live(&paths).state, State::NotPaired);
        assert!(!paths.state_dir.exists(), "nothing is numbered for a machine with no binding");

        pair(&paths, 1);
        let unapproved = live(&paths);
        assert_eq!(unapproved.state, State::NoSlot);
        assert_eq!((unapproved.runtime_slot, unapproved.connection_epoch), (None, None));

        grant(&paths, "owned-3fa91c07", 3);
        let approved = live(&paths);
        assert_eq!(approved.state, State::Off);
        assert_eq!(approved.runtime_slot.as_deref(), Some("owned-3fa91c07"));
        assert_eq!(approved.host_epoch, Some(3));
        assert!(approved.connection_epoch.is_some());

        let policy = root.path().join("policy.json");
        std::fs::write(&policy, r#"{"version":1,"allowRemoteAccess":false}"#).unwrap();
        let env = env_of(&[("MATRIX_NODE_DEVICE_POLICY_FILE", policy.to_str().unwrap())]);
        assert_eq!(status(&paths, &env, Epoch::Peek).state, State::BlockedByPolicy);
    }

    #[test]
    fn a_binding_keeps_its_number_and_every_change_gets_a_higher_one() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        pair(&paths, 1);
        grant(&paths, "owned-3fa91c07", 3);
        assert_eq!(
            status(&paths, &env_of(&[]), Epoch::Peek).connection_epoch,
            None,
            "asking numbers nothing"
        );

        let first = live(&paths).connection_epoch.unwrap();
        assert_eq!(live(&paths).connection_epoch, Some(first));
        assert_eq!(status(&paths, &env_of(&[]), Epoch::Peek).connection_epoch, Some(first));

        // The platform withdrew and issued again.
        grant(&paths, "owned-3fa91c07", 4);
        assert_eq!(status(&paths, &env_of(&[]), Epoch::Peek).connection_epoch, None);
        let second = live(&paths).connection_epoch.unwrap();
        assert_eq!(second, first + 1);

        // Another slot, then a new pairing revision.
        grant(&paths, "owned-00000001", 4);
        let third = live(&paths).connection_epoch.unwrap();
        pair(&paths, 2);
        let fourth = live(&paths).connection_epoch.unwrap();
        assert_eq!((third, fourth), (second + 1, second + 2));

        // Going back to an earlier binding is still a new number.
        grant(&paths, "owned-3fa91c07", 4);
        assert_eq!(live(&paths).connection_epoch, Some(fourth + 1));
    }

    #[test]
    fn a_damaged_number_is_never_counted_on_from_and_a_lost_one_never_comes_back() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        pair(&paths, 1);
        grant(&paths, "owned-3fa91c07", 3);
        let first = live(&paths).connection_epoch.unwrap();
        assert!(first > 1_700_000_000, "a first count starts at the clock: {first}");
        grant(&paths, "owned-3fa91c07", 4);
        let second = live(&paths).connection_epoch.unwrap();
        assert_eq!(second, first + 1);

        // The record is lost and the machine is back on the earlier
        // binding: it must not get that binding's old number again.
        std::fs::remove_file(epoch_file(&paths)).unwrap();
        grant(&paths, "owned-3fa91c07", 3);
        assert_eq!(live(&paths).connection_epoch, Some(second + 1));

        // The high-water mark is lost instead: the record still counts.
        std::fs::remove_file(high_water_file(&paths)).unwrap();
        grant(&paths, "owned-3fa91c07", 4);
        assert_eq!(live(&paths).connection_epoch, Some(second + 2));

        // A damaged file gives no number at all, whichever file it is.
        let record = std::fs::read(epoch_file(&paths)).unwrap();
        for damage in ["{half", r#"{"epoch":0}"#, r#"{"epoch":1e400}"#, ""] {
            std::fs::write(epoch_file(&paths), damage).unwrap();
            grant(&paths, "owned-3fa91c07", 5);
            assert_eq!(live(&paths).connection_epoch, None, "record {damage:?}");
            assert_eq!(live(&paths).state, State::Off, "the binding itself is still reported");
        }
        std::fs::write(epoch_file(&paths), &record).unwrap();
        for damage in ["x", "0", "-1", "99999999999999999999"] {
            std::fs::write(high_water_file(&paths), damage).unwrap();
            assert_eq!(live(&paths).connection_epoch, None, "high-water {damage:?}");
        }

        // At the last number there is no next one, not the same one again.
        std::fs::write(high_water_file(&paths), MAX_EPOCH.to_string()).unwrap();
        assert_eq!(live(&paths).connection_epoch, None);
        std::fs::write(high_water_file(&paths), (MAX_EPOCH - 1).to_string()).unwrap();
        assert_eq!(live(&paths).connection_epoch, Some(MAX_EPOCH));
    }

    #[test]
    fn a_numbered_binding_is_answered_without_the_lock() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        pair(&paths, 1);
        grant(&paths, "owned-3fa91c07", 3);
        let first = live(&paths).connection_epoch.unwrap();
        // Someone holds the lock for good: an unchanged binding is still answered at once.
        let _held = fsutil::try_flock(&epoch_lock_file(&paths)).unwrap().expect("lock");
        let started = std::time::Instant::now();
        assert_eq!(live(&paths).connection_epoch, Some(first));
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }

    fn bound() -> Binding {
        Binding {
            state: State::Off,
            machine_id: Some(NODE.into()),
            owner_id: Some("user_2abcDEF".into()),
            revision: Some(1),
            runtime_slot: Some("owned-3fa91c07".into()),
            host_epoch: Some(3),
            connection_epoch: Some(42),
        }
    }

    fn expect(epoch: u64) -> Value {
        json!({"ownerId": "user_2abcDEF", "machineId": NODE, "runtimeSlot": "owned-3fa91c07",
               "connectionEpoch": epoch})
    }

    #[test]
    fn status_answers_with_the_binding_in_the_envelope() {
        let reply = answer(br#"{"v":1,"op":"status"}"#, &bound());
        assert!(!reply.close);
        assert_eq!(
            reply.body,
            json!({"v": 1, "ok": true, "state": "off", "machineId": NODE, "ownerId": "user_2abcDEF",
                   "revision": 1, "runtimeSlot": "owned-3fa91c07", "hostEpoch": 3, "connectionEpoch": 42})
        );
    }

    #[test]
    fn a_session_is_refused_for_any_other_binding_and_while_nothing_runs() {
        let ask = |expect: Value| {
            answer(json!({"v": 1, "op": "session", "expect": expect}).to_string().as_bytes(), &bound())
        };
        assert_eq!(ask(expect(42)).body, json!({"v": 1, "ok": false, "error": "not_ready", "state": "off"}));

        let mut other_owner = expect(42);
        other_owner["ownerId"] = json!("user_someoneElse");
        let mut other_machine = expect(42);
        other_machine["machineId"] = json!("11111111-2222-4333-8444-555555555555");
        let mut other_slot = expect(42);
        other_slot["runtimeSlot"] = json!("owned-00000001");
        for changed in [other_owner, other_machine, other_slot, expect(41), expect(43)] {
            let reply = ask(changed.clone());
            assert_eq!(reply.body["error"], json!("binding_changed"), "{changed}");
            assert_eq!(reply.body["binding"]["connectionEpoch"], json!(42));
            assert!(reply.body.get("token").is_none());
            assert!(!reply.close);
        }

        // Every field is required and typed.
        for field in ["ownerId", "machineId", "runtimeSlot", "connectionEpoch"] {
            let mut missing = expect(42);
            missing.as_object_mut().unwrap().remove(field);
            assert_eq!(ask(missing).body["error"], json!("bad_request"), "{field}");
        }
        let mut mistyped = expect(42);
        mistyped["connectionEpoch"] = json!("42");
        assert_eq!(ask(mistyped).body["error"], json!("bad_request"));
        assert_eq!(answer(br#"{"v":1,"op":"session"}"#, &bound()).body["error"], json!("bad_request"));
    }

    #[test]
    fn what_is_not_a_small_json_object_ends_the_connection() {
        for line in [&b"hello"[..], b"[1]", b"\"status\"", b"", b"{\"v\":1,\"op\":\"status\""] {
            let reply = answer(line, &bound());
            assert_eq!(reply, refusal("bad_request", true), "{:?}", String::from_utf8_lossy(line));
        }
        let long = format!("{{\"v\":1,\"op\":\"status\",\"pad\":\"{}\"}}", "x".repeat(MAX_REQUEST_BYTES));
        assert_eq!(answer(long.as_bytes(), &bound()), refusal("bad_request", true));

        // A well-formed request the node does not know keeps the connection.
        for line in
            [&br#"{"op":"status"}"#[..], br#"{"v":2,"op":"status"}"#, br#"{"v":1,"op":"reboot"}"#, b"{}"]
        {
            assert_eq!(answer(line, &bound()), refusal("bad_request", false));
        }
    }
}
