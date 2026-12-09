//! The handful of things matrix-node asks a running tmux server.
//!
//! Every request is built by [`Ask::args`], and that is the whole
//! vocabulary: list the panes, read one, type into one, resize one.
//! Nothing here can end a session, a window, a pane or the server, during
//! attach or when an import is undone (spec 2798 §6.5).

use std::ffi::OsString;
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use serde::Serialize;

use crate::error::{Error, Result};
use crate::exec::run_with_timeout;

const TIMEOUT: Duration = Duration::from_secs(5);
/// One `send-keys` argument. Larger input is sent in several calls.
const INPUT_CHUNK_BYTES: usize = 8 * 1024;
pub const MAX_INPUT_BYTES: usize = 256 * 1024;
pub const MAX_READ_LINES: u32 = 10_000;
const MAX_PANES: usize = 512;
/// Printable separators only: without a UTF-8 locale tmux rewrites
/// control characters, tabs included, in what it prints. The six numeric
/// fields come first, split by spaces. Then the session name (tmux allows
/// no `:` in one), the program's name (a process name, so no `/`) and the
/// folder, which is last because it may hold anything but a newline.
const LIST_FORMAT: &str = "#{pane_id} #{window_index} #{pane_index} #{pane_pid} #{pane_width} #{pane_height} #{session_name}:#{pane_current_command}:#{pane_current_path}";

/// A tmux pane id as tmux prints it: `%` and a number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaneId(String);

