//! Command-line entry point. Parsing is separate from running so both can be
//! tested without a process.

use std::ffi::OsString;
use std::io::{Read, Write};

use serde::Serialize;
use serde_json::json;

use crate::capacity::{self, Monitor};
use crate::config::{Channel, Config};
use crate::daemon::{self, Phase, RunState};
use crate::enroll::Transport;
use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::health;
use crate::install;
use crate::log::{Level, Logger};
use crate::node::NodeRecord;
use crate::pairing::{self, PairOptions};
use crate::paths::NodePaths;
use crate::privilege;
use crate::supervise;
use crate::updater::{self, UpdateOptions};
use crate::validate;

const HELP: &str = "\
matrix-node: lightweight Matrix OS compute node

Usage: matrix-node [--allow-root] <command> [options]

Commands:
  pair [--pair CODE | --pair-stdin] [--qr] [--tailscale] [--matrix-network] [--json]
                    Add this machine to your Matrix (alias: join).
                    --matrix-network also asks to join Matrix's private
                    network, so it is reachable without a Tailscale account
  status [--json]   Show whether this machine is paired and where its files live
  run               Stay connected: report capacity and health until stopped
  health [--json]   Run the five readiness checks and say how to fix what fails
  capacity [--json] Show memory, pressure, CPU, disk and power headroom right now
  disconnect --yes [--local]
                    Remove this machine from your Matrix and revoke its key
  install           Keep matrix-node running as your own service (no root)
  start | stop      Start or stop the installed service
  uninstall --yes [--keep-pairing]
                    Remove the service and the binary; your files stay
  update [--channel stable|preview] [--wait SECONDS]
                    Install the newest signed release; goes back by itself if
                    the new version is not healthy within the wait (default 30)
  rollback          Go back to the version that ran before the last update
  power [--json] [--keep-awake-ac on|off]
                    Show the power source; keep this machine awake while
                    it is plugged in and the node runs
  panes [--json]    List your running tmux, zellij and herdr sessions
  panes read ID [--lines N]
  panes input ID    Type what arrives on standard input into a tmux pane
  panes resize ID COLS ROWS
                    Use a running tmux pane where it is; nothing is restarted
  tailscale [--json]
  tailscale on [--yes] [--login-server URL | --own-account]
               [--auth-key-file PATH | --auth-key-stdin]
  tailscale off     Reach this machine from outside its network: run
                    Tailscale in user-space mode, without root. Downloads a
                    pinned, verified Tailscale if none is installed, after
                    showing what it will do and asking (--yes skips asking)
  host [--json]     Show whether this machine is a full Matrix computer
  host request [--yes] | withdraw
                    Ask Matrix to make this machine a full computer (you
                    approve it in Matrix), or stop asking
  computer [--json] Show what this machine is as a full Matrix computer and
                    whether its runtime runs (the running node answers the
                    same on a private socket for Matrix on this machine)
  computer on [--yes] | off
                    Enable the Linux computer runtime, or drain and stop it
  herdr-core [--json]
                    Show the terminal engine this node keeps running
  device-policy [--json]
                    Show what an administrator's device policy allows here
  self-check        Verify this binary runs here and its config is readable

Options:
  --allow-root      Run as root (root-only containers; never needed otherwise)
  -h, --help        Show this help
  -V, --version     Show the version and build target

