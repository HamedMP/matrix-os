//! Keeps matrix-node running without root (spec 2798 §3.1): a
//! `systemd --user` unit on Linux, a launchd user agent on macOS, and a
//! built-in supervisor where neither exists (containers, Alpine, WSL without
//! systemd). Everything is written under the owner's home.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::exec::{run_with_timeout, ToolError, ToolOutput};
use crate::fsutil;
use crate::paths::NodePaths;

pub const SYSTEMD_UNIT: &str = "matrix-node.service";
pub const LAUNCHD_LABEL: &str = "com.matrixos.node";
/// Set for the launchd agent, which cannot filter restarts by exit status.
pub const SERVICE_ENV: &str = "MATRIX_NODE_SERVICE";
const TOOL_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Manager {
    Systemd,
    Launchd,
    /// No user service manager: matrix-node supervises itself.
    Builtin,
}

impl Manager {
    pub fn describe(self) -> &'static str {
        match self {
            Manager::Systemd => "a systemd user service",
            Manager::Launchd => "a launchd user agent",
            Manager::Builtin => "its own background supervisor",
        }
    }
}

/// Runs system tools. A trait so tests can record calls instead of touching
/// the real service manager.
pub trait Runner {
    fn run(&mut self, program: &str, args: &[&str]) -> std::result::Result<ToolOutput, ToolError>;
}

pub struct SystemRunner;

impl Runner for SystemRunner {
    fn run(&mut self, program: &str, args: &[&str]) -> std::result::Result<ToolOutput, ToolError> {
        run_with_timeout(Command::new(program).args(args), TOOL_TIMEOUT)
    }
}

/// Picks the service manager. `MATRIX_NODE_SERVICE_MANAGER` (`systemd`,
/// `launchd` or `none`) overrides detection, for hosts where the system
/// tools exist but do not work (some containers).
pub fn detect(env: EnvLookup<'_>, os: &str, runner: &mut dyn Runner) -> Result<Manager> {
    match env("MATRIX_NODE_SERVICE_MANAGER").as_deref() {
        Some("systemd") => return Ok(Manager::Systemd),
        Some("launchd") => return Ok(Manager::Launchd),
        Some("none") => return Ok(Manager::Builtin),
        Some("auto") | None => {}
        Some(other) => {
            return Err(Error::local(format!(
                "MATRIX_NODE_SERVICE_MANAGER is `{other}`; use systemd, launchd, none or auto."
            )));
        }
    }
    if os == "macos" {
        return Ok(Manager::Launchd);
    }
    // A user manager that answers is the only reliable sign: the binary can
    // exist where no user session bus does.
    let usable = runner.run("systemctl", &["--user", "show-environment"]).is_ok_and(|output| output.success);
    Ok(if usable { Manager::Systemd } else { Manager::Builtin })
}

fn home(env: EnvLookup<'_>) -> Result<PathBuf> {
    env("HOME").map(PathBuf::from).filter(|path| path.is_absolute()).ok_or_else(|| {
        Error::local("HOME is not set to an absolute path, so the service files cannot be placed.")
    })
}

pub fn systemd_unit_path(env: EnvLookup<'_>) -> Result<PathBuf> {
    let base = match env("XDG_CONFIG_HOME").map(PathBuf::from).filter(|path| path.is_absolute()) {
        Some(base) => base,
        None => home(env)?.join(".config"),
    };
    Ok(base.join("systemd/user").join(SYSTEMD_UNIT))
}

pub fn launchd_plist_path(env: EnvLookup<'_>) -> Result<PathBuf> {
    Ok(home(env)?.join("Library/LaunchAgents").join(format!("{LAUNCHD_LABEL}.plist")))
}

/// The service gets the directories this command resolved, spelled out.
/// A service manager does not see the shell's `XDG_*` or `MATRIX_NODE_*`
/// variables, and a node that resolved different directories would start
/// unpaired and hold its lock where `status` and `disconnect` never look.
fn passed_env(paths: &NodePaths, env: EnvLookup<'_>) -> Vec<(&'static str, String)> {
    let dir = |path: &Path| path.to_string_lossy().into_owned();
    let mut passed = vec![
        ("MATRIX_NODE_CONFIG_DIR", dir(&paths.config_dir)),
        ("MATRIX_NODE_STATE_DIR", dir(&paths.state_dir)),
        ("MATRIX_NODE_BIN_DIR", dir(&paths.bin_dir)),
    ];
    if let Some(value) = env("MATRIX_NODE_ALLOW_ROOT") {
        passed.push(("MATRIX_NODE_ALLOW_ROOT", value));
    }
    passed
}

