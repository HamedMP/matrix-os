//! Reaching a machine behind a router (spec 2798 CI-D2, §3.2 "Behind NAT").
//!
//! A machine that is already on a tailnet through the system's Tailscale
//! needs nothing from here. For one that is not, `matrix-node tailscale on`
//! runs the machine's own `tailscaled` in user-space networking mode, as
//! the owner and without root, with its socket and state under the node's
//! state directory. The running node keeps that daemon up, and stops it
//! when the node stops, when it is switched off, when the system's
//! Tailscale comes online, or when an administrator's device policy
//! forbids it. A Headscale server is used by naming it with
//! `--login-server`.
//!
//! A machine with Tailscale installed uses that. One without gets a pinned,
//! checksum-verified Tailscale that matrix-node downloads for the owner
//! alone (see [`bundle`]), after showing what it will do and being told to
//! go ahead.

pub mod bundle;

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::cli::Context;
use crate::config::Config;
use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::exec::run_with_timeout;
use crate::fsutil;
use crate::paths::NodePaths;
use crate::policy::{self, Action};
use crate::reach::{parse_tailscale_status, TailscaleReach};

const STATUS_TIMEOUT: Duration = Duration::from_secs(3);
const DAEMON_READY: Duration = Duration::from_secs(15);
const DAEMON_STOP: Duration = Duration::from_secs(5);
/// How long `tailscale up` may wait for the owner to sign in.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const SOCKET_PATH_LIMIT: usize = 100;
/// Where Tailscale's programs are installed. Fixed paths, not `PATH`: the
/// daemon handles this machine's network identity.
const BIN_DIRS: [&str; 5] =
    ["/usr/bin", "/usr/sbin", "/usr/local/bin", "/usr/local/sbin", "/opt/homebrew/bin"];

const MACOS_APP_CLI: &str = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/// The two Tailscale programs, where they were found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Programs {
    pub cli: Option<PathBuf>,
    pub daemon: Option<PathBuf>,
    /// Set when the programs are the ones matrix-node installed itself;
    /// they are checked against this record before the daemon starts.
    pub bundle: Option<bundle::Bundle>,
}

impl Programs {
    /// The system's Tailscale when it is installed; otherwise the pinned
    /// one matrix-node installed, if it did.
    pub fn find(paths: &NodePaths, env: EnvLookup<'_>) -> Programs {
        let system = Programs::system(env);
        if system.daemon.is_some() && system.cli.is_some() {
            return system;
        }
        match bundle::Bundle::load(paths).filter(bundle::Bundle::in_safe_place) {
            Some(bundle) if bundle.cli().is_file() && bundle.daemon().is_file() => {
                Programs { cli: Some(bundle.cli()), daemon: Some(bundle.daemon()), bundle: Some(bundle) }
            }
            _ => system,
        }
    }

    fn system(env: EnvLookup<'_>) -> Programs {
        #[cfg(debug_assertions)]
        if let Some(dir) = env("MATRIX_NODE_TAILSCALE_BIN_DIR") {
            // Tests only: release builds look in the fixed system paths.
            let at = |name: &str| Some(Path::new(&dir).join(name)).filter(|path| path.is_file());
            return Programs { cli: at("tailscale"), daemon: at("tailscaled"), bundle: None };
        }
        #[cfg(not(debug_assertions))]
        let _ = env;
        let find =
            |name: &str| BIN_DIRS.iter().map(|dir| Path::new(dir).join(name)).find(|path| path.is_file());
        // The macOS app carries its own command-line program.
        let app = Some(PathBuf::from(MACOS_APP_CLI)).filter(|path| path.is_file());
        Programs { cli: find("tailscale").or(app), daemon: find("tailscaled"), bundle: None }
    }
}

/// The user-space daemon's own files.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TsPaths {
    pub dir: PathBuf,
}

impl TsPaths {
    pub fn new(paths: &NodePaths) -> TsPaths {
        TsPaths { dir: paths.state_dir.join("tailscale") }
    }

    pub fn socket(&self) -> PathBuf {
        self.dir.join("tailscaled.sock")
    }

    fn pid_file(&self) -> PathBuf {
        self.dir.join("tailscaled.pid")
    }

    fn prepare(&self) -> Result<()> {
        if self.socket().as_os_str().len() > SOCKET_PATH_LIMIT {
            return Err(Error::local(format!(
                "{} is too long a path for Tailscale's socket. Set MATRIX_NODE_STATE_DIR to a shorter directory.",
                self.dir.display()
            )));
        }
        fsutil::ensure_private_dir(&self.dir)
    }
}

