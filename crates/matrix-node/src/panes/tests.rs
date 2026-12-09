use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::process::Command;
use std::time::{Duration, Instant};

use super::*;
use crate::herdr::client::testing::{fake_core_serving, hello, After};

fn me() -> u32 {
    crate::privilege::current_uid()
}

/// Empty, private socket directories for all three multiplexers.
fn roots(root: &Path) -> Roots {
    // Whatever the umask of the test run made it: nobody else may write
    // anywhere on the way to a socket.
    std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700)).unwrap();
    let roots = Roots {
        tmux: root.join("tmux"),
        zellij: root.join("zellij"),
        herdr: root.join("herdr"),
        herdr_state: Some(root.join("herdr-state")),
    };
    for dir in [&roots.tmux, &roots.zellij, &roots.herdr] {
        std::fs::create_dir(dir).unwrap();
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    roots
}

/// A real tmux server of this test's own, on its own socket. Ending it is
/// the test's business, not the product's: the product has no such command.
struct TmuxServer {
    socket: PathBuf,
}

impl TmuxServer {
    /// `None` when tmux is not installed (unless the run requires it).
    fn start(socket: &Path) -> Option<TmuxServer> {
        let started = Command::new("tmux")
            .arg("-S")
            .arg(socket)
            .args(["-f", "/dev/null", "new-session", "-d", "-s", "work", "-x", "100", "-y", "30", "sh"])
            .env_remove("TMUX")
            .status();
        match started {
            Ok(status) if status.success() => Some(TmuxServer { socket: socket.to_path_buf() }),
            _ if std::env::var_os("MATRIX_NODE_REQUIRE_TMUX").is_some() => {
                panic!("tmux is required for this test run and could not be started")
            }
            _ => {
                eprintln!("tmux is not installed; the real-tmux checks did not run");
                None
            }
        }
    }
}

impl Drop for TmuxServer {
    fn drop(&mut self) {
        let _ =
            Command::new("tmux").arg("-S").arg(&self.socket).arg("kill-server").env_remove("TMUX").status();
    }
}