Environment:
  MATRIX_PLATFORM_URL   Platform origin (default https://app.matrix-os.com)
  MATRIX_NODE_LOG       Log level on stderr: debug, info, warn (default), error
  MATRIX_NODE_SERVICE_MANAGER
                        systemd, launchd, none (built-in supervisor) or auto
";

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Help,
    Version,
    Status {
        json: bool,
    },
    SelfCheck,
    Capacity {
        json: bool,
    },
    Run,
    Health {
        json: bool,
    },
    /// Show the administrator's device policy on this machine, if any.
    DevicePolicy {
        json: bool,
    },
    /// Show or switch the node's own user-space Tailscale.
    Tailscale(crate::tailscale::TailscaleCommand),
    /// Show, ask for or give up being a full Matrix computer.
    Host(crate::host::HostCommand),
    /// Show the full-computer binding of this machine.
    Computer {
        json: bool,
    },
    ComputerOn {
        yes: bool,
    },
    ComputerOff,
    /// List or use sessions that are already running here.
    Panes(crate::panes::PanesCommand),
    /// Show the terminal engine's state.
    HerdrCore {
        json: bool,
    },
    /// Show the power source, or switch `keep awake on AC`.
    Power {
        json: bool,
        keep_awake_ac: Option<bool>,
    },
    Install,
    Start,
    Stop,
    Uninstall {
        keep_pairing: bool,
    },
    /// Internal: the built-in supervisor that `install` and `start` launch.
    Supervise,
    Update(UpdateOptions),
    Rollback,
    Pair(PairOptions),
    PairFromStdin(PairOptions),
    Disconnect {
        local: bool,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub struct Invocation {
    pub command: Command,
    pub allow_root: bool,
}

/// What every command that touches this machine's state needs.
pub struct Context<'a, 'sink> {
    pub paths: NodePaths,
    pub config: Config,
    pub logger: &'a Logger<'sink>,
    pub env: EnvLookup<'a>,
}

pub fn parse(args: Vec<OsString>) -> Result<Invocation> {
    use lexopt::prelude::*;

    let mut parser = lexopt::Parser::from_args(args);
    let mut allow_root = false;
    let mut name: Option<String> = None;
    let (mut json, mut qr, mut tailscale, mut yes, mut local) = (false, false, false, false, false);
    let mut keep_pairing = false;
    let mut keep_awake_ac = None;
    let mut rest: Vec<String> = Vec::new();
    let mut lines: Option<u32> = None;
    let mut login_server: Option<String> = None;
    let mut auth_key_file: Option<std::path::PathBuf> = None;
    let (mut auth_key_stdin, mut own_account, mut matrix_network) = (false, false, false);
    let mut update = UpdateOptions { channel: None, wait: updater::DEFAULT_HEALTH_WAIT };
    let mut pair_code: Option<String> = None;
    let mut pair_stdin = false;

    while let Some(arg) = parser.next().map_err(|err| Error::usage(err.to_string()))? {
        let command = name.as_deref();
        match arg {
            Short('h') | Long("help") => return Ok(Invocation { command: Command::Help, allow_root }),
            Short('V') | Long("version") => return Ok(Invocation { command: Command::Version, allow_root }),
            Long("allow-root") => allow_root = true,
            Long("keep-awake-ac") if command == Some("power") => {
                let raw = parser.value().map_err(|err| Error::usage(err.to_string()))?;
                keep_awake_ac = Some(match raw.to_str() {
                    Some("on") => true,
                    Some("off") => false,
                    _ => return Err(Error::usage("--keep-awake-ac takes `on` or `off`.")),
                });
            }
            Long("json")
                if matches!(
                    command,
                    Some(
                        "status"
                            | "pair"
                            | "capacity"
                            | "health"
                            | "device-policy"
                            | "power"
                            | "herdr-core"
                            | "panes"
                            | "tailscale"
                            | "host"
                            | "computer"
                    )
                ) =>
            {
                json = true
            }
            Long("qr") if command == Some("pair") => qr = true,
            Long("tailscale") if command == Some("pair") => tailscale = true,
            Long("matrix-network") if command == Some("pair") => matrix_network = true,
            Long("pair-stdin") if command == Some("pair") && !pair_stdin => pair_stdin = true,
            Long("pair") if command == Some("pair") => {
                let raw = parser.value().map_err(|err| Error::usage(err.to_string()))?;
                let code = raw.to_str().and_then(validate::normalize_user_code).ok_or_else(|| {
                    Error::usage("The pairing code should look like K7M4-P9Q2 (8 letters and digits).")
                })?;
                pair_code = Some(code);
            }
            Long("yes") if command == Some("disconnect") => yes = true,
            Long("local") if command == Some("disconnect") => local = true,
            Long("yes") if command == Some("uninstall") => yes = true,
            Long("yes") if matches!(command, Some("tailscale" | "host" | "computer")) => yes = true,
            Long("auth-key-stdin") if command == Some("tailscale") => auth_key_stdin = true,
            Long("own-account") if command == Some("tailscale") => own_account = true,
            Long("keep-pairing") if command == Some("uninstall") => keep_pairing = true,
            Long("channel") if command == Some("update") => {
                let raw = parser.value().map_err(|err| Error::usage(err.to_string()))?;
                update.channel = Some(match raw.to_str() {
                    Some("stable") => Channel::Stable,
                    Some("preview") => Channel::Preview,
                    _ => return Err(Error::usage("The channel is `stable` or `preview`.")),
                });
            }
            Long("wait") if command == Some("update") => {
                let raw = parser.value().map_err(|err| Error::usage(err.to_string()))?;
                let seconds = raw
                    .to_str()
                    .and_then(|text| text.parse::<u64>().ok())
                    .filter(|seconds| (1..=600).contains(seconds))
                    .ok_or_else(|| Error::usage("--wait takes a number of seconds from 1 to 600."))?;
                update.wait = std::time::Duration::from_secs(seconds);
            }
            Long("login-server") if command == Some("tailscale") => {
                let raw = parser.value().map_err(|err| Error::usage(err.to_string()))?;
                login_server = Some(crate::tailscale::normalize_login_server(&raw.to_string_lossy())?);
            }
            Long("auth-key-file") if command == Some("tailscale") => {
                let raw =
                    std::path::PathBuf::from(parser.value().map_err(|err| Error::usage(err.to_string()))?);
                if !raw.is_absolute() {
                    return Err(Error::usage("--auth-key-file takes an absolute path."));
                }
                auth_key_file = Some(raw);
            }
            Long("lines") if command == Some("panes") => {
                let raw = parser.value().map_err(|err| Error::usage(err.to_string()))?;
                lines = Some(
                    raw.to_str()
                        .and_then(|text| text.parse::<u32>().ok())
                        .filter(|lines| (1..=crate::panes::tmux::MAX_READ_LINES).contains(lines))
                        .ok_or_else(|| Error::usage("--lines takes a number from 1 to 10000."))?,
                );
            }
            Value(value)
                if matches!(command, Some("panes" | "tailscale" | "host" | "computer")) && rest.len() < 4 =>
            {
                rest.push(value.into_string().map_err(|_| Error::usage("That argument is not valid text."))?);
            }
            Value(value) if name.is_none() => {
                let text = value.into_string().map_err(|_| Error::usage("The command is not valid text."))?;
                // `join` is the name the `matrix` CLI and the docs use.
                name = Some(if text == "join" { "pair".to_string() } else { text });
            }
            other => return Err(Error::usage(other.unexpected().to_string())),
        }
    }

    let command = match name.as_deref() {
        Some("status") => Command::Status { json },
        Some("self-check") => Command::SelfCheck,
        Some("capacity") => Command::Capacity { json },
        Some("run") => Command::Run,
        Some("health") => Command::Health { json },
        Some("device-policy") => Command::DevicePolicy { json },
        Some("herdr-core") => Command::HerdrCore { json },
        Some("computer") => match rest.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
            [] | ["status"] if !yes => Command::Computer { json },
            ["on"] if !json => Command::ComputerOn { yes },
            ["off"] if !yes && !json => Command::ComputerOff,
            _ => {
                return Err(Error::usage(
                    "Use `matrix-node computer [--json]`, `computer on [--yes]` or `computer off`.",
                ))
            }
        },
        Some("panes") => Command::Panes(panes_command(&rest, json, lines)?),
        Some("host") => {
            use crate::host::HostCommand;
            Command::Host(match rest.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
                [] | ["status"] if !yes => HostCommand::Status { json },
                ["request"] if !json => HostCommand::Request { yes },
                ["withdraw"] if !json && !yes => HostCommand::Withdraw,
                _ => {
                    return Err(Error::usage(
                        "Use `matrix-node host [--json]`, `host request [--yes]` or `host withdraw`.",
                    ))
                }
            })
        }
        Some("tailscale") => {
            use crate::tailscale::TailscaleCommand;
            let plain =
                login_server.is_none() && auth_key_file.is_none() && !auth_key_stdin && !own_account && !yes;
            // One source for the key, and one answer to "which network".
            let consistent =
                !(auth_key_stdin && auth_key_file.is_some()) && !(own_account && login_server.is_some());
            Command::Tailscale(match rest.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
                [] | ["status"] if plain => TailscaleCommand::Status { json },
                ["on"] if !json && consistent => TailscaleCommand::On(crate::tailscale::OnOptions {
                    login_server,
                    auth_key_file,
                    auth_key_stdin,
                    own_account,
                    yes,
                }),
                ["off"] if !json && plain => TailscaleCommand::Off,
                _ => {
                    return Err(Error::usage(
                        "Use `matrix-node tailscale [--json]`, `tailscale on [--yes] [--login-server URL | \
                         --own-account] [--auth-key-file PATH | --auth-key-stdin]` or `tailscale off`.",
                    ))
                }
            })
        }
        Some("power") => Command::Power { json, keep_awake_ac },
        Some("install") => Command::Install,
        Some("start") => Command::Start,
        Some("stop") => Command::Stop,
        Some("supervise") => Command::Supervise,
        Some("update") => Command::Update(update),
        Some("rollback") => Command::Rollback,
        Some("uninstall") if yes => Command::Uninstall { keep_pairing },
        Some("uninstall") => {
            return Err(Error::usage(
                "Uninstalling removes the matrix-node service and binary from this machine. \
                 Run `matrix-node uninstall --yes` to confirm.",
            ));
        }
        Some("pair") => {
            if pair_stdin && pair_code.is_some() {
                return Err(Error::usage("Use one pairing code source."));
            }
            let options = PairOptions {
                pair_code,
                qr,
                json,
                transport: if tailscale || matrix_network { Transport::Tailscale } else { Transport::Ssh },
                matrix_network,
            };
            if pair_stdin {
                Command::PairFromStdin(options)
            } else {
                Command::Pair(options)
            }
        }
        Some("disconnect") if yes => Command::Disconnect { local },
        Some("disconnect") => {
            return Err(Error::usage(
                "Disconnecting removes this machine from your Matrix. Run `matrix-node disconnect --yes` to confirm.",
            ));
        }
        Some(other) => return Err(Error::usage(format!("Unknown command `{other}`."))),
        None => return Err(Error::usage("No command given.")),
    };
    Ok(Invocation { command, allow_root })
}