/// Unit files have their own quoting rules. Rather than escape, only accept
/// values that need none; anything else is refused with a clear message.
fn is_unit_safe(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-' | b'+' | b'@' | b':'))
}

pub fn systemd_unit(paths: &NodePaths, env: EnvLookup<'_>) -> Result<String> {
    let binary = paths.binary();
    let binary = binary.to_str().filter(|path| is_unit_safe(path)).ok_or_else(|| {
        Error::local(format!(
            "{} has characters a systemd unit cannot hold safely. Install matrix-node under a plain path.",
            binary.display()
        ))
    })?;
    let mut environment = String::new();
    for (name, value) in passed_env(paths, env) {
        if !is_unit_safe(&value) {
            return Err(Error::local(format!("{name} has characters a systemd unit cannot hold safely.")));
        }
        environment.push_str(&format!("Environment={name}={value}\n"));
    }
    Ok(format!(
        "[Unit]\n\
         Description=Matrix OS compute node\n\
         Documentation=https://matrix-os.com/docs/compute/add-any-machine\n\
         After=network-online.target\n\
         Wants=network-online.target\n\
         \n\
         [Service]\n\
         Type=simple\n\
         ExecStart={binary} run\n\
         {environment}\
         # Only the node itself is stopped. The terminal engine it started,\n\
         # and the owner's programs running in it, are left alone.\n\
         KillMode=process\n\
         Restart=always\n\
         RestartSec=5\n\
         # Exit 3 means the owner removed this machine: do not start it again.\n\
         RestartPreventExitStatus=3\n\
         NoNewPrivileges=yes\n\
         \n\
         [Install]\n\
         WantedBy=default.target\n"
    ))
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn launchd_plist(paths: &NodePaths, env: EnvLookup<'_>) -> String {
    let (binary, log_file) = (paths.binary(), paths.log_file());
    let mut variables = format!("    <key>{SERVICE_ENV}</key><string>launchd</string>\n");
    for (name, value) in passed_env(paths, env) {
        variables.push_str(&format!("    <key>{name}</key><string>{}</string>\n", xml_escape(&value)));
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
         <plist version=\"1.0\">\n\
         <dict>\n\
         \x20 <key>Label</key><string>{LAUNCHD_LABEL}</string>\n\
         \x20 <key>ProgramArguments</key>\n\
         \x20 <array><string>{binary}</string><string>run</string></array>\n\
         \x20 <key>EnvironmentVariables</key>\n\
         \x20 <dict>\n{variables}  </dict>\n\
         \x20 <key>RunAtLoad</key><true/>\n\
         \x20 <key>KeepAlive</key>\n\
         \x20 <dict><key>SuccessfulExit</key><false/></dict>\n\
         \x20 <key>ThrottleInterval</key><integer>10</integer>\n\
         \x20 <key>ProcessType</key><string>Background</string>\n\
         \x20 <key>AbandonProcessGroup</key><true/>\n\
         \x20 <key>StandardErrorPath</key><string>{log}</string>\n\
         </dict>\n\
         </plist>\n",
        binary = xml_escape(&binary.to_string_lossy()),
        log = xml_escape(&log_file.to_string_lossy()),
    )
}

/// Everything the service operations need about this machine.
pub struct ServiceEnv<'a> {
    pub paths: &'a NodePaths,
    pub env: EnvLookup<'a>,
    pub uid: u32,
    pub runner: &'a mut dyn Runner,
}

fn allows_root(env: EnvLookup<'_>) -> bool {
    env("MATRIX_NODE_ALLOW_ROOT").as_deref() == Some("1")
}

fn tool_failed(what: &str, outcome: std::result::Result<ToolOutput, ToolError>) -> Result<()> {
    match outcome {
        Ok(output) if output.success => Ok(()),
        Ok(output) => {
            let reason = output.stderr.lines().next().unwrap_or("no reason given").trim().to_string();
            Err(Error::local(format!("Could not {what}: {reason}")))
        }
        Err(ToolError::TimedOut) => {
            Err(Error::local(format!("Could not {what}: the system tool did not answer.")))
        }
        Err(ToolError::NotRunnable(reason)) => Err(Error::local(format!("Could not {what}: {reason}"))),
    }
}

