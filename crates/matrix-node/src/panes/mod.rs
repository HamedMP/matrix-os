//! Sessions that are already running on this machine (spec 2798 CI-D3,
//! §6.5): the owner's tmux, zellij and herdr panes, found and used where
//! they are. Nothing is restarted, moved or ended.
//!
//! A session is only touched after [`socket::verify`] has shown that its
//! socket and the process behind it belong to the user matrix-node runs
//! as. Sessions that fail the check are listed as skipped, with the
//! reason, and nothing is sent to them.

pub mod socket;
pub mod tmux;

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::env::EnvLookup;
use crate::error::{Error, Result};
use socket::Refusal;

/// Sockets looked at per directory, and panes listed in all.
const MAX_SOCKETS_PER_DIR: usize = 64;
const MAX_PANES: usize = 512;
const HERDR_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Multiplexer {
    Tmux,
    Zellij,
    Herdr,
}

impl Multiplexer {
    fn name(self) -> &'static str {
        match self {
            Multiplexer::Tmux => "tmux",
            Multiplexer::Zellij => "zellij",
            Multiplexer::Herdr => "herdr",
        }
    }
}

/// One running pane (or, for zellij, one session) that can be attached.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pane {
    /// `tmux:<socket>:%<n>@<pid>`, `zellij:<session>` or `herdr:<session>:<address>`.
    pub id: String,
    pub multiplexer: Multiplexer,
    pub session: String,
    /// The program running in it, when the multiplexer says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cols: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rows: Option<u32>,
    /// What can be done with it from here.
    pub can: Vec<&'static str>,
}

/// A session that was found and left alone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    pub multiplexer: Multiplexer,
    pub socket: PathBuf,
    pub reason: Refusal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub panes: Vec<Pane>,
    pub skipped: Vec<Skipped>,
}

/// The directories each multiplexer keeps its sockets in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Roots {
    /// Holds one socket per tmux server.
    pub tmux: PathBuf,
    /// Holds one directory per zellij version, each with one socket per session.
    pub zellij: PathBuf,
    /// Holds `<session>.sock` per herdr core.
    pub herdr: PathBuf,
    /// Where herdr-core puts its sockets when the machine has no runtime
    /// directory: one directory per session, with the sockets inside.
    pub herdr_state: Option<PathBuf>,
}

impl Roots {
    /// Where each multiplexer puts its sockets for user `uid`, by its own rules.
    pub fn from_env(env: EnvLookup<'_>, uid: u32) -> Roots {
        let absolute = |name: &str| env(name).map(PathBuf::from).filter(|path| path.is_absolute());
        let runtime = absolute("XDG_RUNTIME_DIR");
        let tmp = absolute("TMPDIR").unwrap_or_else(|| PathBuf::from("/tmp"));
        Roots {
            tmux: absolute("TMUX_TMPDIR")
                .unwrap_or_else(|| PathBuf::from("/tmp"))
                .join(format!("tmux-{uid}")),
            zellij: absolute("ZELLIJ_SOCKET_DIR")
                .or_else(|| runtime.as_ref().map(|runtime| runtime.join("zellij")))
                .unwrap_or_else(|| tmp.join(format!("zellij-{uid}"))),
            // herdr-core uses the runtime directory, `/run/user/<uid>`
            // when the variable is not set (an SSH login), and otherwise
            // keeps its sockets beside each session's state.
            herdr: runtime
                .or_else(|| Some(PathBuf::from(format!("/run/user/{uid}"))).filter(|dir| dir.is_dir()))
                .map_or_else(|| tmp.join(format!("herdr-core-{uid}")), |runtime| runtime.join("herdr-core")),
            herdr_state: absolute("XDG_STATE_HOME")
                .or_else(|| absolute("HOME").map(|home| home.join(".local/state")))
                .map(|state| state.join("herdr-core")),
        }
    }
}

/// A name that is safe to put in an id and on a command line.
fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

/// The plain-named entries of `dir`, sorted, at most [`MAX_SOCKETS_PER_DIR`].
fn entries(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<(String, PathBuf)> = read
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            plain_name(&name).then(|| (name, entry.path()))
        })
        .collect();
    found.sort();
    found.truncate(MAX_SOCKETS_PER_DIR);
    found
}

