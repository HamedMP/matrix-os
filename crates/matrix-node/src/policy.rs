//! Enterprise device policy (spec 2798 §6.2).
//!
//! An administrator can switch pairing and remote access off for a whole
//! machine with a root-owned file. matrix-node runs as an ordinary user, so
//! the file only counts if that user could not have written it: owned by
//! root, in a root-owned directory, writable by nobody else and not a
//! symlink. A policy file that fails any of that, or cannot be read as a
//! policy, turns everything off: an administrator meant to say something,
//! and guessing what would be worse than refusing.

use std::fs::File;
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::env::EnvLookup;
use crate::error::{Error, Result};

/// The policy file on Linux and other Unix systems.
pub const LINUX_POLICY_FILE: &str = "/etc/matrix/device-policy.json";
/// The policy file on macOS, for machines managed without MDM.
pub const MACOS_POLICY_FILE: &str = "/Library/Application Support/Matrix/device-policy.json";
/// The forced profile an MDM server installs on macOS. Wins over the file.
pub const MACOS_MANAGED_PROFILE: &str = "/Library/Managed Preferences/com.matrixos.node.plist";

const MAX_POLICY_BYTES: u64 = 64 * 1024;
const PLUTIL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const ROOT_UID: u32 = 0;

/// What a device policy file says. Anything it does not mention is allowed;
/// a key it does not know makes the whole file invalid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DevicePolicy {
    /// Format version. Only `1` is understood.
    pub version: u32,
    /// Who set the policy, for the message the owner sees.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization: Option<String>,
    /// Who to ask about it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact: Option<String>,
    /// May this machine be paired with a Matrix account at all.
    #[serde(default = "allowed")]
    pub allow_pairing: bool,
    /// May a paired machine report to Matrix and accept work from it.
    #[serde(default = "allowed")]
    pub allow_remote_access: bool,
    /// May matrix-node bring up its own Tailscale node.
    #[serde(default = "allowed")]
    pub allow_tailscale: bool,
}

fn allowed() -> bool {
    true
}

/// Something a policy can forbid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Pair,
    RemoteAccess,
    Tailscale,
}

/// What was found where a policy would be.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PolicyState {
    /// No policy file: nothing is restricted.
    None,
    /// A trustworthy policy.
    Enforced { path: PathBuf, policy: DevicePolicy },
    /// A policy file that cannot be trusted or understood. Everything it
    /// could restrict is off.
    Invalid { path: PathBuf, reason: String },
}

impl PolicyState {
    /// `Ok` when `action` is allowed; otherwise the message for the owner.
    pub fn check(&self, action: Action) -> Result<()> {
        match self {
            PolicyState::None => Ok(()),
            PolicyState::Enforced { path, policy } => {
                let permitted = match action {
                    Action::Pair => policy.allow_pairing,
                    Action::RemoteAccess => policy.allow_remote_access,
                    Action::Tailscale => policy.allow_tailscale,
                };
                if permitted {
                    return Ok(());
                }
                let what = match action {
                    Action::Pair => "Pairing",
                    Action::RemoteAccess => "Remote access",
                    Action::Tailscale => "Tailscale",
                };
                let by = policy.organization.as_deref().map_or_else(
                    || "this machine's device policy".to_string(),
                    |organization| format!("{organization} device policy"),
                );
                let contact =
                    policy.contact.as_deref().map(|contact| format!(" Contact: {contact}.")).unwrap_or_default();
                Err(Error::local(format!(
                    "{what} is disabled by {by} on this machine ({}).{contact} \
                     See it with `matrix-node device-policy`.",
                    path.display()
                )))
            }
            PolicyState::Invalid { path, reason } => Err(Error::local(format!(
                "The device policy at {} cannot be trusted ({reason}), so pairing and remote access are off on \
                 this machine. An administrator must fix or remove that file.",
                path.display()
            ))),
        }
    }