fn write_service_file(path: &Path, content: &str) -> Result<()> {
    let dir =
        path.parent().ok_or_else(|| Error::local(format!("{} has no parent directory.", path.display())))?;
    std::fs::create_dir_all(dir).map_err(|err| Error::io("create", dir, err))?;
    fsutil::write_atomic(path, content.as_bytes(), 0o644)
}

/// Registers and starts the service. Returns notes for the owner (for
/// example, that the node will not survive a logout).
pub fn install(service: &mut ServiceEnv<'_>, manager: Manager) -> Result<Vec<String>> {
    let mut notes = Vec::new();
    match manager {
        Manager::Systemd => {
            let unit = systemd_unit(service.paths, service.env)?;
            write_service_file(&systemd_unit_path(service.env)?, &unit)?;
            tool_failed("reload systemd", service.runner.run("systemctl", &["--user", "daemon-reload"]))?;
            tool_failed(
                "start the matrix-node service",
                service.runner.run("systemctl", &["--user", "enable", "--now", SYSTEMD_UNIT]),
            )?;
            // Lingering keeps user services alive after logout. It needs
            // polkit's consent, which some systems withhold; that is not an
            // install failure, but the owner must know.
            let lingering = crate::reach::login_name(service.env).is_some_and(|user| {
                service.runner.run("loginctl", &["enable-linger", &user]).is_ok_and(|o| o.success)
            });
            if !lingering {
                notes.push(
                    "This system did not allow matrix-node to keep running after you log out. \
                     To allow it, run: sudo loginctl enable-linger \"$USER\""
                        .to_string(),
                );
            }
        }
        Manager::Launchd => {
            let plist_path = launchd_plist_path(service.env)?;
            fsutil::ensure_private_dir(&service.paths.state_dir)?;
            write_service_file(&plist_path, &launchd_plist(service.paths, service.env))?;
            let plist = plist_path.to_string_lossy().into_owned();
            // Replace any earlier registration; "not loaded" is the normal case.
            let _ = bootout(service);
            let gui =
                service.runner.run("launchctl", &["bootstrap", &format!("gui/{}", service.uid), &plist]);
            if !gui.as_ref().is_ok_and(|output| output.success) {
                // No graphical login (a Mac mini reached over SSH): use the
                // per-user domain instead.
                tool_failed(
                    "start the matrix-node agent",
                    service.runner.run("launchctl", &["bootstrap", &format!("user/{}", service.uid), &plist]),
                )?;
                notes.push(
                    "No desktop session was found, so matrix-node starts when this user's services start."
                        .to_string(),
                );
            }
        }
        Manager::Builtin => {
            crate::supervise::start(service.paths, allows_root(service.env))?;
            notes.push(
                "This system has no user service manager, so matrix-node runs under its own supervisor. \
                 After a reboot, start it again with `matrix-node start`."
                    .to_string(),
            );
        }
    }
    Ok(notes)
}

fn bootout(service: &mut ServiceEnv<'_>) -> bool {
    ["gui", "user"].iter().any(|domain| {
        let target = format!("{domain}/{}/{LAUNCHD_LABEL}", service.uid);
        service.runner.run("launchctl", &["bootout", &target]).is_ok_and(|output| output.success)
    })
}

pub fn start(service: &mut ServiceEnv<'_>, manager: Manager) -> Result<()> {
    match manager {
        Manager::Systemd => tool_failed(
            "start the matrix-node service",
            service.runner.run("systemctl", &["--user", "start", SYSTEMD_UNIT]),
        ),
        Manager::Launchd => {
            let plist = launchd_plist_path(service.env)?;
            if !fsutil::regular_file_exists(&plist)? {
                return Err(Error::local(
                    "matrix-node is not installed as a service. Run `matrix-node install`.",
                ));
            }
            let plist = plist.to_string_lossy().into_owned();
            // An agent that exited by itself (a revoked node ends with
            // success, so launchd leaves it alone) is still registered:
            // bootstrap would refuse it, so start that one with kickstart.
            let started = ["gui", "user"].iter().any(|domain| {
                let target = format!("{domain}/{}", service.uid);
                let job = format!("{target}/{LAUNCHD_LABEL}");
                service
                    .runner
                    .run("launchctl", &["bootstrap", &target, &plist])
                    .is_ok_and(|output| output.success)
                    || service
                        .runner
                        .run("launchctl", &["kickstart", &job])
                        .is_ok_and(|output| output.success)
            });
            if started {
                Ok(())
            } else {
                Err(Error::local("Could not start the matrix-node agent. Check `launchctl print gui/$UID`."))
            }
        }
        Manager::Builtin => crate::supervise::start(service.paths, allows_root(service.env)),
    }
}

