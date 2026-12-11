//! How the owner's Matrix can reach this machine (spec 2798 CI-D2): over SSH
//! with a pinned host key, or over Tailscale/Headscale when it sits behind
//! NAT. matrix-node itself opens no listening port; it only reports what the
//! machine already offers so the other side can pin and connect.

use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::env::EnvLookup;
use crate::exec::run_with_timeout;
use crate::validate;

const MAX_HOST_KEYS: usize = 8;
const MAX_KEY_FILE_BYTES: u64 = 16 * 1024;
const TAILSCALE_TIMEOUT: Duration = Duration::from_secs(3);
const SSH_PROBE_TIMEOUT: Duration = Duration::from_millis(300);
const TAILSCALE_PATHS: [&str; 4] = [
    "/usr/bin/tailscale",
    "/usr/local/bin/tailscale",
    "/opt/homebrew/bin/tailscale",
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reach {
    /// The login the node runs as: the account an SSH session would use.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ssh: Option<SshReach>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tailscale: Option<TailscaleReach>,
}

impl Reach {
    /// True when at least one way in is ready right now.
    pub fn is_reachable(&self) -> bool {
        self.ssh.as_ref().is_some_and(|ssh| ssh.listening)
            || self.tailscale.as_ref().is_some_and(|ts| ts.online)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshReach {
    /// Something accepts connections on this machine's port 22.
    pub listening: bool,
    /// The server's public host keys, for the connecting side to pin.
    pub host_keys: Vec<HostKey>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostKey {
    pub algorithm: String,
    /// `SHA256:<base64>`, as `ssh-keygen -lf` prints it.
    pub fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TailscaleReach {
    pub online: bool,
    pub ips: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dns_name: Option<String>,
}

pub fn collect(env: EnvLookup<'_>) -> Reach {
    let host_keys = read_host_keys(Path::new("/etc/ssh"));
    let ssh = (!host_keys.is_empty()).then(|| SshReach { listening: port_22_open(), host_keys });
    Reach { user: login_name(env), ssh, tailscale: tailscale_status() }
}

pub fn login_name(env: EnvLookup<'_>) -> Option<String> {
    ["USER", "LOGNAME"].iter().filter_map(|name| env(name)).find(|value| is_login_name(value))
}

fn is_login_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && !value.starts_with('-')
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn port_22_open() -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], 22));
    TcpStream::connect_timeout(&address, SSH_PROBE_TIMEOUT).is_ok()
}

/// Reads `ssh_host_*_key.pub` from `dir`. Public keys only: the private
/// host keys are root-owned and never touched.
pub fn read_host_keys(dir: &Path) -> Vec<HostKey> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.starts_with("ssh_host_") && name.ends_with("_key.pub"))
        .collect();
    names.sort();
    names
        .into_iter()
        .take(MAX_HOST_KEYS)
        .filter_map(|name| {
            crate::fsutil::read_private_file(&dir.join(name), MAX_KEY_FILE_BYTES).ok().flatten()
        })
        .filter_map(|bytes| parse_host_key(&String::from_utf8_lossy(&bytes)))
        .collect()
}

/// Parses one OpenSSH public key line: `<algorithm> <base64 blob> [comment]`.
pub fn parse_host_key(line: &str) -> Option<HostKey> {
    let mut fields = line.split_whitespace();
    let algorithm = fields.next()?;
    let blob = STANDARD.decode(fields.next()?).ok()?;
    let known = algorithm.starts_with("ssh-") || algorithm.starts_with("ecdsa-sha2-");
    if !known || !validate::is_token(algorithm, 64) || blob.is_empty() {
        return None;
    }
    Some(HostKey {
        algorithm: algorithm.to_string(),
        fingerprint: format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(&blob))),
    })
}

