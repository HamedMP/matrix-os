//! Where matrix-node keeps its files. Everything lives under the invoking
//! user's home (spec 2798 §3.2 "No Root"): nothing is written system-wide.

use std::path::{Path, PathBuf};

use crate::env::EnvLookup;
use crate::error::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodePaths {
    /// `~/.config/matrix-node`: config and the node identity key.
    pub config_dir: PathBuf,
    /// `~/.local/state/matrix-node`: logs and runtime state.
    pub state_dir: PathBuf,
    /// `~/.local/bin`: the installed binary and its rollback copy.
    pub bin_dir: PathBuf,
}

impl NodePaths {
    pub fn resolve(env: EnvLookup<'_>) -> Result<Self> {
        let home = env("HOME").map(PathBuf::from);
        let config_dir = pick(env, "MATRIX_NODE_CONFIG_DIR", "XDG_CONFIG_HOME", home.as_deref(), ".config")?;
        let state_dir =
            pick(env, "MATRIX_NODE_STATE_DIR", "XDG_STATE_HOME", home.as_deref(), ".local/state")?;
        let bin_dir = match env("MATRIX_NODE_BIN_DIR") {
            Some(value) => absolute("MATRIX_NODE_BIN_DIR", value)?,
            None => require_home(home.as_deref())?.join(".local/bin"),
        };
        Ok(NodePaths { config_dir, state_dir, bin_dir })
    }

    /// Takes the lifecycle lock, waiting briefly for another command.
    pub fn lock_lifecycle(&self) -> Result<std::fs::File> {
        crate::fsutil::ensure_private_dir(&self.config_dir)?;
        crate::fsutil::flock_wait(&self.lifecycle_lock_file(), std::time::Duration::from_secs(30))?
            .ok_or_else(|| {
                Error::local(
                    "Another matrix-node command is changing this machine's setup (pairing, installing or \
                 updating). Wait for it to finish, then try again.",
                )
            })
    }

    pub fn config_file(&self) -> PathBuf {
        self.config_dir.join("config.json")
    }

    /// Written once pairing completes; its presence means "paired".
    pub fn node_file(&self) -> PathBuf {
        self.config_dir.join("node.json")
    }

    /// The node's private Ed25519 key, `0600`.
    pub fn identity_file(&self) -> PathBuf {
        self.config_dir.join("identity.key")
    }

    /// What the running node last did, for `status` and `health`.
    pub fn state_file(&self) -> PathBuf {
        self.state_dir.join("state.json")
    }

    /// Held (with `flock`) by the one running node of this user. It sits
    /// beside the pairing it guards, not in the state directory: every
    /// command that finds the pairing then finds this lock too, even if
    /// its shell resolves a different state directory than the service.
    pub fn lock_file(&self) -> PathBuf {
        self.config_dir.join("run.lock")
    }

    /// The installed binary that services start.
    pub fn binary(&self) -> PathBuf {
        self.bin_dir.join("matrix-node")
    }

    /// Where a supervised node's log lines go.
    pub fn log_file(&self) -> PathBuf {
        self.state_dir.join("node.log")
    }

    /// Held by the built-in supervisor while it runs. Its lock and request
    /// files sit beside the pairing, like the run lock: `stop` and
    /// `disconnect` from a shell that resolves another state directory
    /// still reach the supervisor.
    pub fn supervisor_lock_file(&self) -> PathBuf {
        self.config_dir.join("supervisor.lock")
    }

    pub fn stop_request_file(&self) -> PathBuf {
        self.config_dir.join("stop.request")
    }

    pub fn restart_request_file(&self) -> PathBuf {
        self.config_dir.join("restart.request")
    }

    /// A verified new binary, waiting to be swapped in.
    pub fn staged_binary(&self) -> PathBuf {
        self.bin_dir.join(".matrix-node.new")
    }

    /// The binary that ran before the last update, kept for rollback.
    pub fn previous_binary(&self) -> PathBuf {
        self.bin_dir.join(".matrix-node.prev")
    }

    /// A private (`0700`) directory where an update is downloaded, unpacked
    /// and self-checked before it is put in place. It sits inside the bin
    /// directory so the self-check runs on the same filesystem the binary
    /// will run from (a state directory may be mounted `noexec`).
    pub fn staging_dir(&self) -> PathBuf {
        self.bin_dir.join(".matrix-node.staging")
    }

    /// The update archive while it downloads.
    pub fn download_file(&self) -> PathBuf {
        self.staging_dir().join("download")
    }