/// Finds every session of `uid` under `roots` and lists what is in it.
///
/// The connection that proved who is listening is closed before anything
/// is asked, so a server that takes one client at a time is not held up.
pub fn discover(roots: &Roots, uid: u32) -> Listing {
    let mut listing = Listing::default();
    for (name, path) in entries(&roots.tmux) {
        // tmux's own client connects again by path for every command.
        match socket::verify_for_reuse(&path, uid) {
            Ok(()) => {
                for pane in tmux::list(&path).unwrap_or_default() {
                    listing.panes.push(Pane {
                        id: format!("tmux:{name}:{}@{}", pane.pane, pane.pid),
                        multiplexer: Multiplexer::Tmux,
                        session: pane.session,
                        command: Some(pane.command),
                        cwd: Some(pane.cwd),
                        pid: Some(pane.pid),
                        cols: Some(pane.cols),
                        rows: Some(pane.rows),
                        can: vec!["read", "input", "resize"],
                    });
                }
            }
            Err(reason) => skip(&mut listing, Multiplexer::Tmux, path, reason),
        }
    }
    for (_, version_dir) in entries(&roots.zellij) {
        for (name, path) in entries(&version_dir) {
            match socket::verify(&path, uid).map(drop) {
                Ok(()) => listing.panes.push(Pane {
                    id: format!("zellij:{name}"),
                    multiplexer: Multiplexer::Zellij,
                    session: name,
                    command: None,
                    cwd: None,
                    pid: None,
                    cols: None,
                    rows: None,
                    can: Vec::new(),
                }),
                Err(reason) => skip(&mut listing, Multiplexer::Zellij, path, reason),
            }
        }
    }
    // `<session>.sock` is a core; `<session>.holder.<id>.sock` is one of
    // its terminals' own holders.
    let core_session = |file: &str| {
        file.strip_suffix(".sock").filter(|session| !session.contains(".holder.")).map(str::to_string)
    };
    let mut cores: Vec<(String, PathBuf)> = entries(&roots.herdr)
        .into_iter()
        .filter_map(|(file, path)| core_session(&file).map(|session| (session, path)))
        .collect();
    for (session, dir) in roots.herdr_state.iter().flat_map(|state| entries(state)) {
        for (file, path) in entries(&dir) {
            if core_session(&file).is_some() && !cores.iter().any(|(known, _)| *known == session) {
                cores.push((session.clone(), path));
            }
        }
    }
    for (session, path) in cores {
        // Asked over the very connection whose peer was checked.
        match socket::verify(&path, uid) {
            Ok(stream) => listing.panes.extend(herdr_terminals(stream, &session)),
            Err(reason) => skip(&mut listing, Multiplexer::Herdr, path, reason),
        }
    }
    listing.panes.truncate(MAX_PANES);
    listing
}

fn skip(listing: &mut Listing, multiplexer: Multiplexer, socket: PathBuf, reason: Refusal) {
    // A socket file whose server is gone is not a session at all, and
    // neither is an ordinary file (a log, say) in a socket directory.
    if !matches!(reason, Refusal::NotListening | Refusal::NotASocket) {
        listing.skipped.push(Skipped { multiplexer, socket, reason });
    }
}

fn herdr_terminals(stream: std::os::unix::net::UnixStream, session: &str) -> Vec<Pane> {
    let crate::herdr::client::Dial::Core(mut core) = crate::herdr::client::shake(stream, HERDR_TIMEOUT)
    else {
        return Vec::new();
    };
    let text = |value: &serde_json::Value| {
        value.as_str().map(|text| text.chars().filter(|c| !c.is_control()).take(128).collect::<String>())
    };
    core.list_terminals(HERDR_TIMEOUT)
        .unwrap_or_default()
        .iter()
        .filter(|terminal| terminal["state"] == "live")
        .filter_map(|terminal| {
            let address = terminal["address"].as_str().filter(|address| plain_name(address))?;
            Some(Pane {
                id: format!("herdr:{session}:{address}"),
                multiplexer: Multiplexer::Herdr,
                session: session.to_string(),
                command: text(&terminal["argv"][0]).or_else(|| text(&terminal["title"])),
                cwd: None,
                pid: None,
                cols: None,
                rows: None,
                can: Vec::new(),
            })
        })
        .collect()
}