/// Runs one invocation and returns the process exit code.
pub fn run(
    args: Vec<OsString>,
    env: EnvLookup<'_>,
    stdout: &mut dyn Write,
    stderr: &mut (dyn Write + Send),
) -> u8 {
    let outcome = parse(args).and_then(|mut invocation| {
        if let Command::PairFromStdin(mut options) = invocation.command {
            let mut input = String::new();
            std::io::stdin()
                .lock()
                .take(11)
                .read_to_string(&mut input)
                .map_err(|_| Error::usage("Could not read the pairing code from stdin."))?;
            let code = input.strip_suffix('\n').unwrap_or(&input);
            if !validate::is_user_code(code) {
                return Err(Error::usage("The pairing code on stdin should look like K7M4-P9Q2."));
            }
            options.pair_code = Some(code.to_owned());
            invocation.command = Command::Pair(options);
        }
        // The long-running loop logs its lifecycle by default; one-shot
        // commands stay quiet unless asked.
        let level = match (env("MATRIX_NODE_LOG"), &invocation.command) {
            (None, Command::Run) => Level::Info,
            (value, _) => Level::parse(value.as_deref()),
        };
        let logger = Logger::new(level, stderr);
        execute(invocation, env, stdout, &logger)
    });
    match outcome {
        Ok(()) => 0,
        Err(err) => {
            // If stderr is gone there is nowhere left to report to.
            let _ = writeln!(stderr, "matrix-node: {err}");
            err.exit_code()
        }
    }
}