    /// Plain text for `matrix-node device-policy`.
    pub fn to_text(&self) -> String {
        let word = |allowed: bool| if allowed { "allowed" } else { "disabled" };
        match self {
            PolicyState::None => "No device policy on this machine. Nothing is restricted.\n".to_string(),
            PolicyState::Enforced { path, policy } => {
                let mut text = format!("Device policy: {}\n", path.display());
                if let Some(organization) = &policy.organization {
                    text.push_str(&format!("Set by:        {organization}\n"));
                }
                if let Some(contact) = &policy.contact {
                    text.push_str(&format!("Contact:       {contact}\n"));
                }
                text.push_str(&format!("Pairing:       {}\n", word(policy.allow_pairing)));
                text.push_str(&format!("Remote access: {}\n", word(policy.allow_remote_access)));
                text.push_str(&format!("Tailscale:     {}\n", word(policy.allow_tailscale)));
                text
            }
            PolicyState::Invalid { path, reason } => format!(
                "Device policy: {}\nNot trusted:   {reason}\nPairing, remote access and Tailscale are disabled \
                 until an administrator fixes or removes that file.\n",
                path.display()
            ),
        }
    }

    /// The same, for `--json`.
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            PolicyState::None => serde_json::json!({ "state": "none" }),
            PolicyState::Enforced { path, policy } => {
                serde_json::json!({ "state": "enforced", "path": path, "policy": policy })
            }
            PolicyState::Invalid { path, reason } => {
                serde_json::json!({ "state": "invalid", "path": path, "reason": reason })
            }
        }
    }
}

/// How a policy file is encoded.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format {
    Json,
    /// A macOS property list, converted with the system's `plutil`.
    Plist,
}

/// Reads this machine's device policy.
pub fn load(env: EnvLookup<'_>) -> PolicyState {
    #[cfg(debug_assertions)]
    if let Some(path) = env("MATRIX_NODE_DEVICE_POLICY_FILE") {
        // Tests only: release builds never take the policy's location or
        // its required owner from the environment of the user it binds.
        return read_at(Path::new(&path), crate::privilege::current_uid(), Format::Json);
    }
    #[cfg(not(debug_assertions))]
    let _ = env;
    let candidates: &[(&str, Format)] = if cfg!(target_os = "macos") {
        &[(MACOS_MANAGED_PROFILE, Format::Plist), (MACOS_POLICY_FILE, Format::Json)]
    } else {
        &[(LINUX_POLICY_FILE, Format::Json)]
    };
    for (path, format) in candidates {
        match read_checked(Path::new(path), ROOT_UID, *format, Some(Path::new("/"))) {
            PolicyState::None => {}
            found => return found,
        }
    }
    PolicyState::None
}

/// Reads the policy at `path`, which only counts if `owner_uid` owns it
/// and its directory and nobody else can write to either.
///
/// This form trusts the directories above the policy's own. Only tests
/// use it (their files live wherever the temporary directory is); the
/// real policy paths are read with every directory up to `/` checked.
fn read_at(path: &Path, owner_uid: u32, format: Format) -> PolicyState {
    read_checked(path, owner_uid, format, None)
}