/// `tailscale status` of the system daemon (`socket` = `None`) or of the
/// node's own. `None` when there is no daemon to ask.
pub fn status(cli: &Path, socket: Option<&Path>) -> Option<TailscaleReach> {
    let mut command = Command::new(cli);
    if let Some(socket) = socket {
        command.arg(format!("--socket={}", socket.display()));
    }
    command.args(["status", "--json", "--peers=false"]);
    // `tailscale status` exits non-zero when logged out but still prints JSON.
    parse_tailscale_status(&run_with_timeout(&mut command, STATUS_TIMEOUT).ok()?.stdout)
}

/// How this machine is on a tailnet, if it is: the system's Tailscale when
/// that is online, otherwise the node's own daemon.
pub fn reach(paths: &NodePaths, env: EnvLookup<'_>) -> Option<TailscaleReach> {
    let cli = Programs::find(paths, env).cli?;
    let system = status(&cli, None);
    if system.as_ref().is_some_and(|system| system.online) {
        return system;
    }
    let own = TsPaths::new(paths);
    let own = fsutil::is_real_dir(&own.dir).then(|| status(&cli, Some(&own.socket()))).flatten();
    own.or(system)
}

/// A running `tailscaled`, stopped when this is dropped.
pub struct Daemon {
    child: Child,
    pid_file: PathBuf,
}

impl Daemon {
    /// Starts the user-space daemon and waits until it answers.
    pub fn start(programs: &Programs, ts: &TsPaths) -> Result<Daemon> {
        let (Some(cli), Some(daemon)) = (&programs.cli, &programs.daemon) else {
            return Err(not_installed());
        };
        // A Tailscale matrix-node fetched is run only while it is still
        // byte for byte what was verified and recorded.
        if let Some(bundle) = &programs.bundle {
            bundle.verify()?;
        }
        ts.prepare()?;
        let mut command = Command::new(daemon);
        command
            .arg("--tun=userspace-networking")
            .arg(format!("--socket={}", ts.socket().display()))
            .arg(format!("--statedir={}", ts.dir.display()))
            // Any free port: the system's own tailscaled may hold the usual one.
            .arg("--port=0")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // Linux ends the daemon when this process dies, however it dies.
        #[cfg(target_os = "linux")]
        // SAFETY: prctl is async-signal-safe and only sets a flag on the
        // child before it becomes tailscaled.
        unsafe {
            std::os::unix::process::CommandExt::pre_exec(&mut command, || {
                libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                Ok(())
            });
        }
        let child =
            command.spawn().map_err(|err| Error::local(format!("tailscaled could not be started: {err}")))?;
        // Remembered so a later node can stop it if this one is killed.
        let _ = fsutil::write_private_atomic(&ts.pid_file(), format!("{}\n", child.id()).as_bytes());
        let mut daemon = Daemon { child, pid_file: ts.pid_file() };
        let deadline = Instant::now() + DAEMON_READY;
        while status(cli, Some(&ts.socket())).is_none() {
            if !daemon.alive() || Instant::now() >= deadline {
                return Err(Error::local(
                    "tailscaled did not come up in user-space mode. Check that this Tailscale version supports \
                     `--tun=userspace-networking`.",
                ));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        Ok(daemon)
    }

    pub fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        if let Ok(pid) = i32::try_from(self.child.id()) {
            // SAFETY: kill only sends a signal, to a child that has not
            // been reaped, so the id cannot have been reused. SIGTERM lets
            // tailscaled leave the tailnet cleanly.
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
        }
        let deadline = Instant::now() + DAEMON_STOP;
        while self.alive() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fsutil::remove_file_if_exists(&self.pid_file);
    }
}

/// Stops a daemon an earlier node started and never stopped (it was
/// killed). Only a process that is still `tailscaled` on this node's own
/// socket is signalled.
fn stop_left_over(ts: &TsPaths) {
    let Ok(Some(bytes)) = fsutil::read_private_file(&ts.pid_file(), 32) else {
        return;
    };
    let pid = String::from_utf8_lossy(&bytes).trim().parse::<i32>().ok().filter(|pid| *pid > 1);
    if let Some(pid) = pid {
        let mut ps = Command::new("ps");
        ps.args(["-o", "command=", "-p", &pid.to_string()]);
        let ours = run_with_timeout(&mut ps, STATUS_TIMEOUT)
            .is_ok_and(|output| output.stdout.contains(&format!("--socket={}", ts.socket().display())));
        if ours {
            // SAFETY: kill only sends a signal; the process was just
            // confirmed to be the daemon on this node's socket.
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
        }
    }
    let _ = fsutil::remove_file_if_exists(&ts.pid_file());
}

/// A tailnet makes this machine reachable from outside, so a device
/// policy must allow both Tailscale and remote access.
fn policy_allows(env: EnvLookup<'_>) -> Result<()> {
    let policy = policy::load(env);
    policy.check(Action::Tailscale)?;
    policy.check(Action::RemoteAccess)
}

fn not_installed() -> Error {
    Error::local(
        "Tailscale is not installed on this machine, and matrix-node has no build of it for this kind of \
         machine. Install it (https://tailscale.com/download), then run `matrix-node tailscale on` again. \
         matrix-node runs it in user-space mode and needs no root.",
    )
}

/// What the running node does about the user-space daemon, about once a
/// minute: keep it up exactly while it is wanted.
pub struct Upkeep<'a> {
    paths: NodePaths,
    env: EnvLookup<'a>,
    daemon: Option<Daemon>,
}