/// Stops the running node. Stopping one that is not running is success.
pub fn stop(service: &mut ServiceEnv<'_>, manager: Manager) -> Result<()> {
    match manager {
        Manager::Systemd => tool_failed(
            "stop the matrix-node service",
            service.runner.run("systemctl", &["--user", "stop", SYSTEMD_UNIT]),
        ),
        Manager::Launchd => {
            bootout(service);
            Ok(())
        }
        Manager::Builtin => crate::supervise::stop(service.paths),
    }
}

/// Restarts the node so it picks up a new binary.
pub fn restart(service: &mut ServiceEnv<'_>, manager: Manager) -> Result<()> {
    match manager {
        Manager::Systemd => tool_failed(
            "restart the matrix-node service",
            service.runner.run("systemctl", &["--user", "restart", SYSTEMD_UNIT]),
        ),
        Manager::Launchd => {
            let restarted = ["gui", "user"].iter().any(|domain| {
                let target = format!("{domain}/{}/{LAUNCHD_LABEL}", service.uid);
                service
                    .runner
                    .run("launchctl", &["kickstart", "-k", &target])
                    .is_ok_and(|output| output.success)
            });
            if restarted {
                Ok(())
            } else {
                Err(Error::local("Could not restart the matrix-node agent."))
            }
        }
        Manager::Builtin => crate::supervise::request_restart(service.paths),
    }
}