/// The same, also requiring that nobody but `owner_uid` and root can
/// change any directory from `above` down to the policy's own.
fn read_checked(path: &Path, owner_uid: u32, format: Format, above: Option<&Path>) -> PolicyState {
    let invalid =
        |reason: &str| PolicyState::Invalid { path: path.to_path_buf(), reason: reason.to_string() };
    // The directory first: only a directory that root alone controls can
    // say "there is no policy". An absent file in a directory the user
    // could have emptied, or behind a link, says nothing.
    let Some(parent) = path.parent() else {
        return invalid("it has no directory");
    };
    // And everything above it: whoever can rename a directory on the way
    // can make the whole policy disappear.
    if above.is_some_and(|above| !way_is_closed(parent, above, owner_uid)) {
        return invalid("a directory above it can be changed by other users");
    }
    match std::fs::symlink_metadata(parent) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return PolicyState::None,
        Err(_) => return invalid("its directory cannot be inspected"),
        Ok(dir) if dir.file_type().is_symlink() => return invalid("its directory is a symlink"),
        Ok(dir) if !dir.is_dir() => return invalid("its directory is not a directory"),
        Ok(dir) if dir.uid() != owner_uid => return invalid("its directory is not owned by root"),
        Ok(dir) if dir.mode() & 0o022 != 0 => return invalid("its directory is writable by other users"),
        Ok(_) => {}
    }
    // Mode bits are not the whole story on macOS: an access control list
    // can let an ordinary user delete from a directory that looks closed.
    if has_access_control_list(parent) {
        return invalid("its directory has an access control list");
    }
    // The entry itself, without following a link at the last component.
    let entry = match std::fs::symlink_metadata(path) {
        Ok(entry) => entry,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return PolicyState::None,
        Err(_) => return invalid("it cannot be inspected"),
    };
    if entry.file_type().is_symlink() {
        return invalid("it is a symlink");
    }
    if !entry.is_file() {
        return invalid("it is not a regular file");
    }
    if has_access_control_list(path) {
        return invalid("it has an access control list");
    }
    // Open once and check the open file, so what is checked is what is read.
    let file = match std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(_) => return invalid("it cannot be read"),
    };
    let Ok(meta) = file.metadata() else {
        return invalid("it cannot be read");
    };
    if !meta.is_file() {
        return invalid("it is not a regular file");
    }
    if meta.uid() != owner_uid {
        return invalid("it is not owned by root");
    }
    if meta.mode() & 0o022 != 0 {
        return invalid("it is writable by other users");
    }
    if meta.len() > MAX_POLICY_BYTES {
        return invalid("it is too large");
    }
    let Some(bytes) = read_capped(file) else {
        return invalid("it cannot be read");
    };
    let json = match format {
        Format::Json => bytes,
        Format::Plist => match plist_to_json(path) {
            Some(json) => json,
            None => return invalid("it is not a readable property list"),
        },
    };
    match parse(&json) {
        Ok(policy) => PolicyState::Enforced { path: path.to_path_buf(), policy },
        Err(reason) => invalid(reason),
    }
}

/// True when every directory above `dir`, from `top` down, that exists belongs to root or
/// `owner_uid`, is closed to other writers (or sticky, like `/tmp`), and
/// carries no rule that lets anyone else change it. A link on the way
/// makes the answer no: the policy paths have none on a normal system.
fn way_is_closed(dir: &Path, top: &Path, owner_uid: u32) -> bool {
    let mut above = Vec::new();
    for ancestor in dir.ancestors().skip(1).filter(|ancestor| ancestor.starts_with(top)) {
        match std::fs::symlink_metadata(ancestor) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return false,
            // Not even root's: what is behind a link is another set of
            // directories, and none of them would be looked at here.
            Ok(meta) if meta.file_type().is_symlink() => return false,
            Ok(meta) => {
                let ours = meta.uid() == ROOT_UID || meta.uid() == owner_uid;
                let closed = meta.mode() & 0o022 == 0 || meta.mode() & 0o1000 != 0;
                if !meta.is_dir() || !ours || !closed {
                    return false;
                }
                above.push(ancestor);
            }
        }
    }
    !crate::acl::grants_access(&above)
}

/// True when `path` carries an access control list, or when that cannot be
/// ruled out. Only macOS policy paths are asked; elsewhere the mode bits
/// and ownership decide.
fn has_access_control_list(path: &Path) -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    let mut ls = std::process::Command::new("/bin/ls");
    ls.arg("-lde").arg("--").arg(path);
    match crate::exec::run_with_timeout(&mut ls, PLUTIL_TIMEOUT) {
        Ok(output) if output.success => mode_field_marks_an_acl(&output.stdout),
        // Could not look: fail closed.
        _ => true,
    }
}

/// `ls -l` puts a `+` after the ten mode characters of an entry that has
/// an access control list (`drwxr-xr-x+`). Anything unreadable counts as
/// having one.
fn mode_field_marks_an_acl(listing: &str) -> bool {
    let mut lines = listing.lines();
    let marked = match lines.next().and_then(|first| first.split_whitespace().next()) {
        Some(mode) if mode.len() >= 10 => mode[10..].contains('+'),
        _ => return true,
    };
    // An entry with extended attributes shows `@` there even when it has a
    // list as well. `-e` prints the list itself underneath, one numbered
    // line per rule (` 0: user:ada allow delete_child`).
    marked
        || lines.any(|line| {
            let line = line.trim_start();
            let digits = line.bytes().take_while(u8::is_ascii_digit).count();
            digits > 0 && line[digits..].starts_with(':')
        })
}

fn read_capped(file: File) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take(MAX_POLICY_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_POLICY_BYTES).then_some(bytes)
}

