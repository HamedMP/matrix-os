//! Command-line entry point. Parsing is separate from running so both can be
//! tested without a process.

use std::ffi::OsString;
use std::io::Write;

use serde::Serialize;
use serde_json::json;

use crate::config::Config;
use crate::env::EnvLookup;
use crate::error::{Error, Result};
use crate::fsutil;
use crate::log::{Level, Logger};
use crate::paths::NodePaths;
use crate::privilege;

const HELP: &str = "\
matrix-node: lightweight Matrix OS compute node

Usage: matrix-node [--allow-root] <command> [options]

Commands:
  status [--json]   Show whether this machine is paired and where its files live
  self-check        Verify this binary runs here and its config is readable

Options:
  --allow-root      Run as root (root-only containers; never needed otherwise)
  -h, --help        Show this help
  -V, --version     Show the version and build target

Environment:
  MATRIX_PLATFORM_URL   Platform origin (default https://app.matrix-os.com)
  MATRIX_NODE_LOG       Log level on stderr: debug, info, warn (default), error
";

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Help,
    Version,
    Status { json: bool },
    SelfCheck,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Invocation {
    pub command: Command,
    pub allow_root: bool,
}

pub fn parse(args: Vec<OsString>) -> Result<Invocation> {
    use lexopt::prelude::*;

    let usage = |message: String| Error::Usage(format!("{message}\nRun `matrix-node --help` for usage."));
    let mut parser = lexopt::Parser::from_args(args);
    let mut allow_root = false;
    let mut name: Option<String> = None;
    let mut json = false;

    while let Some(arg) = parser.next().map_err(|err| usage(err.to_string()))? {
        match arg {
            Short('h') | Long("help") => return Ok(Invocation { command: Command::Help, allow_root }),
            Short('V') | Long("version") => return Ok(Invocation { command: Command::Version, allow_root }),
            Long("allow-root") => allow_root = true,
            Long("json") if name.as_deref() == Some("status") => json = true,
            Value(value) if name.is_none() => {
                name = Some(
                    value.into_string().map_err(|_| usage("The command is not valid text.".to_string()))?,
                );
            }
            other => return Err(usage(other.unexpected().to_string())),
        }
    }

    let command = match name.as_deref() {
        Some("status") => Command::Status { json },
        Some("self-check") => Command::SelfCheck,
        Some(other) => return Err(usage(format!("Unknown command `{other}`."))),
        None => return Err(usage("No command given.".to_string())),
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
    let outcome = parse(args).and_then(|invocation| {
        let logger = Logger::new(Level::parse(env("MATRIX_NODE_LOG").as_deref()), stderr);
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
        Command::Status { .. } | Command::SelfCheck => {}
    }

    let allow_root = invocation.allow_root || env("MATRIX_NODE_ALLOW_ROOT").as_deref() == Some("1");
    privilege::check_not_root(privilege::current_uid(), allow_root)?;
    let paths = NodePaths::resolve(env)?;
    let config = Config::load(&paths, env)?;
    logger.debug(
        "config_loaded",
        &[("configDir", json!(paths.config_dir)), ("platformUrl", json!(config.platform_url))],
    );

    match invocation.command {
        Command::Status { json } => {
            let status = Status::read(&paths, &config)?;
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
                config.platform_url
            ),
        ),
        Command::Help | Command::Version => Ok(()),
    }
}

fn print(stdout: &mut dyn Write, text: &str) -> Result<()> {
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
    pub platform_url: String,
    pub channel: &'static str,
    pub config_dir: std::path::PathBuf,
    pub state_dir: std::path::PathBuf,
}

impl Status {
    pub fn read(paths: &NodePaths, config: &Config) -> Result<Status> {
        Ok(Status {
            version: crate::VERSION,
            target: crate::TARGET,
            paired: fsutil::regular_file_exists(&paths.node_file())?,
            platform_url: config.platform_url.clone(),
            channel: config.channel.as_str(),
            config_dir: paths.config_dir.clone(),
            state_dir: paths.state_dir.clone(),
        })
    }

    pub fn to_text(&self) -> String {
        let pairing = if self.paired {
            "Paired with your Matrix.".to_string()
        } else {
            "Not paired. Run `matrix-node pair` to add this machine to your Matrix.".to_string()
        };
        format!(
            "matrix-node {} ({})\n{pairing}\nPlatform: {}\nChannel:  {}\nConfig:   {}\nState:    {}\n",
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
    fn rejects_bad_input_as_usage_errors() {
        for list in
            [&["nope"][..], &[][..], &["status", "extra"][..], &["self-check", "--json"][..], &["--json"][..]]
        {
            let err = parse(args(list)).unwrap_err();
            assert_eq!(err.exit_code(), 2, "{list:?}");
            assert!(err.to_string().contains("matrix-node --help"), "{list:?}");
        }
    }
}