/// A tmux pane named by a listing id, with its server's socket verified again.
fn tmux_target(roots: &Roots, uid: u32, id: &str) -> Result<(PathBuf, tmux::PaneId)> {
    let unknown = || Error::usage(format!("`{id}` is not a pane id. List them with `matrix-node panes`."));
    let mut parts = id.splitn(3, ':');
    let (kind, name, pane) = (parts.next(), parts.next(), parts.next());
    match kind {
        Some("tmux") => {}
        Some("zellij" | "herdr") => {
            return Err(Error::local(
                "Reading and typing from here work for tmux panes only so far. This pane keeps running where it is.",
            ))
        }
        _ => return Err(unknown()),
    }
    let name = name.filter(|name| plain_name(name)).ok_or_else(unknown)?;
    // `%<n>@<pid>`: the pane, and the program that was in it when listed.
    let (pane, pid) = pane.and_then(|pane| pane.split_once('@')).ok_or_else(unknown)?;
    let pane = tmux::PaneId::parse(pane).ok_or_else(unknown)?;
    let pid: u32 = pid.parse().ok().filter(|_| pid.len() <= 10).ok_or_else(unknown)?;
    let socket = roots.tmux.join(name);
    // Checked again at every use: the listing may be minutes old.
    socket::verify_for_reuse(&socket, uid).map_err(|reason| {
        Error::local(format!("Skipped {id}: {}. Nothing was sent to it.", reason.describe()))
    })?;
    // After a tmux restart `%0` is a different shell. The id only reaches
    // the pane that still runs the program it was listed with.
    let same = tmux::list(&socket)?.iter().any(|listed| listed.pane == pane.as_str() && listed.pid == pid);
    if !same {
        return Err(Error::local(format!(
            "{id} is not running any more (the pane was closed or tmux restarted). Nothing was sent. \
             List the current panes with `matrix-node panes`."
        )));
    }
    Ok((socket, pane))
}

/// What `matrix-node panes ...` was asked to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PanesCommand {
    List {
        json: bool,
    },
    Read {
        id: String,
        lines: u32,
    },
    /// Types what arrives on standard input.
    Input {
        id: String,
    },
    Resize {
        id: String,
        cols: u16,
        rows: u16,
    },
}

pub const DEFAULT_READ_LINES: u32 = 200;

pub fn command(
    env: EnvLookup<'_>,
    command: &PanesCommand,
    input: &mut dyn std::io::Read,
    out: &mut dyn std::io::Write,
) -> Result<()> {
    let uid = crate::privilege::current_uid();
    let roots = Roots::from_env(env, uid);
    let text = match command {
        PanesCommand::List { json } => {
            let listing = discover(&roots, uid);
            if *json {
                let mut text = serde_json::to_string_pretty(&listing)
                    .map_err(|err| Error::local(format!("Could not encode the pane list: {err}")))?;
                text.push('\n');
                text
            } else {
                to_text(&listing)
            }
        }
        PanesCommand::Read { id, lines } => {
            let (socket, pane) = tmux_target(&roots, uid, id)?;
            tmux::read(&socket, &pane, *lines)?
        }
        PanesCommand::Input { id } => {
            // Read everything first: the ownership check must not go stale
            // while standard input is still open.
            let mut typed = String::new();
            let mut limited = std::io::Read::take(input, tmux::MAX_INPUT_BYTES as u64 + 1);
            std::io::Read::read_to_string(&mut limited, &mut typed)
                .map_err(|_| Error::local("Input must be text (UTF-8)."))?;
            let (socket, pane) = tmux_target(&roots, uid, id)?;
            tmux::input(&socket, &pane, &typed)?;
            String::new()
        }
        PanesCommand::Resize { id, cols, rows } => {
            let (socket, pane) = tmux_target(&roots, uid, id)?;
            tmux::resize(&socket, &pane, *cols, *rows)?;
            String::new()
        }
    };
    out.write_all(text.as_bytes()).map_err(|err| Error::local(format!("Could not write output: {err}")))
}

fn to_text(listing: &Listing) -> String {
    let mut text = String::new();
    if listing.panes.is_empty() {
        text.push_str("No running tmux, zellij or herdr sessions of yours were found on this machine.\n");
    }
    for pane in &listing.panes {
        let what = pane.command.as_deref().unwrap_or("session");
        let place = pane.cwd.as_deref().map(|cwd| format!(" in {cwd}")).unwrap_or_default();
        text.push_str(&format!(
            "{:<24} {:<7} {} ({}){place}\n",
            pane.id,
            pane.multiplexer.name(),
            what,
            pane.session
        ));
    }
    for skipped in &listing.skipped {
        text.push_str(&format!(
            "Skipped {} session at {}: {}.\n",
            skipped.multiplexer.name(),
            skipped.socket.display(),
            skipped.reason.describe()
        ));
    }
    text
}

#[cfg(test)]
mod tests;