fn execute(
    invocation: Invocation,
    env: EnvLookup<'_>,
    stdout: &mut dyn Write,
    logger: &Logger<'_>,
) -> Result<()> {
    match invocation.command {
        Command::Help => return print(stdout, HELP),
        Command::Version => {
            return print(stdout, &format!("matrix-node {} ({})\n", crate::VERSION, crate::TARGET));
        }
        _ => {}
    }

    let allow_root = invocation.allow_root || env("MATRIX_NODE_ALLOW_ROOT").as_deref() == Some("1");
    privilege::check_not_root(privilege::current_uid(), allow_root)?;
    // `--allow-root` must reach the node this command starts in the
    // background (service definition, supervisor), which never sees the
    // flag. From here on it reads as the environment variable.
    let with_root =
        |name: &str| if name == "MATRIX_NODE_ALLOW_ROOT" { Some("1".to_string()) } else { env(name) };
    let env: EnvLookup<'_> = if allow_root { &with_root } else { env };
    let paths = NodePaths::resolve(env)?;
    // Commands that change this machine's setup run one at a time. The lock
    // is taken before anything is read, so a command that waited its turn
    // sees what the one before it saved.
    let _lifecycle = match &invocation.command {
        // Nothing to race on a machine matrix-node never touched; and
        // uninstalling one must not create anything.
        Command::Uninstall { .. } if !paths.config_dir.exists() => None,
        Command::Pair(_)
        | Command::Disconnect { .. }
        | Command::Install
        | Command::Start
        | Command::Stop
        | Command::Uninstall { .. }
        | Command::Update(_)
        | Command::Power { keep_awake_ac: Some(_), .. }
        | Command::ComputerOn { .. }
        | Command::ComputerOff
        | Command::Host(crate::host::HostCommand::Request { .. } | crate::host::HostCommand::Withdraw)
        | Command::Tailscale(
            crate::tailscale::TailscaleCommand::On { .. } | crate::tailscale::TailscaleCommand::Off,
        )
        | Command::Rollback => Some(paths.lock_lifecycle()?),
        _ => None,
    };
    let config = Config::load(&paths, env)?;
    logger.debug(
        "config_loaded",
        &[("configDir", json!(paths.config_dir)), ("platformUrl", json!(config.platform_url))],
    );
    // Every command follows the installed service, a reinstall included:
    // the node already running keeps its directory, so the record must
    // not move away from it. A first install records what this shell
    // resolves.
    let paths = install::with_installed_state_dir(paths);
    let ctx = Context { paths, config, logger, env };

    match invocation.command {
        Command::Status { json } => {
            let status = Status::read(&ctx)?;
            if json {
                let text = serde_json::to_string_pretty(&status)
                    .map_err(|err| Error::local(format!("Could not encode status: {err}")))?;
                print(stdout, &format!("{text}\n"))
            } else {
                print(stdout, &status.to_text())
            }
        }
        Command::SelfCheck => print(
            stdout,
            &format!(
                "ok matrix-node {} ({}) platform {}\n",
                crate::VERSION,
                crate::TARGET,
                ctx.config.platform_url
            ),
        ),
        Command::Pair(options) => {
            pairing::pair(&ctx, &options, stdout, &mut |duration| std::thread::sleep(duration))
        }
        Command::PairFromStdin(_) => Err(Error::usage("Read the pairing code before enrollment.")),
        Command::Disconnect { local } => {
            let _no_node_runs = install::stop_before_disconnect(&ctx)?;
            pairing::disconnect(&ctx, local, stdout)
        }
        Command::Capacity { json } => {
            let arch = crate::hostinfo::arch_name(std::env::consts::ARCH);
            let mut monitor = Monitor::new(capacity::system_sampler(&ctx.paths.config_dir), arch);
            let report = monitor.tick(0, std::time::SystemTime::now())?;
            if json {
                let text = serde_json::to_string_pretty(&report)
                    .map_err(|err| Error::local(format!("Could not encode the capacity report: {err}")))?;
                print(stdout, &format!("{text}\n"))
            } else {
                print(stdout, &capacity::text::render(&report))
            }
        }
        Command::Run => daemon::run_command(&ctx),
        Command::Health { json } => health::command(&ctx, json, stdout),
        Command::DevicePolicy { json } => crate::policy::command(ctx.env, json, stdout),
        Command::Tailscale(command) => {
            let stdin = std::io::stdin();
            let is_terminal = std::io::IsTerminal::is_terminal(&stdin);
            crate::tailscale::command(&ctx, &command, &mut stdin.lock(), is_terminal, stdout)
        }
        Command::Host(command) => {
            let stdin = std::io::stdin();
            let is_terminal = std::io::IsTerminal::is_terminal(&stdin);
            crate::host::command(&ctx, &command, &mut stdin.lock(), is_terminal, stdout)
        }
        Command::Panes(command) => {
            crate::panes::command(ctx.env, &command, &mut std::io::stdin().lock(), stdout)
        }
        Command::Computer { json } => crate::computer::command(&ctx.paths, ctx.env, json, stdout),
        Command::ComputerOn { yes } => {
            let stdin = std::io::stdin();
            let is_terminal = std::io::IsTerminal::is_terminal(&stdin);
            crate::computer::enable(&ctx, yes, &mut stdin.lock(), is_terminal, stdout)
        }
        Command::ComputerOff => crate::computer::disable(&ctx.paths, stdout),
        Command::HerdrCore { json } => crate::herdr::command(&ctx.paths, ctx.env, json, stdout),
        Command::Power { json, keep_awake_ac } => crate::power::command(&ctx, keep_awake_ac, json, stdout),
        Command::Install => install::install(&ctx, stdout),
        Command::Start => install::start(&ctx, stdout),
        Command::Stop => install::stop(&ctx, stdout),
        Command::Uninstall { keep_pairing } => install::uninstall(&ctx, keep_pairing, stdout),
        Command::Update(options) => updater::update_command(&ctx, &options, stdout),
        Command::Rollback => updater::rollback_command(&ctx, stdout),
        Command::Supervise => {
            daemon::install_signal_handlers();
            supervise::run(&ctx.paths, &daemon::shutdown_requested)
        }
        Command::Help | Command::Version => Ok(()),
    }
}