impl PaneId {
    pub fn parse(raw: &str) -> Option<PaneId> {
        let digits = raw.strip_prefix('%')?;
        (!digits.is_empty() && digits.len() <= 9 && digits.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| PaneId(raw.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TmuxPane {
    pub pane: String,
    pub session: String,
    pub window: u32,
    pub index: u32,
    pub pid: u32,
    pub cols: u32,
    pub rows: u32,
    /// The program in the pane, as tmux names it (`claude`, `zsh`, ...).
    pub command: String,
    pub cwd: String,
}

/// Everything matrix-node may ask of a tmux server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ask<'a> {
    List,
    /// The last `lines` lines of scrollback plus the visible screen.
    Read {
        pane: &'a PaneId,
        lines: u32,
    },
    /// Typed into the pane exactly as given.
    Input {
        pane: &'a PaneId,
        text: &'a str,
    },
    Resize {
        pane: &'a PaneId,
        cols: u16,
        rows: u16,
    },
}

impl Ask<'_> {
    /// The tmux arguments after `-S <socket>`.
    pub fn args(&self) -> Vec<OsString> {
        let text = |parts: &[&str]| parts.iter().map(OsString::from).collect::<Vec<_>>();
        match self {
            Ask::List => text(&["list-panes", "-a", "-F", LIST_FORMAT]),
            Ask::Read { pane, lines } => {
                let start = format!("-{}", (*lines).clamp(1, MAX_READ_LINES));
                text(&["capture-pane", "-p", "-J", "-t", pane.as_str(), "-S", &start])
            }
            // `-l`: literal characters, never key names. `--`: the text is
            // never read as an option, whatever it starts with.
            Ask::Input { pane, text: typed } => {
                // tmux splits commands on an argument's trailing `;` before
                // `send-keys` ever sees it; `\;` is how one is typed.
                let escaped;
                let typed = match typed.strip_suffix(';') {
                    Some(body) => {
                        escaped = format!("{body}\\;");
                        escaped.as_str()
                    }
                    None => typed,
                };
                text(&["send-keys", "-t", pane.as_str(), "-l", "--", typed])
            }
            Ask::Resize { pane, cols, rows } => {
                text(&["resize-pane", "-t", pane.as_str(), "-x", &cols.to_string(), "-y", &rows.to_string()])
            }
        }
    }
}

fn ask(socket: &Path, ask: &Ask<'_>) -> Result<String> {
    let mut command = Command::new("tmux");
    command.arg("-S").arg(socket).args(ask.args());
    // Never this node's own tmux client state.
    command.env_remove("TMUX").env_remove("TMUX_PANE");
    match run_with_timeout(&mut command, TIMEOUT) {
        Ok(output) if output.success => Ok(output.stdout),
        Ok(output) => {
            let said = output.stderr.trim();
            Err(Error::local(if said.contains("can't find pane") || said.contains("can't find") {
                "That pane no longer exists.".to_string()
            } else {
                format!("tmux did not answer as expected ({}).", first_line(said))
            }))
        }
        Err(_) => Err(Error::local("tmux is not installed or did not answer in time.")),
    }
}

fn first_line(text: &str) -> String {
    let line: String =
        text.lines().next().unwrap_or("no message").chars().filter(|c| !c.is_control()).collect();
    line.chars().take(120).collect()
}

pub fn list(socket: &Path) -> Result<Vec<TmuxPane>> {
    Ok(parse_list(&ask(socket, &Ask::List)?))
}

/// One pane per line. A line that does not parse is skipped, so one odd
/// pane cannot hide the rest.
pub fn parse_list(output: &str) -> Vec<TmuxPane> {
    output
        .lines()
        .filter_map(|line| {
            let mut fields = line.splitn(7, ' ');
            let pane = PaneId::parse(fields.next()?)?;
            let window = fields.next()?.parse().ok()?;
            let index = fields.next()?.parse().ok()?;
            let pid = fields.next()?.parse().ok()?;
            let cols = fields.next()?.parse().ok()?;
            let rows = fields.next()?.parse().ok()?;
            let (session, rest) = fields.next()?.split_once(':')?;
            // The folder starts at the first `:/`; a pane whose folder is
            // unknown has nothing after the last `:`.
            let (command, cwd) = match rest.find(":/") {
                Some(at) => (&rest[..at], &rest[at + 1..]),
                None => rest.rsplit_once(':')?,
            };
            Some(TmuxPane {
                pane: pane.0,
                session: printable(session, 128),
                window,
                index,
                pid,
                cols,
                rows,
                command: printable(command, 128),
                cwd: printable(cwd, 4096),
            })
        })
        .take(MAX_PANES)
        .collect()
}

/// Names come from whoever started the session: keep them printable and bounded.
fn printable(raw: &str, max_chars: usize) -> String {
    raw.chars().filter(|c| !c.is_control()).take(max_chars).collect()
}

pub fn read(socket: &Path, pane: &PaneId, lines: u32) -> Result<String> {
    ask(socket, &Ask::Read { pane, lines })
}

/// Types `text` into the pane. NUL cannot be typed, and more than
/// [`MAX_INPUT_BYTES`] at once is refused.
pub fn input(socket: &Path, pane: &PaneId, text: &str) -> Result<()> {
    if text.len() > MAX_INPUT_BYTES {
        return Err(Error::local(format!("Input is limited to {} KiB at a time.", MAX_INPUT_BYTES / 1024)));
    }
    if text.contains('\0') {
        return Err(Error::local("Input cannot contain NUL characters."));
    }
    for chunk in chunks(text, INPUT_CHUNK_BYTES) {
        ask(socket, &Ask::Input { pane, text: chunk })?;
    }
    Ok(())
}

pub fn resize(socket: &Path, pane: &PaneId, cols: u16, rows: u16) -> Result<()> {
    if !(1..=1000).contains(&cols) || !(1..=1000).contains(&rows) {
        return Err(Error::local("A pane is between 1 and 1000 columns and rows."));
    }
    ask(socket, &Ask::Resize { pane, cols, rows }).map(|_| ())
}

/// Splits on character boundaries into pieces of at most `max` bytes.
fn chunks(text: &str, max: usize) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let mut end = rest.len().min(max);
        while !rest.is_char_boundary(end) {
            end -= 1;
        }
        let (piece, tail) = rest.split_at(end);
        pieces.push(piece);
        rest = tail;
    }
    pieces
}

#[cfg(test)]
mod tests {
    use super::*;