impl<'a> Upkeep<'a> {
    pub fn new(paths: &NodePaths, env: EnvLookup<'a>) -> Upkeep<'a> {
        Upkeep { paths: paths.clone(), env, daemon: None }
    }

    /// Returns whether the node's own daemon is running after this turn.
    pub fn tick(&mut self) -> bool {
        if !self.wanted() {
            if self.daemon.take().is_none() {
                let ts = TsPaths::new(&self.paths);
                if fsutil::is_real_dir(&ts.dir) {
                    stop_left_over(&ts);
                }
            }
            return false;
        }
        if self.daemon.as_mut().is_some_and(Daemon::alive) {
            return true;
        }
        let programs = Programs::find(&self.paths, self.env);
        let ts = TsPaths::new(&self.paths);
        // Someone else's daemon on our socket (a login in progress): leave
        // it; it ends by itself and the next turn takes over.
        if programs.cli.as_ref().is_some_and(|cli| status(cli, Some(&ts.socket())).is_some()) {
            self.daemon = None;
            return true;
        }
        self.daemon = Daemon::start(&programs, &ts).ok();
        self.daemon.is_some()
    }

    fn wanted(&self) -> bool {
        let enabled = Config::load(&self.paths, &|_| None).is_ok_and(|config| config.tailscale_userspace);
        if !enabled || policy_allows(self.env).is_err() {
            return false;
        }
        // Already on a tailnet through the system's Tailscale: one is enough.
        let system_online = Programs::find(&self.paths, self.env)
            .cli
            .and_then(|cli| status(&cli, None))
            .is_some_and(|system| system.online);
        !system_online
    }
}

/// How `matrix-node tailscale on` was asked to join.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct OnOptions {
    /// A coordination server named on the command line.
    pub login_server: Option<String>,
    /// A file holding a pre-auth key.
    pub auth_key_file: Option<PathBuf>,
    /// The pre-auth key arrives as one line on standard input.
    pub auth_key_stdin: bool,
    /// Sign in to the owner's own Tailscale account, not the network this
    /// machine was given when it was paired.
    pub own_account: bool,
    /// Do not ask before downloading or joining.
    pub yes: bool,
}

/// What `matrix-node tailscale ...` was asked to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TailscaleCommand {
    Status { json: bool },
    On(OnOptions),
    Off,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusReport {
    installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<TailscaleReach>,
    /// The owner switched the node's own Tailscale on.
    userspace_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    userspace: Option<TailscaleReach>,
    #[serde(skip_serializing_if = "Option::is_none")]
    login_server: Option<String>,
    policy_allows: bool,
}