fn wait_for(what: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !ready() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn each_multiplexer_is_looked_for_where_it_keeps_its_sockets() {
    let env = |name: &str| match name {
        "XDG_RUNTIME_DIR" => Some("/run/user/1000".to_string()),
        _ => None,
    };
    let roots = Roots::from_env(&env, 1000);
    assert_eq!(roots.tmux, Path::new("/tmp/tmux-1000"));
    assert_eq!(roots.zellij, Path::new("/run/user/1000/zellij"));
    assert_eq!(roots.herdr, Path::new("/run/user/1000/herdr-core"));
    assert_eq!(roots.herdr_state, None, "no home to look under");

    let custom = |name: &str| match name {
        "TMUX_TMPDIR" => Some("/var/tmux".to_string()),
        "ZELLIJ_SOCKET_DIR" => Some("/var/zj".to_string()),
        "TMPDIR" => Some("/var/tmp".to_string()),
        "HOME" => Some("/home/ada".to_string()),
        // Relative values are ignored, as a path they cannot be trusted.
        "XDG_RUNTIME_DIR" => Some("run".to_string()),
        _ => None,
    };
    let roots = Roots::from_env(&custom, 501);
    assert_eq!(roots.tmux, Path::new("/var/tmux/tmux-501"));
    assert_eq!(roots.zellij, Path::new("/var/zj"));
    assert!(
        roots.herdr == Path::new("/var/tmp/herdr-core-501")
            || roots.herdr == Path::new("/run/user/501/herdr-core"),
        "{:?}",
        roots.herdr
    );
    assert_eq!(roots.herdr_state.as_deref(), Some(Path::new("/home/ada/.local/state/herdr-core")));
}

#[test]
fn a_machine_with_no_sessions_lists_nothing_and_says_so() {
    let root = tempfile::tempdir().unwrap();
    let listing = discover(&roots(root.path()), me());
    assert_eq!(listing, Listing::default());
    assert!(to_text(&listing).contains("No running tmux, zellij or herdr sessions"));
    // Missing directories are the normal case, not an error.
    let nowhere = Roots {
        tmux: root.path().join("a"),
        zellij: root.path().join("b"),
        herdr: root.path().join("c"),
        herdr_state: Some(root.path().join("d")),
    };
    assert_eq!(discover(&nowhere, me()), Listing::default());
}

#[test]
fn a_running_tmux_pane_is_listed_read_typed_into_and_left_running() {
    let root = tempfile::tempdir().unwrap();
    let roots = roots(root.path());
    let Some(server) = TmuxServer::start(&roots.tmux.join("main")) else {
        return;
    };
    let listing = discover(&roots, me());
    assert_eq!(listing.skipped, Vec::new());
    assert_eq!(listing.panes.len(), 1, "{listing:?}");
    let pane = &listing.panes[0];
    let pid = pane.pid.expect("pid");
    assert_eq!(pane.id, format!("tmux:main:%0@{pid}"));
    assert_eq!((pane.multiplexer, pane.session.as_str()), (Multiplexer::Tmux, "work"));
    assert_eq!((pane.cols, pane.rows), (Some(100), Some(30)));
    assert_eq!(pane.can, ["read", "input", "resize"]);

    let (socket, target) = tmux_target(&roots, me(), &pane.id).unwrap();
    assert_eq!(socket, server.socket);
    // Typed text is literal: the shell does the arithmetic, so the answer
    // on screen proves the keys arrived and ran.
    tmux::input(&socket, &target, "echo matrix-$((40+2))\r").unwrap();
    wait_for("the pane to show the command's output", || {
        tmux::read(&socket, &target, 50).is_ok_and(|screen| screen.contains("matrix-42"))
    });
    // A chunk that ends in `;` arrives whole (tmux would otherwise eat it).
    tmux::input(&socket, &target, "echo 'tail;").unwrap();
    tmux::input(&socket, &target, "'\r").unwrap();
    wait_for("the semicolon to show", || {
        tmux::read(&socket, &target, 50).is_ok_and(|screen| screen.lines().any(|line| line.trim() == "tail;"))
    });
    // An id from an earlier listing whose program is gone reaches nothing.
    let stale = format!("tmux:main:%0@{}", pid + 1);
    let err = tmux_target(&roots, me(), &stale).unwrap_err().to_string();
    assert!(err.contains("is not running any more") && err.contains("Nothing was sent"), "{err}");
    // Text that looks like tmux commands is only ever typed.
    tmux::input(&socket, &target, "; kill-server\r").unwrap();
    tmux::resize(&socket, &target, 90, 25).unwrap();
    // The same program is still running in the same pane.
    let after = discover(&roots, me());
    assert_eq!(after.panes.len(), 1);
    assert_eq!(after.panes[0].pid, Some(pid));

    // A pane that does not exist is a plain message, not a crash.
    let gone = tmux::PaneId::parse("%99").unwrap();
    assert!(tmux::read(&socket, &gone, 10).unwrap_err().to_string().contains("no longer exists"));
}

#[test]
fn sessions_that_fail_the_ownership_check_are_skipped_and_named() {
    let root = tempfile::tempdir().unwrap();
    let roots = roots(root.path());
    // A link in the tmux directory, pointing at a real socket elsewhere.
    let elsewhere = root.path().join("real.sock");
    let _listener = UnixListener::bind(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, roots.tmux.join("linked")).unwrap();
    // An ordinary file with a socket's name.
    std::fs::write(roots.tmux.join("plain"), "x").unwrap();
    // A dead socket: no session at all, so not even mentioned.
    drop(UnixListener::bind(roots.tmux.join("dead")).unwrap());
    // Names that could not be put on a command line are ignored.
    std::fs::write(roots.tmux.join("bad name;rm"), "x").unwrap();

    let listing = discover(&roots, me());
    assert!(listing.panes.is_empty());
    let skipped: Vec<(String, Refusal)> = listing
        .skipped
        .iter()
        .map(|skipped| (skipped.socket.file_name().unwrap().to_string_lossy().into_owned(), skipped.reason))
        .collect();
    // The link is named. The ordinary file is no session and is not mentioned.
    assert_eq!(skipped, vec![("linked".to_string(), Refusal::Symlink)]);
    let text = to_text(&listing);
    assert!(text.contains("Skipped tmux session at") && text.contains("it is a symlink"), "{text}");

    // Somebody else's sessions: every one is a uid mismatch.
    let listing = discover(&roots, me().wrapping_add(1));
    assert!(listing.skipped.iter().any(|skipped| skipped.reason == Refusal::UidMismatch), "{listing:?}");
    assert!(to_text(&listing).contains("Matrix only attaches sessions owned by your account"));
}

#[test]
fn a_pane_id_is_checked_before_anything_is_sent() {
    let root = tempfile::tempdir().unwrap();
    let roots = roots(root.path());
    for id in [
        "",
        "tmux",
        "tmux:main",
        "tmux:main:%1",
        "tmux:main:3@7",
        "tmux:../x:%1@7",
        "tmux:main:%1@7;kill-server",
        "tmux:main:%1@x",
        "screen:a:%1@7",
    ] {
        let err = tmux_target(&roots, me(), id).unwrap_err();
        assert_eq!(err.exit_code(), 2, "{id}: {err}");
    }
    for id in ["zellij:work", "herdr:default:t1"] {
        let err = tmux_target(&roots, me(), id).unwrap_err().to_string();
        assert!(err.contains("tmux panes only so far"), "{err}");
    }
    // A well-formed id whose server is not there (or not ours).
    let err = tmux_target(&roots, me(), "tmux:main:%0@7").unwrap_err().to_string();
    assert!(err.starts_with("Skipped tmux:main:%0@7:") && err.contains("Nothing was sent"), "{err}");
}

#[test]
fn zellij_sessions_and_live_herdr_terminals_are_listed() {
    let root = tempfile::tempdir().unwrap();
    let roots = roots(root.path());
    let version = roots.zellij.join("contract_version_1");
    std::fs::create_dir(&version).unwrap();
    let _zellij = UnixListener::bind(version.join("deploy")).unwrap();
    std::fs::set_permissions(version.join("deploy"), std::fs::Permissions::from_mode(0o700)).unwrap();
    // One connection: the ownership check and the listing share it.
    let core = fake_core_serving(&roots.herdr.join("default.sock"), &hello("0.1.23"), After::Stall, 1);
    // A core on a machine without a runtime directory keeps its socket
    // beside the session's state.
    let state_session = roots.herdr_state.as_ref().unwrap().join("work");
    std::fs::create_dir_all(&state_session).unwrap();
    std::fs::set_permissions(&state_session, std::fs::Permissions::from_mode(0o700)).unwrap();
    let beside_state = fake_core_serving(&state_session.join("work.sock"), &hello("0.1.23"), After::Stall, 1);
    // A terminal's own holder socket is not a core.
    let _holder = UnixListener::bind(roots.herdr.join("default.holder.0a1b2c3d.sock")).unwrap();

    let listing = discover(&roots, me());
    assert_eq!(listing.skipped, Vec::new());
    let ids: Vec<&str> = listing.panes.iter().map(|pane| pane.id.as_str()).collect();
    // Of the fake core's three entries, only the live, well-formed one.
    assert_eq!(ids, ["zellij:deploy", "herdr:default:t1", "herdr:work:t1"]);
    let _ = beside_state.join();
    assert_eq!(listing.panes[1].command.as_deref(), Some("claude"));
    assert!(listing.panes.iter().all(|pane| pane.can.is_empty()), "listed, not yet usable from here");
    let calls = core.join().unwrap();
    assert_eq!(calls.len(), 1);
    assert!(calls[0].contains("terminal.list") && !calls[0].contains("kill"), "{}", calls[0]);
}
