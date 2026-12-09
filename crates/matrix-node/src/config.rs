//! Owner-editable settings in `~/.config/matrix-node/config.json`.
//! Holds no secrets: the node identity key lives in its own `0600` file.

use serde::{Deserialize, Serialize};

use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::paths::NodePaths;

pub const DEFAULT_PLATFORM_URL: &str = "https://app.matrix-os.com";
const MAX_CONFIG_BYTES: u64 = 64 * 1024;
const MAX_URL_BYTES: usize = 2048;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    #[default]
    Stable,
    Preview,
}

impl Channel {
    pub fn as_str(self) -> &'static str {
        match self {
            Channel::Stable => "stable",
            Channel::Preview => "preview",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub platform_url: String,
    pub channel: Channel,
    /// Ask the system not to sleep while this machine is plugged in and
    /// the node runs. Off unless the owner switches it on.
    pub keep_awake_on_ac: bool,
    /// Run this machine's Tailscale in user-space mode from the node, for
    /// a machine that is not on a tailnet through the system's Tailscale.
    pub tailscale_userspace: bool,
    /// A Headscale (or other) coordination server for it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tailscale_login_server: Option<String>,
    /// The owner chose their own Tailscale account over any network this
    /// machine was offered.
    pub tailscale_own_account: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            platform_url: DEFAULT_PLATFORM_URL.to_string(),
            channel: Channel::Stable,
            keep_awake_on_ac: false,
            tailscale_userspace: false,
            tailscale_login_server: None,
            tailscale_own_account: false,
        }
    }
}

impl Config {
    /// Loads the saved config (defaults when the file is absent), then
    /// applies `MATRIX_PLATFORM_URL`. Never creates anything.
    pub fn load(paths: &NodePaths, env: EnvLookup<'_>) -> Result<Config> {
        let file = paths.config_file();
        let mut config = match fsutil::read_private_file(&file, MAX_CONFIG_BYTES)? {
            None => Config::default(),
            Some(bytes) => serde_json::from_slice::<Config>(&bytes).map_err(|err| {
                Error::local(format!(
                    "{} is not valid matrix-node config ({err}). Fix or delete the file and try again.",
                    file.display()
                ))
            })?,
        };
        if let Some(url) = env("MATRIX_PLATFORM_URL") {
            config.platform_url = url;
        }
        config.platform_url = normalize_platform_url(&config.platform_url)?;
        Ok(config)
    }

    pub fn save(&self, paths: &NodePaths) -> Result<()> {
        fsutil::ensure_private_dir(&paths.config_dir)?;
        let mut bytes = serde_json::to_vec_pretty(self)
            .map_err(|err| Error::local(format!("Could not encode config: {err}")))?;
        bytes.push(b'\n');
        fsutil::write_private_atomic(&paths.config_file(), &bytes)
    }
}

/// Accepts `https://host[:port]`, or plain `http` for loopback only (local
/// development and tests). Returns the origin without a trailing slash.
pub fn normalize_platform_url(input: &str) -> Result<String> {
    let invalid = |why: &str| {
        Error::local(format!(
            "The platform URL is not usable: {why}. Use an https:// origin such as {DEFAULT_PLATFORM_URL}."
        ))
    };
    if input.len() > MAX_URL_BYTES {
        return Err(invalid("it is too long"));
    }
    let (secure, rest) = if let Some(rest) = input.strip_prefix("https://") {
        (true, rest)
    } else if let Some(rest) = input.strip_prefix("http://") {
        (false, rest)
    } else {
        return Err(invalid("it must start with https://"));
    };
    let authority = rest.trim_end_matches('/');
    if authority.is_empty() {
        return Err(invalid("it has no host"));
    }
    if !authority.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
    {
        return Err(invalid("it may only contain a host and an optional port"));
    }
    let (host, port) = split_host_port(authority).ok_or_else(|| invalid("its host or port is malformed"))?;
    if let Some(port) = port {
        if port.is_empty() || port.len() > 5 || port.parse::<u16>().is_err() {
            return Err(invalid("its port is not a number below 65536"));
        }
    }
    if !secure && !matches!(host, "127.0.0.1" | "localhost" | "[::1]") {
        return Err(invalid("plain http is only allowed for this machine (127.0.0.1); use https"));
    }
    let scheme = if secure { "https" } else { "http" };
    Ok(format!("{scheme}://{authority}"))
}