fn panes_command(rest: &[String], json: bool, lines: Option<u32>) -> Result<crate::panes::PanesCommand> {
    use crate::panes::PanesCommand;
    let usage = || {
        Error::usage(
            "Use `matrix-node panes [--json]`, `panes read ID [--lines N]`, `panes input ID` or \
             `panes resize ID COLS ROWS`.",
        )
    };
    let rest: Vec<&str> = rest.iter().map(String::as_str).collect();
    match rest.as_slice() {
        [] if lines.is_none() => Ok(PanesCommand::List { json }),
        ["read", id] if !json => Ok(PanesCommand::Read {
            id: (*id).to_string(),
            lines: lines.unwrap_or(crate::panes::DEFAULT_READ_LINES),
        }),
        ["input", id] if !json && lines.is_none() => Ok(PanesCommand::Input { id: (*id).to_string() }),
        ["resize", id, cols, rows] if !json && lines.is_none() => match (cols.parse(), rows.parse()) {
            (Ok(cols), Ok(rows)) => Ok(PanesCommand::Resize { id: (*id).to_string(), cols, rows }),
            _ => Err(usage()),
        },
        _ => Err(usage()),
    }
}

pub fn print(stdout: &mut dyn Write, text: &str) -> Result<()> {
    stdout
        .write_all(text.as_bytes())
        .and_then(|()| stdout.flush())
        .map_err(|err| Error::local(format!("Could not write output: {err}")))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub version: &'static str,
    pub target: &'static str,
    pub paired: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paired_at: Option<String>,
    /// Once paired, the platform this node paired with; before that, the
    /// one `pair` would use.
    pub platform_url: String,
    pub channel: &'static str,
    /// The `run` loop is alive right now.
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_heartbeat_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    /// The owner removed this machine from their Matrix.
    pub revoked: bool,
    pub config_dir: std::path::PathBuf,
    pub state_dir: std::path::PathBuf,
}