    fn joined(ask: &Ask<'_>) -> String {
        ask.args().iter().map(|arg| arg.to_string_lossy().into_owned()).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn pane_ids_are_a_percent_sign_and_a_number_and_nothing_else() {
        assert_eq!(PaneId::parse("%0").unwrap().as_str(), "%0");
        assert!(PaneId::parse("%123456789").is_some());
        for bad in ["", "%", "3", "%-1", "%1;kill-server", "%1 ", "%1234567890", "%a", "$1", "@1", "%1\n"] {
            assert!(PaneId::parse(bad).is_none(), "{bad:?}");
        }
    }

    #[test]
    fn the_whole_vocabulary_is_four_harmless_commands() {
        let pane = PaneId::parse("%7").unwrap();
        let asks = [
            Ask::List,
            Ask::Read { pane: &pane, lines: 200 },
            Ask::Input { pane: &pane, text: "ls\r" },
            Ask::Resize { pane: &pane, cols: 120, rows: 40 },
        ];
        let verbs: Vec<String> =
            asks.iter().map(|ask| ask.args()[0].to_string_lossy().into_owned()).collect();
        assert_eq!(verbs, ["list-panes", "capture-pane", "send-keys", "resize-pane"]);
        for ask in &asks {
            let line = joined(ask);
            for banned in
                ["kill", "detach", "respawn", "run-shell", "source", "set-", "if-shell", "pipe-pane"]
            {
                assert!(!line.contains(banned), "{line}");
            }
        }
        assert_eq!(joined(&asks[1]), "capture-pane -p -J -t %7 -S -200");
        assert_eq!(joined(&asks[3]), "resize-pane -t %7 -x 120 -y 40");
    }

    #[test]
    fn typed_text_is_always_literal_and_never_an_option_or_a_key_name() {
        let pane = PaneId::parse("%7").unwrap();
        // Text that looks like an option, a key name or another command.
        // A trailing `;` would end the command for tmux: it is escaped.
        let args = Ask::Input { pane: &pane, text: "echo done;" }.args();
        assert_eq!(args.last().unwrap().to_string_lossy(), "echo done\\;");
        let args = Ask::Input { pane: &pane, text: ";" }.args();
        assert_eq!(args.last().unwrap().to_string_lossy(), "\\;");
        for typed in ["-t %1 kill-server", "Enter", "; kill-server", "C-c"] {
            let args = Ask::Input { pane: &pane, text: typed }.args();
            let args: Vec<String> = args.iter().map(|arg| arg.to_string_lossy().into_owned()).collect();
            assert_eq!(args, ["send-keys", "-t", "%7", "-l", "--", typed], "{typed}");
        }
    }

    #[test]
    fn reads_are_clamped_to_a_sane_number_of_lines() {
        let pane = PaneId::parse("%1").unwrap();
        assert!(joined(&Ask::Read { pane: &pane, lines: 0 }).ends_with("-S -1"));
        assert!(joined(&Ask::Read { pane: &pane, lines: u32::MAX }).ends_with("-S -10000"));
    }

    #[test]
    fn the_pane_list_is_parsed_line_by_line_and_odd_lines_are_skipped() {
        let output = "%0 0 0 4242 200 50 main:claude:/home/ada/code/app\n\
                      not a pane line\n\
                      %3 2 1 77 80 24 work\u{1b}[31m:zsh:/tmp/with space:and:/colons\n\
                      %4 0 0 9 80 24 solo:vim:\n\
                      %x 0 0 1 1 1 bad:sh:/\n";
        let panes = parse_list(output);
        assert_eq!(panes.len(), 3);
        assert_eq!(
            panes[0],
            TmuxPane {
                pane: "%0".into(),
                session: "main".into(),
                window: 0,
                index: 0,
                pid: 4242,
                cols: 200,
                rows: 50,
                command: "claude".into(),
                cwd: "/home/ada/code/app".into(),
            }
        );
        // Control characters are dropped from names; spaces and colons in the folder survive.
        assert_eq!(
            (panes[1].session.as_str(), panes[1].command.as_str(), panes[1].cwd.as_str()),
            ("work[31m", "zsh", "/tmp/with space:and:/colons")
        );
        // A pane with no known folder still lists.
        assert_eq!((panes[2].command.as_str(), panes[2].cwd.as_str()), ("vim", ""));
    }

    #[test]
    fn the_list_format_uses_no_characters_tmux_would_rewrite() {
        assert!(LIST_FORMAT.chars().all(|c| !c.is_control()), "{LIST_FORMAT:?}");
    }

    #[test]
    fn input_is_bounded_and_split_on_character_boundaries() {
        let pane = PaneId::parse("%1").unwrap();
        let socket = Path::new("/nonexistent/socket");
        let too_much = "a".repeat(MAX_INPUT_BYTES + 1);
        assert!(input(socket, &pane, &too_much).unwrap_err().to_string().contains("limited to 256 KiB"));
        assert!(input(socket, &pane, "a\0b").unwrap_err().to_string().contains("NUL"));
        assert!(resize(socket, &pane, 0, 24).is_err());
        assert!(resize(socket, &pane, 80, 1001).is_err());

        let text = "é".repeat(5); // 10 bytes
        assert_eq!(chunks(&text, 3), vec!["é", "é", "é", "é", "é"], "never cut inside a character");
        assert_eq!(chunks("abcdef", 4), vec!["abcd", "ef"]);
        assert!(chunks("", 4).is_empty());
    }
}