fn tailscale_status() -> Option<TailscaleReach> {
    let program = TAILSCALE_PATHS.iter().find(|path| Path::new(path).is_file())?;
    let output = run_with_timeout(
        Command::new(program).args(["status", "--json", "--peers=false"]),
        TAILSCALE_TIMEOUT,
    )
    .ok()?;
    // `tailscale status` exits non-zero when logged out but still prints JSON.
    parse_tailscale_status(&output.stdout)
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct TailscaleStatus {
    #[serde(default)]
    backend_state: String,
    #[serde(rename = "Self")]
    this_node: Option<TailscaleSelf>,
}

#[derive(Deserialize)]
struct TailscaleSelf {
    #[serde(rename = "DNSName", default)]
    dns_name: String,
    #[serde(rename = "TailscaleIPs", default)]
    tailscale_ips: Option<Vec<String>>,
    #[serde(rename = "Online", default)]
    online: bool,
}

/// Parses `tailscale status --json`. Addresses and names are validated
/// because they are forwarded to the platform and shown to the owner.
pub fn parse_tailscale_status(json: &str) -> Option<TailscaleReach> {
    let status: TailscaleStatus = serde_json::from_str(json).ok()?;
    let this_node = status.this_node?;
    let ips: Vec<String> = this_node
        .tailscale_ips
        .unwrap_or_default()
        .into_iter()
        .filter(|ip| ip.parse::<IpAddr>().is_ok())
        .take(4)
        .collect();
    let dns_name =
        Some(this_node.dns_name.trim_end_matches('.').to_string()).filter(|name| is_dns_name(name));
    Some(TailscaleReach { online: status.backend_state == "Running" && this_node.online, ips, dns_name })
}

fn is_dns_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 253
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        && !name.starts_with(['.', '-'])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::testing::env_of;

    // A throwaway key generated for this test; it guards nothing.
    const ED25519_PUB: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGtN3Rb5T0zZ0J8iQ0u1WQk9bF7mYw0t6d0Xy1p3qK2L root@old-thinkpad\n";

    #[test]
    fn host_key_fingerprint_matches_the_ssh_keygen_form() {
        let key = parse_host_key(ED25519_PUB).unwrap();
        assert_eq!(key.algorithm, "ssh-ed25519");
        let blob =
            STANDARD.decode("AAAAC3NzaC1lZDI1NTE5AAAAIGtN3Rb5T0zZ0J8iQ0u1WQk9bF7mYw0t6d0Xy1p3qK2L").unwrap();
        assert_eq!(key.fingerprint, format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(blob))));
        assert_eq!(key.fingerprint.len(), "SHA256:".len() + 43);
    }

    #[test]
    fn junk_key_lines_are_ignored() {
        for line in [
            "",
            "ssh-ed25519",
            "ssh-ed25519 not*base64",
            "telnet-key AAAA",
            "ssh-\u{1b}[2J AAAA",
            "# comment",
        ] {
            assert_eq!(parse_host_key(line), None, "{line:?}");
        }
    }

    #[test]
    fn host_keys_are_read_from_pub_files_only_in_a_stable_order() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("ssh_host_ed25519_key.pub"), ED25519_PUB).unwrap();
        std::fs::write(dir.path().join("ssh_host_ed25519_key"), "PRIVATE").unwrap();
        std::fs::write(dir.path().join("ssh_host_rsa_key.pub"), "ssh-rsa AAAAB3NzaC1yc2E= host\n").unwrap();
        std::fs::write(dir.path().join("sshd_config"), "Port 22\n").unwrap();
        std::fs::write(dir.path().join("ssh_host_bad_key.pub"), "garbage\n").unwrap();
        let keys = read_host_keys(dir.path());
        let algorithms: Vec<&str> = keys.iter().map(|key| key.algorithm.as_str()).collect();
        assert_eq!(algorithms, vec!["ssh-ed25519", "ssh-rsa"]);
        assert!(read_host_keys(&dir.path().join("missing")).is_empty());
    }

    #[test]
    fn tailscale_status_online_logged_out_and_garbage() {
        let online = r#"{"BackendState":"Running","Self":{"DNSName":"old-thinkpad.tail1234.ts.net.","TailscaleIPs":["100.101.102.103","fd7a:115c:a1e0::1","not-an-ip"],"Online":true}}"#;
        assert_eq!(
            parse_tailscale_status(online),
            Some(TailscaleReach {
                online: true,
                ips: vec!["100.101.102.103".into(), "fd7a:115c:a1e0::1".into()],
                dns_name: Some("old-thinkpad.tail1234.ts.net".into()),
            })
        );
        let logged_out =
            r#"{"BackendState":"NeedsLogin","Self":{"DNSName":"","TailscaleIPs":null,"Online":false}}"#;
        assert_eq!(
            parse_tailscale_status(logged_out),
            Some(TailscaleReach { online: false, ips: vec![], dns_name: None })
        );
        let hostile = r#"{"BackendState":"Running","Self":{"DNSName":"evil\u001b[2J.ts.net","Online":true}}"#;
        assert_eq!(parse_tailscale_status(hostile).unwrap().dns_name, None);
        assert_eq!(parse_tailscale_status("{}"), None);
        assert_eq!(parse_tailscale_status("not json"), None);
    }

    #[test]
    fn reachable_means_ssh_listening_or_tailscale_online() {
        let none = Reach { user: None, ssh: None, tailscale: None };
        assert!(!none.is_reachable());
        let closed = Reach { ssh: Some(SshReach { listening: false, host_keys: vec![] }), ..none.clone() };
        assert!(!closed.is_reachable());
        let ssh = Reach { ssh: Some(SshReach { listening: true, host_keys: vec![] }), ..none.clone() };
        assert!(ssh.is_reachable());
        let tailnet =
            Reach { tailscale: Some(TailscaleReach { online: true, ips: vec![], dns_name: None }), ..none };
        assert!(tailnet.is_reachable());
    }

    #[test]
    fn login_name_comes_from_the_environment_and_is_validated() {
        assert_eq!(login_name(&env_of(&[("USER", "hamed")])), Some("hamed".into()));
        assert_eq!(login_name(&env_of(&[("USER", "bad name"), ("LOGNAME", "pi")])), Some("pi".into()));
        assert_eq!(login_name(&env_of(&[("USER", "-oProxyCommand=x")])), None);
        assert_eq!(login_name(&env_of(&[])), None);
    }

    #[test]
    fn reach_serializes_without_empty_parts() {
        let reach = Reach { user: Some("pi".into()), ssh: None, tailscale: None };
        assert_eq!(serde_json::to_value(&reach).unwrap(), serde_json::json!({ "user": "pi" }));
    }
}