    /// The unpacked new binary, before it is copied beside the installed one.
    pub fn unpacked_binary(&self) -> PathBuf {
        self.staging_dir().join("matrix-node")
    }

    /// A copy of the installed binary kept during an update attempt, so a
    /// failed attempt can restore it without touching the rollback copy.
    pub fn recovery_binary(&self) -> PathBuf {
        self.bin_dir.join(".matrix-node.recover")
    }

    /// What install put on this machine, with a hash of each file.
    pub fn install_record_file(&self) -> PathBuf {
        self.config_dir.join("install.json")
    }

    /// Held by whichever command is changing this machine's setup (pair,
    /// disconnect, install, start, stop, update, rollback, uninstall), so
    /// they run one at a time. It lives beside the pairing and is never
    /// removed, so every command locks the same file.
    pub fn lifecycle_lock_file(&self) -> PathBuf {
        self.config_dir.join("lifecycle.lock")
    }
}

fn pick(
    env: EnvLookup<'_>,
    override_name: &str,
    xdg_name: &str,
    home: Option<&Path>,
    home_suffix: &str,
) -> Result<PathBuf> {
    if let Some(value) = env(override_name) {
        return absolute(override_name, value);
    }
    // The XDG spec says a relative value is invalid and must be ignored.
    if let Some(base) = env(xdg_name).map(PathBuf::from).filter(|path| path.is_absolute()) {
        return Ok(base.join("matrix-node"));
    }
    Ok(require_home(home)?.join(home_suffix).join("matrix-node"))
}

fn absolute(name: &str, value: String) -> Result<PathBuf> {
    let path = PathBuf::from(value);
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(Error::local(format!("{name} must be an absolute path.")))
    }
}

fn require_home(home: Option<&Path>) -> Result<PathBuf> {
    match home {
        Some(path) if path.is_absolute() => Ok(path.to_path_buf()),
        _ => Err(Error::local(
            "HOME is not set to an absolute path, so matrix-node cannot find its files. Set HOME and try again.",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::testing::env_of;

    #[test]
    fn defaults_live_under_home() {
        let paths = NodePaths::resolve(&env_of(&[("HOME", "/home/ada")])).unwrap();
        assert_eq!(paths.config_dir, PathBuf::from("/home/ada/.config/matrix-node"));
        assert_eq!(paths.state_dir, PathBuf::from("/home/ada/.local/state/matrix-node"));
        assert_eq!(paths.bin_dir, PathBuf::from("/home/ada/.local/bin"));
        assert_eq!(paths.config_file(), PathBuf::from("/home/ada/.config/matrix-node/config.json"));
    }

    #[test]
    fn xdg_dirs_are_honoured_and_relative_ones_ignored() {
        let env = env_of(&[("HOME", "/home/ada"), ("XDG_CONFIG_HOME", "/cfg"), ("XDG_STATE_HOME", "rel")]);
        let paths = NodePaths::resolve(&env).unwrap();
        assert_eq!(paths.config_dir, PathBuf::from("/cfg/matrix-node"));
        assert_eq!(paths.state_dir, PathBuf::from("/home/ada/.local/state/matrix-node"));
    }

    #[test]
    fn explicit_overrides_win_and_must_be_absolute() {
        let env = env_of(&[
            ("HOME", "/home/ada"),
            ("MATRIX_NODE_STATE_DIR", "/var/tmp/s"),
            ("XDG_STATE_HOME", "/x"),
        ]);
        assert_eq!(NodePaths::resolve(&env).unwrap().state_dir, PathBuf::from("/var/tmp/s"));
        let bad = env_of(&[("HOME", "/home/ada"), ("MATRIX_NODE_BIN_DIR", "bin")]);
        assert!(NodePaths::resolve(&bad).unwrap_err().to_string().contains("MATRIX_NODE_BIN_DIR"));
    }

    #[test]
    fn a_missing_or_relative_home_is_a_plain_error() {
        for env in [env_of(&[]), env_of(&[("HOME", "home")])] {
            let message = NodePaths::resolve(&env).unwrap_err().to_string();
            assert!(message.contains("HOME"), "{message}");
        }
    }

    #[test]
    fn overrides_alone_do_not_need_home() {
        let env = env_of(&[
            ("MATRIX_NODE_CONFIG_DIR", "/c"),
            ("MATRIX_NODE_STATE_DIR", "/s"),
            ("MATRIX_NODE_BIN_DIR", "/b"),
        ]);
        assert!(NodePaths::resolve(&env).is_ok());
    }
}