impl StatusReport {
    fn to_text(&self) -> String {
        let line = |reach: &TailscaleReach| match (
            reach.online,
            reach.dns_name.as_deref().or(reach.ips.first().map(String::as_str)),
        ) {
            (true, Some(name)) => format!("online as {name}"),
            (true, None) => "online".to_string(),
            (false, _) => "not signed in or offline".to_string(),
        };
        let mut text = String::new();
        if !self.installed {
            text.push_str("Tailscale is not installed on this machine.\n");
        }
        if let Some(system) = &self.system {
            text.push_str(&format!("System Tailscale:      {}\n", line(system)));
        }
        let own = match (&self.userspace, self.userspace_enabled) {
            (Some(own), _) => line(own),
            (None, true) => "switched on; the running node starts it".to_string(),
            (None, false) => "off".to_string(),
        };
        text.push_str(&format!("matrix-node Tailscale: {own}\n"));
        if let Some(server) = &self.login_server {
            text.push_str(&format!("Login server:          {server}\n"));
        }
        if !self.policy_allows {
            text.push_str("Tailscale is disabled by this machine's device policy.\n");
        } else if self.installed
            && !self.userspace_enabled
            && !self.system.as_ref().is_some_and(|system| system.online)
        {
            text.push_str("To reach this machine from outside its network: matrix-node tailscale on\n");
        }
        text
    }
}

/// A Headscale (or other) coordination server: `https://host[:port]`.
pub fn normalize_login_server(raw: &str) -> Result<String> {
    let bad =
        || Error::usage("--login-server takes an https address, for example https://headscale.example.com.");
    let rest = raw.strip_prefix("https://").ok_or_else(bad)?;
    let host = rest.trim_end_matches('/');
    let valid = !host.is_empty()
        && host.len() <= 253
        && host.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b':'))
        && !host.starts_with(['.', '-', ':']);
    if !valid {
        return Err(bad());
    }
    Ok(format!("https://{host}"))
}