impl Status {
    pub fn read(ctx: &Context<'_, '_>) -> Result<Status> {
        let node = NodeRecord::load(&ctx.paths)?;
        let running = daemon::is_running(&ctx.paths)?;
        let state = RunState::read(&ctx.paths)?;
        Ok(Status {
            running,
            last_heartbeat_at: state.as_ref().and_then(|s| s.last_ok_at.clone()),
            last_error: state.as_ref().and_then(|s| s.last_error.clone()),
            revoked: state.as_ref().is_some_and(|s| s.phase == Phase::Revoked),
            version: crate::VERSION,
            target: crate::TARGET,
            paired: node.is_some(),
            platform_url: node
                .as_ref()
                .map_or_else(|| ctx.config.platform_url.clone(), |n| n.platform_url.clone()),
            node_id: node.as_ref().map(|n| n.node_id.clone()),
            owner_id: node.as_ref().map(|n| n.owner_id.clone()),
            display_name: node.as_ref().map(|n| n.display_name.clone()),
            paired_at: node.map(|n| n.paired_at),
            channel: ctx.config.channel.as_str(),
            config_dir: ctx.paths.config_dir.clone(),
            state_dir: ctx.paths.state_dir.clone(),
        })
    }

    pub fn to_text(&self) -> String {
        let pairing = match &self.display_name {
            Some(name) => format!("Paired with your Matrix as \"{name}\"."),
            None => "Not paired. Run `matrix-node pair` to add this machine to your Matrix.".to_string(),
        };
        let service = if self.revoked && !self.running {
            "Stopped: this machine was removed from your Matrix. Run `matrix-node disconnect --yes --local`, \
             then `matrix-node pair` to add it again."
                .to_string()
        } else if !self.running {
            match self.display_name {
                Some(_) => "Not running. Start it with `matrix-node run`.".to_string(),
                None => "Not running.".to_string(),
            }
        } else {
            match (&self.last_heartbeat_at, &self.last_error) {
                (Some(at), None) => format!("Running. Last report reached Matrix at {at}."),
                (Some(at), Some(error)) => {
                    format!("Running, retrying ({error}). Last report reached Matrix at {at}.")
                }
                (None, Some(error)) => format!("Running, but no report has reached Matrix yet ({error})."),
                (None, None) => "Running. Sending the first report.".to_string(),
            }
        };
        format!(
            "matrix-node {} ({})\n{pairing}\n{service}\nPlatform: {}\nChannel:  {}\nConfig:   {}\nState:    {}\n",
            self.version,
            self.target,
            self.platform_url,
            self.channel,
            self.config_dir.display(),
            self.state_dir.display(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn parses_commands_and_global_flags_in_any_position() {
        assert_eq!(
            parse(args(&["status"])).unwrap(),
            Invocation { command: Command::Status { json: false }, allow_root: false }
        );
        assert_eq!(
            parse(args(&["--allow-root", "status", "--json"])).unwrap(),
            Invocation { command: Command::Status { json: true }, allow_root: true }
        );
        assert_eq!(parse(args(&["self-check", "--allow-root"])).unwrap().command, Command::SelfCheck);
        assert_eq!(parse(args(&["-V"])).unwrap().command, Command::Version);
        assert_eq!(parse(args(&["status", "--help"])).unwrap().command, Command::Help);
    }

    #[test]
    fn parses_pair_and_its_join_alias() {
        let plain = PairOptions {
            pair_code: None,
            qr: false,
            json: false,
            transport: Transport::Ssh,
            matrix_network: false,
        };
        assert_eq!(parse(args(&["pair"])).unwrap().command, Command::Pair(plain.clone()));
        assert_eq!(parse(args(&["join"])).unwrap().command, Command::Pair(plain));
        assert_eq!(
            parse(args(&["join", "--pair", "k7m4-p9q2", "--qr", "--tailscale", "--json"])).unwrap().command,
            Command::Pair(PairOptions {
                pair_code: Some("K7M4-P9Q2".into()),
                qr: true,
                json: true,
                transport: Transport::Tailscale,
                matrix_network: false,
            })
        );
        assert_eq!(
            parse(args(&["pair", "--pair=K7M4P9Q2"])).unwrap().command,
            Command::Pair(PairOptions {
                pair_code: Some("K7M4-P9Q2".into()),
                qr: false,
                json: false,
                transport: Transport::Ssh,
                matrix_network: false,
            })
        );
        // Joining Matrix's network is asked for on the machine, and is a network transport.
        assert_eq!(
            parse(args(&["pair", "--matrix-network"])).unwrap().command,
            Command::Pair(PairOptions {
                pair_code: None,
                qr: false,
                json: false,
                transport: Transport::Tailscale,
                matrix_network: true,
            })
        );
    }

    #[test]
    fn parses_computer_status() {
        assert_eq!(parse(args(&["computer"])).unwrap().command, Command::Computer { json: false });
        assert_eq!(
            parse(args(&["computer", "status", "--json"])).unwrap().command,
            Command::Computer { json: true }
        );
        assert_eq!(
            parse(args(&["computer", "on", "--yes"])).unwrap().command,
            Command::ComputerOn { yes: true }
        );
        assert_eq!(parse(args(&["computer", "off"])).unwrap().command, Command::ComputerOff);
    }

    #[test]
    fn disconnect_needs_an_explicit_yes() {
        assert_eq!(
            parse(args(&["disconnect", "--yes"])).unwrap().command,
            Command::Disconnect { local: false }
        );
        assert_eq!(
            parse(args(&["disconnect", "--local", "--yes"])).unwrap().command,
            Command::Disconnect { local: true }
        );
        let err = parse(args(&["disconnect"])).unwrap_err();
        assert_eq!(err.exit_code(), 2);
        assert!(err.to_string().contains("--yes"));
    }

    #[test]
    fn rejects_bad_input_as_usage_errors() {
        for list in [
            &["nope"][..],
            &[][..],
            &["status", "extra"][..],
            &["self-check", "--json"][..],
            &["--json"][..],
            &["status", "--qr"][..],
            &["pair", "--pair"][..],
            &["pair", "--pair", "x"][..],
            &["pair", "--yes"][..],
        ] {
            let err = parse(args(list)).unwrap_err();
            assert_eq!(err.exit_code(), 2, "{list:?}");
            assert!(err.to_string().contains("matrix-node --help"), "{list:?}");
        }
    }
}