fn split_host_port(authority: &str) -> Option<(&str, Option<&str>)> {
    if let Some(rest) = authority.strip_prefix('[') {
        let end = rest.find(']')?;
        let host = &authority[..end + 2];
        let inner = &rest[..end];
        if inner.is_empty() || !inner.bytes().all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.') {
            return None;
        }
        return match &rest[end + 1..] {
            "" => Some((host, None)),
            tail => tail.strip_prefix(':').map(|port| (host, Some(port))),
        };
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    let valid_host = !host.is_empty()
        && !host.starts_with(['.', '-'])
        && !host.ends_with(['.', '-'])
        && !host.contains("..")
        && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-');
    valid_host.then_some((host, port))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::testing::env_of;

    fn paths(root: &std::path::Path) -> NodePaths {
        NodePaths {
            config_dir: root.join("config"),
            state_dir: root.join("state"),
            bin_dir: root.join("bin"),
        }
    }

    #[test]
    fn missing_file_gives_defaults() {
        let root = tempfile::tempdir().unwrap();
        let config = Config::load(&paths(root.path()), &env_of(&[])).unwrap();
        assert_eq!(config, Config::default());
        assert!(!root.path().join("config").exists());
    }

    #[test]
    fn save_then_load_round_trips_with_private_modes() {
        use std::os::unix::fs::MetadataExt;
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let config = Config {
            platform_url: "https://example.test".into(),
            channel: Channel::Preview,
            keep_awake_on_ac: true,
            tailscale_userspace: true,
            tailscale_login_server: Some("https://hs.example.test".into()),
            tailscale_own_account: false,
        };
        config.save(&paths).unwrap();
        assert_eq!(Config::load(&paths, &env_of(&[])).unwrap(), config);
        assert_eq!(std::fs::metadata(&paths.config_dir).unwrap().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(paths.config_file()).unwrap().mode() & 0o777, 0o600);
        let text = std::fs::read_to_string(paths.config_file()).unwrap();
        assert!(text.contains("\"platformUrl\""), "{text}");
    }

    #[test]
    fn env_overrides_the_saved_platform_url_and_is_validated() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        Config::default().save(&paths).unwrap();
        let config =
            Config::load(&paths, &env_of(&[("MATRIX_PLATFORM_URL", "http://localhost:4010/")])).unwrap();
        assert_eq!(config.platform_url, "http://localhost:4010");
        assert!(Config::load(&paths, &env_of(&[("MATRIX_PLATFORM_URL", "ftp://x")])).is_err());
    }

    #[test]
    fn unknown_channel_is_rejected_and_unknown_keys_are_tolerated() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        std::fs::create_dir_all(&paths.config_dir).unwrap();
        std::fs::write(paths.config_file(), r#"{"channel":"nightly"}"#).unwrap();
        assert!(Config::load(&paths, &env_of(&[])).is_err());
        std::fs::write(paths.config_file(), r#"{"futureKey":1}"#).unwrap();
        assert_eq!(Config::load(&paths, &env_of(&[])).unwrap(), Config::default());
    }

    #[test]
    fn platform_url_rules() {
        for (input, expected) in [
            ("https://app.matrix-os.com", "https://app.matrix-os.com"),
            ("https://app.matrix-os.com/", "https://app.matrix-os.com"),
            ("https://platform.example:8443", "https://platform.example:8443"),
            ("http://127.0.0.1:4010", "http://127.0.0.1:4010"),
            ("http://[::1]:4010", "http://[::1]:4010"),
            ("https://[2001:db8::1]", "https://[2001:db8::1]"),
        ] {
            assert_eq!(normalize_platform_url(input).unwrap(), expected, "{input}");
        }
        for input in [
            "",
            "app.matrix-os.com",
            "https://",
            "http://example.com",
            "http://127.0.0.1.evil.example",
            "https://user:pass@example.com",
            "https://example.com/path",
            "https://example.com?x=1",
            "https://example.com#f",
            "https://exa mple.com",
            "https://example.com:99999",
            "https://example.com:",
            "https://-bad.example",
            "https://a..b",
            "https://[::1",
            "https://[]",
            "https://[::1]x",
        ] {
            assert!(normalize_platform_url(input).is_err(), "{input:?} should be refused");
        }
        assert!(normalize_platform_url(&format!("https://{}", "a".repeat(3000))).is_err());
    }
}