pub fn command(
    ctx: &Context<'_, '_>,
    command: &TailscaleCommand,
    input: &mut dyn std::io::BufRead,
    input_is_terminal: bool,
    out: &mut dyn std::io::Write,
) -> Result<()> {
    let mut programs = Programs::find(&ctx.paths, ctx.env);
    let ts = TsPaths::new(&ctx.paths);
    let text = match command {
        TailscaleCommand::Status { json } => {
            let own_socket = ts.socket();
            let report = StatusReport {
                installed: programs.cli.is_some() && programs.daemon.is_some(),
                system: programs.cli.as_ref().and_then(|cli| status(cli, None)),
                userspace_enabled: ctx.config.tailscale_userspace,
                userspace: programs
                    .cli
                    .as_ref()
                    .filter(|_| fsutil::is_real_dir(&ts.dir))
                    .and_then(|cli| status(cli, Some(&own_socket))),
                login_server: ctx.config.tailscale_login_server.clone(),
                policy_allows: policy_allows(ctx.env).is_ok(),
            };
            if *json {
                let mut text = serde_json::to_string_pretty(&report)
                    .map_err(|err| Error::local(format!("Could not encode the Tailscale status: {err}")))?;
                text.push('\n');
                text
            } else {
                report.to_text()
            }
        }
        TailscaleCommand::On(options) => {
            policy_allows(ctx.env)?;
            if let Some(system) =
                programs.cli.as_ref().and_then(|cli| status(cli, None)).filter(|system| system.online)
            {
                let name = system.dns_name.or_else(|| system.ips.first().cloned()).unwrap_or_default();
                return write(
                    out,
                    &format!(
                        "This machine is already on a tailnet through the system's Tailscale ({name}). \
                         Nothing was changed.\n"
                    ),
                );
            }
            if let Some(file) = &options.auth_key_file {
                if !fsutil::regular_file_exists(file)? {
                    return Err(Error::local(format!("{} is not a file.", file.display())));
                }
            }
            // What is missing, and where it would come from.
            let download = match (&programs.cli, &programs.daemon) {
                (Some(_), Some(_)) => None,
                _ => Some(bundle::pin(ctx.env).ok_or_else(not_installed)?),
            };
            // Which network: the one named now, else the one chosen before,
            // else the one this machine was given when it was paired.
            let mut saved = Config::load(&ctx.paths, &|_| None)?;
            let server = if options.own_account {
                None
            } else {
                options.login_server.clone().or(saved.tailscale_login_server.clone()).or_else(|| {
                    crate::node::NodeRecord::load(&ctx.paths)
                        .ok()
                        .flatten()
                        .and_then(|node| node.tailscale_login_server)
                })
            };
            // The owner sees what is about to happen and agrees to it.
            let mut plan = String::new();
            if let Some(pin) = &download {
                plan.push_str(&format!(
                    "Tailscale is not installed on this machine. matrix-node will download Tailscale {} from\n  \
                     {}\ncheck it against the checksum built into matrix-node, and install it for you only, in\n  \
                     {}\nNo root is needed and no system service is added.\n",
                    pin.version,
                    pin.url(),
                    bundle::default_dir(ctx.env)?.display()
                ));
            }
            match &server {
                Some(server) => {
                    plan.push_str(&format!("This machine will join the private network at {server}.\n"))
                }
                None => plan.push_str(
                    "This machine will join your own Tailscale network; Tailscale prints a sign-in link.\n",
                ),
            }
            plan.push_str(
                "Devices that network's access rules let through can then reach this machine's services, \
                 including ones that only listen on localhost.\n",
            );
            write(out, &plan)?;
            // A key on standard input is read before anything else: then
            // there is nobody to ask, so `--yes` has to say it instead.
            let typed_key = if options.auth_key_stdin {
                if !options.yes {
                    return Err(Error::usage(
                        "With --auth-key-stdin there is nobody to ask, so add --yes to confirm.",
                    ));
                }
                Some(read_key(input)?)
            } else {
                None
            };
            if !options.yes {
                if !input_is_terminal {
                    return Err(Error::local(
                        "Nothing was changed. Run `matrix-node tailscale on --yes` to confirm without being asked.",
                    ));
                }
                write(out, "Continue? [y/N] ")?;
                let mut answer = String::new();
                let _ = input.read_line(&mut answer);
                if !matches!(answer.trim(), "y" | "Y" | "yes" | "Yes") {
                    return write(out, "Nothing was changed.\n");
                }
            }
            if let Some(pin) = &download {
                let fetched = bundle::fetch(&ctx.paths, pin, &bundle::default_dir(ctx.env)?)?;
                programs = Programs {
                    cli: Some(fetched.cli()),
                    daemon: Some(fetched.daemon()),
                    bundle: Some(fetched),
                };
            }
            let Some(cli) = programs.cli.clone() else {
                return Err(not_installed());
            };
            // Saved from the file, not this run's view of it (see `power`).
            saved.tailscale_userspace = true;
            if options.own_account {
                saved.tailscale_login_server = None;
            } else if options.login_server.is_some() {
                saved.tailscale_login_server = options.login_server.clone();
            }
            saved.save(&ctx.paths)?;
            // A running node may already hold the daemon; otherwise one is
            // started for the sign-in and the node starts its own later.
            let _own = match status(&cli, Some(&ts.socket())) {
                Some(_) => None,
                None => Some(Daemon::start(&programs, &ts)?),
            };
            // A key that came on standard input goes into a private file
            // for the moment Tailscale needs it, never onto a command line.
            let key_file = match &typed_key {
                Some(key) => {
                    let file = ts.dir.join("auth-key");
                    fsutil::write_private_atomic(&file, key.as_bytes())?;
                    Some(RemoveOnDrop(file))
                }
                None => None,
            };
            let key_path = key_file.as_ref().map(|file| file.0.clone()).or(options.auth_key_file.clone());
            let mut up = Command::new(&cli);
            up.arg(format!("--socket={}", ts.socket().display())).arg("up");
            up.arg(format!(
                "--hostname={}",
                crate::hostinfo::HostReport::collect(&ctx.paths.config_dir).hostname
            ));
            if let Some(server) = &server {
                up.arg(format!("--login-server={server}"));
            }
            if let Some(file) = &key_path {
                // `file:` keeps the key out of the process list and the shell history.
                up.arg(format!("--auth-key=file:{}", file.display()));
            }
            up.arg(format!("--timeout={}s", LOGIN_TIMEOUT.as_secs()));
            // The sign-in link is Tailscale's to print, straight to the owner.
            let signed_in = up.stdin(Stdio::null()).status().is_ok_and(|status| status.success());
            drop(key_file);
            if !signed_in {
                return Err(Error::local(
                    "Tailscale sign-in did not finish. Run `matrix-node tailscale on` again to retry, or \
                     `matrix-node tailscale off` to switch it off.",
                ));
            }
            let reach = status(&cli, Some(&ts.socket()));
            let name = reach
                .and_then(|reach| reach.dns_name.or_else(|| reach.ips.first().cloned()))
                .map(|name| format!(" as {name}"))
                .unwrap_or_default();
            format!(
                "This machine is on the network{name}. The running node keeps it connected; start it with \
                 `matrix-node start` if it is not running.\n"
            )
        }
        TailscaleCommand::Off => {
            let mut saved = Config::load(&ctx.paths, &|_| None)?;
            saved.tailscale_userspace = false;
            saved.save(&ctx.paths)?;
            if let Some(cli) = programs.cli.as_ref().filter(|cli| status(cli, Some(&ts.socket())).is_some()) {
                let mut down = Command::new(cli);
                down.arg(format!("--socket={}", ts.socket().display())).arg("down");
                let _ = run_with_timeout(&mut down, STATUS_TIMEOUT);
            }
            "matrix-node's own Tailscale is off. A running node stops it within a minute. The system's Tailscale, \
             if any, was not touched.\n"
                .to_string()
        }
    };
    write(out, &text)
}