/// The profile's contents as JSON, through the system's own converter.
fn plist_to_json(path: &Path) -> Option<Vec<u8>> {
    let mut command = std::process::Command::new("/usr/bin/plutil");
    command.args(["-convert", "json", "-o", "-", "--"]).arg(path);
    match crate::exec::run_with_timeout(&mut command, PLUTIL_TIMEOUT) {
        Ok(output) if output.success => Some(output.stdout.into_bytes()),
        _ => None,
    }
}

fn parse(bytes: &[u8]) -> std::result::Result<DevicePolicy, &'static str> {
    let policy: DevicePolicy =
        serde_json::from_slice(bytes).map_err(|_| "it is not a valid device policy")?;
    if policy.version != 1 {
        return Err("it is a policy version this matrix-node does not understand");
    }
    let too_long = |text: &Option<String>| text.as_ref().is_some_and(|text| text.len() > 200);
    if too_long(&policy.organization) || too_long(&policy.contact) {
        return Err("it is not a valid device policy");
    }
    // These two end up in a terminal: no control characters.
    let unprintable =
        |text: &Option<String>| text.as_ref().is_some_and(|text| text.chars().any(char::is_control));
    if unprintable(&policy.organization) || unprintable(&policy.contact) {
        return Err("it is not a valid device policy");
    }
    Ok(policy)
}