/// Stops the service and removes its registration. Leaves the binary and
/// every file under the owner's home alone; the caller decides those.
///
/// `service_file` is the unit file or plist the install record names. That
/// exact file is the one removed: the path is never worked out again from
/// the environment, which may have changed since install.
pub fn uninstall(service: &mut ServiceEnv<'_>, manager: Manager, service_file: Option<&Path>) -> Result<()> {
    match manager {
        Manager::Systemd => {
            let Some(unit) = service_file else {
                return Ok(());
            };
            if fsutil::regular_file_exists(unit)? {
                // The unit file is removed only once systemd has let go of
                // it. Otherwise an enabled service would be left pointing at
                // a binary that uninstall is about to delete.
                tool_failed(
                    "stop the matrix-node service, so nothing was removed",
                    service.runner.run("systemctl", &["--user", "disable", "--now", SYSTEMD_UNIT]),
                )?;
                fsutil::remove_file_if_exists(unit)?;
                // The unit is gone either way; a failed reload only delays
                // systemd noticing.
                let _ = service.runner.run("systemctl", &["--user", "daemon-reload"]);
            } else {
                // The owner deleted the unit file, but systemd may still
                // have the service loaded and enabled. Nothing is left to
                // protect, so a refusal (the unit is unknown) is fine.
                let _ = service.runner.run("systemctl", &["--user", "disable", "--now", SYSTEMD_UNIT]);
                let _ = service.runner.run("systemctl", &["--user", "daemon-reload"]);
            }
            Ok(())
        }
        Manager::Launchd => {
            // "Not loaded" is the normal answer for a stopped agent, so the
            // bootout result alone proves nothing: ask launchd what it has.
            bootout(service);
            // Only launchd saying it cannot find the service, for both
            // domains, proves it is gone. A probe that could not run, timed
            // out or failed for another reason (permissions, a bad domain)
            // proves nothing, so it counts as still loaded.
            let confirmed_gone = ["gui", "user"].iter().all(|domain| {
                let target = format!("{domain}/{}/{LAUNCHD_LABEL}", service.uid);
                matches!(
                    service.runner.run("launchctl", &["print", &target]),
                    // A machine reached only over SSH has no `gui` domain at all.
                    Ok(output) if !output.success && {
                        let said = output.stderr.to_lowercase();
                        said.contains("could not find service") || said.contains("could not find domain")
                    }
                )
            });
            if !confirmed_gone {
                return Err(Error::local(
                    "Could not stop the matrix-node agent, so nothing was removed. Try again, or run \
                     `launchctl bootout gui/$UID/com.matrixos.node`.",
                ));
            }
            match service_file {
                Some(plist) => fsutil::remove_file_if_exists(plist),
                None => Ok(()),
            }
        }
        Manager::Builtin => crate::supervise::stop(service.paths),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::env::testing::env_of;

    #[derive(Default)]
    struct FakeRunner {
        calls: Vec<String>,
        /// Commands (by prefix) that fail.
        failing: Vec<&'static str>,
        /// What a failing command prints; a bus error unless set.
        stderr: &'static str,
    }

    const NOT_FOUND: &str =
        "Bad request.\nCould not find service \"com.matrixos.node\" in domain for user gui: 501\n";

    impl Runner for FakeRunner {
        fn run(&mut self, program: &str, args: &[&str]) -> std::result::Result<ToolOutput, ToolError> {
            let line = format!("{program} {}", args.join(" "));
            let fails = self.failing.iter().any(|prefix| line.starts_with(prefix));
            self.calls.push(line);
            Ok(ToolOutput {
                success: !fails,
                stdout: String::new(),
                stderr: if self.stderr.is_empty() { "Failed to connect to bus\n" } else { self.stderr }
                    .into(),
            })
        }
    }

    fn ada() -> NodePaths {
        NodePaths {
            config_dir: PathBuf::from("/home/ada/.config/matrix-node"),
            state_dir: PathBuf::from("/home/ada/.local/state/matrix-node"),
            bin_dir: PathBuf::from("/home/ada/.local/bin"),
        }
    }

    fn paths(root: &Path) -> NodePaths {
        NodePaths {
            config_dir: root.join("config"),
            state_dir: root.join("state"),
            bin_dir: root.join("bin"),
        }
    }

    #[test]
    fn detection_prefers_the_override_then_the_platform_then_a_working_systemd() {
        let mut runner = FakeRunner::default();
        let none = env_of(&[]);
        assert_eq!(detect(&none, "linux", &mut runner).unwrap(), Manager::Systemd);
        assert_eq!(runner.calls, vec!["systemctl --user show-environment"]);
        assert_eq!(detect(&none, "macos", &mut runner).unwrap(), Manager::Launchd);

        let mut broken = FakeRunner { failing: vec!["systemctl"], ..Default::default() };
        assert_eq!(detect(&none, "linux", &mut broken).unwrap(), Manager::Builtin);

        for (value, expected) in
            [("none", Manager::Builtin), ("systemd", Manager::Systemd), ("launchd", Manager::Launchd)]
        {
            let env = env_of(&[("MATRIX_NODE_SERVICE_MANAGER", value)]);
            assert_eq!(detect(&env, "linux", &mut FakeRunner::default()).unwrap(), expected);
        }
        let bad = env_of(&[("MATRIX_NODE_SERVICE_MANAGER", "upstart")]);
        assert!(detect(&bad, "linux", &mut FakeRunner::default()).is_err());
    }

    #[test]
    fn the_systemd_unit_restarts_except_after_revocation_and_never_asks_for_root() {
        // No overrides in the environment: the unit must still name every
        // directory, because systemd will not see this shell's variables.
        let unit = systemd_unit(&ada(), &env_of(&[("XDG_STATE_HOME", "/elsewhere")])).unwrap();
        assert!(unit.contains("ExecStart=/home/ada/.local/bin/matrix-node run\n"), "{unit}");
        assert!(
            unit.contains("Environment=MATRIX_NODE_CONFIG_DIR=/home/ada/.config/matrix-node\n"),
            "{unit}"
        );
        assert!(
            unit.contains("Environment=MATRIX_NODE_STATE_DIR=/home/ada/.local/state/matrix-node\n"),
            "{unit}"
        );
        assert!(unit.contains("Environment=MATRIX_NODE_BIN_DIR=/home/ada/.local/bin\n"), "{unit}");
        assert!(unit.contains("Restart=always\n"));
        // Stopping the node must not take the owner's terminals with it.
        assert!(unit.contains("\nKillMode=process\n"), "{unit}");
        assert!(unit.contains("RestartPreventExitStatus=3\n"));
        assert!(unit.contains("WantedBy=default.target\n"));
        assert!(!unit.contains("User=") && !unit.to_lowercase().contains("sudo"));
    }

    #[test]
    fn unit_values_that_would_need_quoting_are_refused() {
        let none = env_of(&[]);
        for path in ["/home/ada lovelace/bin", "/home/a/%h", "/x/$(reboot)", "/x\n/y"] {
            let odd = NodePaths { bin_dir: PathBuf::from(path), ..ada() };
            assert!(systemd_unit(&odd, &none).is_err(), "{path:?}");
        }
        let spaced = NodePaths { config_dir: PathBuf::from("/tmp/a b"), ..ada() };
        assert!(systemd_unit(&spaced, &none).is_err());
    }

    #[test]
    fn the_launchd_plist_escapes_xml_and_marks_the_service() {
        let paths = NodePaths {
            config_dir: PathBuf::from("/Users/a&b/cfg"),
            state_dir: PathBuf::from("/Users/a&b/state"),
            bin_dir: PathBuf::from("/Users/a&b/<bin>"),
        };
        let plist = launchd_plist(&paths, &env_of(&[]));
        assert!(
            plist.contains("<string>/Users/a&amp;b/&lt;bin&gt;/matrix-node</string><string>run</string>"),
            "{plist}"
        );
        assert!(plist.contains("<key>MATRIX_NODE_SERVICE</key><string>launchd</string>"), "{plist}");
        assert!(
            plist.contains("<key>MATRIX_NODE_CONFIG_DIR</key><string>/Users/a&amp;b/cfg</string>"),
            "{plist}"
        );
        assert!(plist.contains("<key>SuccessfulExit</key><false/>"), "{plist}");
        assert!(plist.contains("<key>AbandonProcessGroup</key><true/>"), "{plist}");
        assert!(plist.contains("<key>Label</key><string>com.matrixos.node</string>"), "{plist}");
        assert!(plist.starts_with("<?xml") && plist.trim_end().ends_with("</plist>"));
    }

    #[test]
    fn systemd_install_writes_the_unit_enables_it_and_reports_missing_linger() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let home = root.path().to_str().unwrap().to_string();
        let env = env_of(&[("HOME", &home), ("USER", "ada")]);
        let mut runner = FakeRunner { failing: vec!["loginctl"], ..Default::default() };
        let notes = install(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 1000, runner: &mut runner },
            Manager::Systemd,
        )
        .unwrap();
        let unit_path = root.path().join(".config/systemd/user/matrix-node.service");
        assert!(std::fs::read_to_string(&unit_path).unwrap().contains("ExecStart="));
        assert_eq!(
            runner.calls,
            vec![
                "systemctl --user daemon-reload",
                "systemctl --user enable --now matrix-node.service",
                "loginctl enable-linger ada"
            ]
        );
        assert_eq!(notes.len(), 1);
        assert!(notes[0].contains("enable-linger"), "{notes:?}");

        let mut runner = FakeRunner::default();
        uninstall(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 1000, runner: &mut runner },
            Manager::Systemd,
            Some(&unit_path),
        )
        .unwrap();
        assert!(!unit_path.exists());
        assert_eq!(
            runner.calls,
            vec!["systemctl --user disable --now matrix-node.service", "systemctl --user daemon-reload"]
        );
        // The unit file is already gone: systemd is still told to let go.
        let mut runner = FakeRunner::default();
        uninstall(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 1000, runner: &mut runner },
            Manager::Systemd,
            Some(&unit_path),
        )
        .unwrap();
        assert_eq!(
            runner.calls,
            vec!["systemctl --user disable --now matrix-node.service", "systemctl --user daemon-reload"]
        );
    }

    #[test]
    fn a_failed_systemd_start_is_reported_with_the_tools_reason() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let home = root.path().to_str().unwrap().to_string();
        let env = env_of(&[("HOME", &home)]);
        let mut runner = FakeRunner { failing: vec!["systemctl --user enable"], ..Default::default() };
        let err = install(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 1000, runner: &mut runner },
            Manager::Systemd,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Failed to connect to bus"), "{err}");
    }

    #[test]
    fn launchd_start_kickstarts_an_agent_that_is_still_registered() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let home = root.path().to_str().unwrap().to_string();
        let env = env_of(&[("HOME", &home)]);
        install(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut FakeRunner::default() },
            Manager::Launchd,
        )
        .unwrap();
        // A revoked node exited by itself: launchd still has the agent, so
        // bootstrap refuses and only kickstart can start it again.
        let mut runner = FakeRunner { failing: vec!["launchctl bootstrap"], ..Default::default() };
        start(&mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut runner }, Manager::Launchd)
            .unwrap();
        assert_eq!(runner.calls.last().unwrap(), "launchctl kickstart gui/501/com.matrixos.node");

        // Neither works: the owner is told, nothing is claimed.
        let mut dead =
            FakeRunner { failing: vec!["launchctl bootstrap", "launchctl kickstart"], ..Default::default() };
        assert!(start(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut dead },
            Manager::Launchd
        )
        .is_err());
    }

    #[test]
    fn launchd_install_falls_back_to_the_user_domain_without_a_desktop_session() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let home = root.path().to_str().unwrap().to_string();
        let env = env_of(&[("HOME", &home)]);
        let mut runner = FakeRunner {
            failing: vec!["launchctl bootout", "launchctl bootstrap gui/"],
            ..Default::default()
        };
        let notes = install(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut runner },
            Manager::Launchd,
        )
        .unwrap();
        let plist = root.path().join("Library/LaunchAgents/com.matrixos.node.plist");
        assert!(plist.exists());
        let plist = plist.to_str().unwrap();
        assert_eq!(
            runner.calls,
            vec![
                "launchctl bootout gui/501/com.matrixos.node".to_string(),
                "launchctl bootout user/501/com.matrixos.node".to_string(),
                format!("launchctl bootstrap gui/501 {plist}"),
                format!("launchctl bootstrap user/501 {plist}"),
            ]
        );
        assert_eq!(notes.len(), 1);

        // launchd still reports the agent after bootout: nothing is removed.
        let mut stuck = FakeRunner { failing: vec!["launchctl bootout"], ..Default::default() };
        let err = uninstall(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut stuck },
            Manager::Launchd,
            Some(Path::new(plist)),
        )
        .unwrap_err();
        assert!(err.to_string().contains("nothing was removed"), "{err}");
        assert!(Path::new(plist).exists());

        // launchd answers, but not with "no such service" (a permission or
        // domain error): that proves nothing, so nothing is removed.
        let mut unclear = FakeRunner { failing: vec!["launchctl"], ..Default::default() };
        assert!(uninstall(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut unclear },
            Manager::Launchd,
            Some(Path::new(plist)),
        )
        .is_err());
        assert!(Path::new(plist).exists());

        let mut runner =
            FakeRunner { failing: vec!["launchctl print"], stderr: NOT_FOUND, ..Default::default() };
        uninstall(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut runner },
            Manager::Launchd,
            Some(Path::new(plist)),
        )
        .unwrap();
        assert!(!Path::new(plist).exists());
        assert_eq!(
            runner.calls,
            vec![
                "launchctl bootout gui/501/com.matrixos.node",
                "launchctl print gui/501/com.matrixos.node",
                "launchctl print user/501/com.matrixos.node",
            ]
        );
    }

    #[test]
    fn systemd_uninstall_keeps_the_unit_when_the_service_cannot_be_stopped() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let home = root.path().to_str().unwrap().to_string();
        let env = env_of(&[("HOME", &home), ("USER", "ada")]);
        install(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 1000, runner: &mut FakeRunner::default() },
            Manager::Systemd,
        )
        .unwrap();
        let unit_path = root.path().join(".config/systemd/user/matrix-node.service");
        let mut no_bus = FakeRunner { failing: vec!["systemctl --user disable"], ..Default::default() };
        let err = uninstall(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 1000, runner: &mut no_bus },
            Manager::Systemd,
            Some(&unit_path),
        )
        .unwrap_err();
        assert!(err.to_string().contains("nothing was removed"), "{err}");
        assert!(root.path().join(".config/systemd/user/matrix-node.service").exists());
    }

    #[test]
    fn restart_uses_each_managers_own_verb() {
        let root = tempfile::tempdir().unwrap();
        let paths = paths(root.path());
        let env = env_of(&[("HOME", "/home/ada")]);
        let mut runner = FakeRunner::default();
        restart(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut runner },
            Manager::Systemd,
        )
        .unwrap();
        restart(
            &mut ServiceEnv { paths: &paths, env: &env, uid: 501, runner: &mut runner },
            Manager::Launchd,
        )
        .unwrap();
        assert_eq!(
            runner.calls,
            vec![
                "systemctl --user restart matrix-node.service",
                "launchctl kickstart -k gui/501/com.matrixos.node"
            ]
        );
    }
}