/// One line from standard input: a pre-auth key.
fn read_key(input: &mut dyn std::io::BufRead) -> Result<String> {
    let mut line = String::new();
    let read = std::io::BufRead::read_line(&mut std::io::Read::take(input, 1024), &mut line);
    let key = line.trim();
    let plausible =
        read.is_ok() && (8..=512).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_graphic());
    if !plausible {
        return Err(Error::local("No usable key arrived on standard input. Nothing was changed."));
    }
    Ok(key.to_string())
}

/// Removes a short-lived file when it goes out of scope.
struct RemoveOnDrop(PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = fsutil::remove_file_if_exists(&self.0);
    }
}

fn write(out: &mut dyn std::io::Write, text: &str) -> Result<()> {
    out.write_all(text.as_bytes()).map_err(|err| Error::local(format!("Could not write output: {err}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_login_server_is_an_https_host_and_nothing_else() {
        assert_eq!(
            normalize_login_server("https://headscale.example.com").unwrap(),
            "https://headscale.example.com"
        );
        assert_eq!(
            normalize_login_server("https://hs.example.com:8443/").unwrap(),
            "https://hs.example.com:8443"
        );
        for bad in [
            "http://headscale.example.com",
            "headscale.example.com",
            "https://",
            "https://host/path",
            "https://host --auth-key=x",
            "https://-host",
            "https://user@host",
        ] {
            assert_eq!(normalize_login_server(bad).unwrap_err().exit_code(), 2, "{bad}");
        }
    }

    #[test]
    fn the_daemons_files_live_under_the_nodes_state_and_long_paths_are_refused() {
        let paths = NodePaths {
            config_dir: PathBuf::from("/c"),
            state_dir: PathBuf::from("/home/ada/.local/state/matrix-node"),
            bin_dir: PathBuf::from("/b"),
        };
        let ts = TsPaths::new(&paths);
        assert_eq!(ts.socket(), Path::new("/home/ada/.local/state/matrix-node/tailscale/tailscaled.sock"));
        let deep = TsPaths { dir: PathBuf::from(format!("/{}", "d".repeat(100))) };
        assert!(deep.prepare().unwrap_err().to_string().contains("too long a path"));
    }

    #[test]
    fn the_status_text_points_at_the_next_step() {
        let online = TailscaleReach {
            online: true,
            ips: vec!["100.64.0.7".into()],
            dns_name: Some("pi.tail.ts.net".into()),
        };
        let base = StatusReport {
            installed: true,
            system: None,
            userspace_enabled: false,
            userspace: None,
            login_server: None,
            policy_allows: true,
        };
        let text = base.to_text();
        assert!(
            text.contains("matrix-node Tailscale: off") && text.contains("matrix-node tailscale on"),
            "{text}"
        );

        let on = StatusReport {
            userspace_enabled: true,
            userspace: Some(online.clone()),
            login_server: Some("https://hs.example.com".into()),
            ..base
        };
        let text = on.to_text();
        assert!(text.contains("matrix-node Tailscale: online as pi.tail.ts.net"), "{text}");
        assert!(
            text.contains("Login server:          https://hs.example.com")
                && !text.contains("tailscale on\n"),
            "{text}"
        );

        let system = StatusReport {
            system: Some(online),
            userspace: None,
            userspace_enabled: false,
            login_server: None,
            ..on
        };
        assert!(!system.to_text().contains("tailscale on"), "already reachable: {}", system.to_text());

        let blocked = StatusReport { policy_allows: false, installed: false, system: None, ..system };
        let text = blocked.to_text();
        assert!(
            text.contains("not installed") && text.contains("disabled by this machine's device policy"),
            "{text}"
        );
    }
}