/// `matrix-node device-policy [--json]`.
pub fn command(env: EnvLookup<'_>, json: bool, out: &mut dyn std::io::Write) -> Result<()> {
    let state = load(env);
    let text = if json {
        let mut text = serde_json::to_string_pretty(&state.to_json())
            .map_err(|err| Error::local(format!("Could not encode the device policy: {err}")))?;
        text.push('\n');
        text
    } else {
        state.to_text()
    };
    out.write_all(text.as_bytes()).map_err(|err| Error::local(format!("Could not write output: {err}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    const DENY_ALL: &str = r#"{"version":1,"organization":"Acme IT","contact":"it@acme.example",
        "allowPairing":false,"allowRemoteAccess":false,"allowTailscale":false}"#;

    /// A policy directory and file as this test's user, who stands in for
    /// root: `read_at` is told that user must be the owner.
    fn policy_file(root: &Path, contents: &str) -> PathBuf {
        let dir = root.join("matrix");
        std::fs::create_dir(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = dir.join("device-policy.json");
        std::fs::write(&path, contents).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        path
    }

    fn me() -> u32 {
        crate::privilege::current_uid()
    }

    fn reason(state: &PolicyState) -> &str {
        match state {
            PolicyState::Invalid { reason, .. } => reason,
            other => panic!("expected an invalid policy, got {other:?}"),
        }
    }

    #[test]
    fn no_policy_file_restricts_nothing() {
        let root = tempfile::tempdir().unwrap();
        let state = read_at(&root.path().join("matrix/device-policy.json"), me(), Format::Json);
        assert_eq!(state, PolicyState::None);
        for action in [Action::Pair, Action::RemoteAccess, Action::Tailscale] {
            state.check(action).unwrap();
        }
        assert!(state.to_text().contains("Nothing is restricted"));
    }

    #[test]
    fn a_directory_above_that_others_can_change_says_nothing_about_absence() {
        let root = tempfile::tempdir().unwrap();
        // Whatever the umask made of it, the test's own directory is closed.
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let checked = |path: &Path| read_checked(path, me(), Format::Json, Some(root.path()));
        let open = root.path().join("open");
        std::fs::create_dir(&open).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o777)).unwrap();
        // Whoever can write to `open` could have moved `matrix` aside.
        let state = checked(&open.join("matrix/device-policy.json"));
        assert_eq!(reason(&state), "a directory above it can be changed by other users");
        state.check(Action::Pair).unwrap_err();
        // The same with the policy in place: it could be a swapped-in copy.
        let path = policy_file(&open, r#"{"version":1}"#);
        assert_eq!(reason(&checked(&path)), "a directory above it can be changed by other users");
        // Closed again, the absence of a policy is believed.
        std::fs::remove_file(&path).unwrap();
        std::fs::set_permissions(&open, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(checked(&path), PolicyState::None);
    }

    #[test]
    fn a_trusted_policy_disables_exactly_what_it_names() {
        let root = tempfile::tempdir().unwrap();
        let path = policy_file(root.path(), r#"{"version":1,"organization":"Acme IT","allowPairing":false}"#);
        let state = read_at(&path, me(), Format::Json);
        let err = state.check(Action::Pair).unwrap_err().to_string();
        assert!(err.starts_with("Pairing is disabled by Acme IT device policy on this machine"), "{err}");
        assert!(err.contains(path.to_str().unwrap()), "{err}");
        // Not mentioned, so still allowed.
        state.check(Action::RemoteAccess).unwrap();
        state.check(Action::Tailscale).unwrap();
        let text = state.to_text();
        assert!(
            text.contains("Pairing:       disabled") && text.contains("Remote access: allowed"),
            "{text}"
        );
    }

    #[test]
    fn the_message_names_the_contact_and_works_without_an_organization() {
        let root = tempfile::tempdir().unwrap();
        let path = policy_file(root.path(), DENY_ALL);
        let err = read_at(&path, me(), Format::Json).check(Action::RemoteAccess).unwrap_err().to_string();
        assert!(err.contains("Remote access is disabled by Acme IT device policy"), "{err}");
        assert!(err.contains("Contact: it@acme.example."), "{err}");

        let other = tempfile::tempdir().unwrap();
        let path = policy_file(other.path(), r#"{"version":1,"allowTailscale":false}"#);
        let err = read_at(&path, me(), Format::Json).check(Action::Tailscale).unwrap_err().to_string();
        assert!(err.starts_with("Tailscale is disabled by this machine's device policy"), "{err}");
    }

    #[test]
    fn a_policy_the_user_could_have_written_turns_everything_off() {
        // Owned by somebody other than the required owner.
        let root = tempfile::tempdir().unwrap();
        let path = policy_file(root.path(), r#"{"version":1}"#);
        let state = read_at(&path, me().wrapping_add(1), Format::Json);
        assert_eq!(reason(&state), "its directory is not owned by root");
        for action in [Action::Pair, Action::RemoteAccess, Action::Tailscale] {
            let err = state.check(action).unwrap_err().to_string();
            assert!(err.contains("cannot be trusted") && err.contains("An administrator must fix"), "{err}");
        }

        // Writable by group or others.
        for mode in [0o664, 0o646] {
            let root = tempfile::tempdir().unwrap();
            let path = policy_file(root.path(), r#"{"version":1}"#);
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
            assert_eq!(reason(&read_at(&path, me(), Format::Json)), "it is writable by other users");
        }

        // In a directory others can write to: the file could be swapped.
        let root = tempfile::tempdir().unwrap();
        let path = policy_file(root.path(), r#"{"version":1}"#);
        std::fs::set_permissions(path.parent().unwrap(), std::fs::Permissions::from_mode(0o775)).unwrap();
        assert_eq!(reason(&read_at(&path, me(), Format::Json)), "its directory is writable by other users");
    }

    #[test]
    fn a_symlink_is_never_followed_to_a_policy() {
        let root = tempfile::tempdir().unwrap();
        let real = policy_file(root.path(), r#"{"version":1}"#);
        let link = real.with_file_name("link.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert_eq!(reason(&read_at(&link, me(), Format::Json)), "it is a symlink");

        // A dangling link still means someone put something there.
        let dangling = real.with_file_name("dangling.json");
        std::os::unix::fs::symlink(root.path().join("nowhere"), &dangling).unwrap();
        assert_eq!(reason(&read_at(&dangling, me(), Format::Json)), "it is a symlink");

        // A policy directory that is a link says nothing trustworthy, even
        // when the file it should hold is not there.
        let empty_target = root.path().join("empty");
        std::fs::create_dir(&empty_target).unwrap();
        let linked_empty = root.path().join("linked-empty");
        std::os::unix::fs::symlink(&empty_target, &linked_empty).unwrap();
        assert_eq!(
            reason(&read_at(&linked_empty.join("device-policy.json"), me(), Format::Json)),
            "its directory is a symlink"
        );
        // Nor does one the user could have emptied.
        let loose = root.path().join("loose");
        std::fs::create_dir(&loose).unwrap();
        std::fs::set_permissions(&loose, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(
            reason(&read_at(&loose.join("device-policy.json"), me(), Format::Json)),
            "its directory is writable by other users"
        );

        // The directory itself is a link.
        let linked_dir = root.path().join("linked");
        std::os::unix::fs::symlink(real.parent().unwrap(), &linked_dir).unwrap();
        let through = linked_dir.join("device-policy.json");
        assert_eq!(reason(&read_at(&through, me(), Format::Json)), "its directory is a symlink");

        // A directory where the file should be.
        let other = tempfile::tempdir().unwrap();
        let path = policy_file(other.path(), "{}");
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert_eq!(reason(&read_at(&path, me(), Format::Json)), "it is not a regular file");
    }

    #[test]
    fn a_file_that_is_not_a_policy_turns_everything_off() {
        let cases = [
            ("", "it is not a valid device policy"),
            ("not json", "it is not a valid device policy"),
            ("{}", "it is not a valid device policy"),
            (r#"{"version":2}"#, "it is a policy version this matrix-node does not understand"),
            // A key this version does not know could be a restriction.
            (r#"{"version":1,"allowEverything":true}"#, "it is not a valid device policy"),
            (r#"{"version":1,"allowPairing":"no"}"#, "it is not a valid device policy"),
            (r#"{"version":1,"organization":"A\u001b[31mcme"}"#, "it is not a valid device policy"),
        ];
        for (contents, expected) in cases {
            let root = tempfile::tempdir().unwrap();
            let path = policy_file(root.path(), contents);
            assert_eq!(reason(&read_at(&path, me(), Format::Json)), expected, "{contents}");
        }
        let root = tempfile::tempdir().unwrap();
        let huge = format!(r#"{{"version":1,"contact":"{}"}}"#, "a".repeat(70 * 1024));
        let path = policy_file(root.path(), &huge);
        assert_eq!(reason(&read_at(&path, me(), Format::Json)), "it is too large");
    }

    #[test]
    fn an_access_control_list_is_read_off_the_mode_field() {
        assert!(!mode_field_marks_an_acl(
            "drwxr-xr-x  3 root  wheel  96 Dec  9 10:00 /Library/Application Support/Matrix\n"
        ));
        assert!(mode_field_marks_an_acl(
            "drwxr-xr-x+ 3 root  wheel  96 Dec  9 10:00 /Library/Application Support/Matrix\n"
        ));
        // Extended attributes alone are not an access control list.
        assert!(!mode_field_marks_an_acl("-rw-r--r--@ 1 root  wheel  88 Dec  9 10:00 device-policy.json\n"));
        assert!(mode_field_marks_an_acl("-rw-r--r--+ 1 root  wheel  88 Dec  9 10:00 device-policy.json\n"));
        // `@` hides the `+`, but the rules are still listed underneath.
        assert!(mode_field_marks_an_acl(
            "drwxr-xr-x@ 3 root  wheel  96 Dec  9 10:00 /Library/Application Support/Matrix\n 0: user:ada allow delete_child\n"
        ));
        assert!(mode_field_marks_an_acl(
            "-rw-r--r--  1 root  wheel  88 Dec  9 10:00 f\n 12: group:staff deny write\n"
        ));
        // Nothing usable to read: treated as having one.
        assert!(mode_field_marks_an_acl(""));
        assert!(mode_field_marks_an_acl("total 0\n"));
        // Only macOS policy paths are asked at all.
        if !cfg!(target_os = "macos") {
            assert!(!has_access_control_list(Path::new("/")));
        }
    }

    #[test]
    fn the_json_form_says_which_of_the_three_states_applies() {
        assert_eq!(PolicyState::None.to_json(), serde_json::json!({ "state": "none" }));
        let root = tempfile::tempdir().unwrap();
        let path = policy_file(root.path(), DENY_ALL);
        let json = read_at(&path, me(), Format::Json).to_json();
        assert_eq!(json["state"], "enforced");
        assert_eq!(json["policy"]["allowRemoteAccess"], false);
        assert_eq!(json["policy"]["organization"], "Acme IT");
        std::fs::write(&path, "broken").unwrap();
        let json = read_at(&path, me(), Format::Json).to_json();
        assert_eq!(
            (json["state"].as_str(), json["reason"].as_str()),
            (Some("invalid"), Some("it is not a valid device policy"))
        );
    }
}
