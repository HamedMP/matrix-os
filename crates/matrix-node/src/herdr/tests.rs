use std::cell::Cell;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::rc::Rc;

use super::client::testing::{fake_core, fake_core_serving, hello, After};
use super::*;

fn node_paths(root: &Path) -> NodePaths {
    NodePaths { config_dir: root.join("c"), state_dir: root.join("s"), bin_dir: root.join("b") }
}

/// A core home under `root`, with something executable where the binary goes.
fn installed(root: &Path) -> CorePaths {
    // Whatever the umask of the test run made it.
    std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700)).unwrap();
    let core = CorePaths { binary: root.join("share/herdr-core"), home: root.join("s/herdr") };
    std::fs::create_dir_all(core.binary.parent().unwrap()).unwrap();
    std::fs::set_permissions(core.binary.parent().unwrap(), std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(&core.binary, "#!/bin/sh\n").unwrap();
    core.prepare().unwrap();
    std::fs::create_dir_all(core.socket().parent().unwrap()).unwrap();
    core
}

type FakeCore = std::thread::JoinHandle<Vec<String>>;

/// Stands in for `herdr-core server start`: a core of `version` is
/// listening by the time `start` returns.
struct FakeStarter {
    version: Option<&'static str>,
    started: Rc<Cell<u32>>,
    cores: Rc<std::cell::RefCell<Vec<FakeCore>>>,
}

impl Starter for FakeStarter {
    fn start(&mut self, core: &CorePaths) -> Result<()> {
        self.started.set(self.started.get() + 1);
        if let Some(version) = self.version {
            let _ = std::fs::remove_file(core.socket());
            self.cores.borrow_mut().push(fake_core(&core.socket(), &hello(version), After::StopOnRestart));
        }
        Ok(())
    }
}

fn keeper(core: &CorePaths, version: Option<&'static str>) -> (Keeper, Rc<Cell<u32>>) {
    let started = Rc::new(Cell::new(0));
    let starter = FakeStarter { version, started: Rc::clone(&started), cores: Rc::default() };
    (Keeper::new(core.clone(), PINNED_VERSION, Box::new(starter)), started)
}

#[test]
fn every_supported_machine_has_a_pinned_release_and_32_bit_arm_has_none() {
    for (os, arch) in [("linux", "x86_64"), ("linux", "aarch64"), ("macos", "x86_64"), ("macos", "aarch64")] {
        let pin = pin_for(os, arch).unwrap_or_else(|| panic!("no pin for {os} {arch}"));
        assert_eq!(pin.version, PINNED_VERSION);
        assert_eq!(pin.base_url, "https://releases.herdr.dev");
        assert!(
            pin.path.starts_with("/core/0.1.23/herdr-core-") && pin.path.ends_with(".tar.gz"),
            "{}",
            pin.path
        );
        assert!(
            pin.sha256.len() == 64 && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
            "{}",
            pin.sha256
        );
    }
    assert_eq!(pin_for("linux", "arm"), None);
    assert_eq!(pin_for("freebsd", "x86_64"), None);
}

#[test]
fn the_core_lives_in_the_owners_data_directory_and_under_the_nodes_state() {
    let paths = node_paths(Path::new("/home/ada"));
    let env = |name: &str| (name == "HOME").then(|| "/home/ada".to_string());
    let core = CorePaths::resolve(&paths, &env, None).unwrap();
    assert_eq!(core.binary, Path::new("/home/ada/.local/share/matrix-node/herdr-core/herdr-core"));
    assert_eq!(core.socket(), Path::new("/home/ada/s/herdr/run/herdr-core/mx.sock"));

    let xdg = |name: &str| match name {
        "HOME" => Some("/home/ada".to_string()),
        "XDG_DATA_HOME" => Some("/data".to_string()),
        _ => None,
    };
    let core = CorePaths::resolve(&paths, &xdg, None).unwrap();
    assert_eq!(core.binary, Path::new("/data/matrix-node/herdr-core/herdr-core"));
    // What install recorded wins over what this shell would work out.
    let recorded = CorePaths::resolve(&paths, &xdg, Some(Path::new("/elsewhere/herdr-core"))).unwrap();
    assert_eq!(recorded.binary, Path::new("/elsewhere/herdr-core"));
    // No home at all, and nothing recorded: a plain error.
    assert!(CorePaths::resolve(&paths, &|_| None, None).is_err());
}

#[test]
fn a_state_directory_too_deep_for_sockets_is_refused_with_the_fix() {
    let root = tempfile::tempdir().unwrap();
    let deep = root.path().join("d".repeat(90));
    let core = CorePaths { binary: root.path().join("herdr-core"), home: deep };
    let err = core.prepare().unwrap_err().to_string();
    assert!(
        err.contains("too long a path for terminal sockets") && err.contains("MATRIX_NODE_STATE_DIR"),
        "{err}"
    );
}

#[test]
fn looking_tells_the_states_apart_and_changes_nothing() {
    let root = tempfile::tempdir().unwrap();
    let absent = CorePaths { binary: root.path().join("none"), home: root.path().join("s/herdr") };
    assert_eq!(inspect(&absent, PINNED_VERSION).unwrap(), CoreState::NotInstalled);
    assert!(!absent.home.exists(), "looking creates nothing");

    let core = installed(root.path());
    assert_eq!(inspect(&core, PINNED_VERSION).unwrap(), CoreState::Stopped);

    let running = fake_core(&core.socket(), &hello(PINNED_VERSION), After::StopOnRestart);
    assert_eq!(
        inspect(&core, PINNED_VERSION).unwrap(),
        CoreState::Running { version: PINNED_VERSION.to_string() }
    );
    assert!(running.join().unwrap().is_empty(), "nothing was asked of it");

    let other = fake_core(&core.socket(), &hello("0.1.30"), After::StopOnRestart);
    assert_eq!(
        inspect(&core, PINNED_VERSION).unwrap(),
        CoreState::OtherVersion { version: "0.1.30".to_string() }
    );
    let _ = other.join();

    let stranger = fake_core(&core.socket(), "hello yourself", After::StopOnRestart);
    assert_eq!(inspect(&core, PINNED_VERSION).unwrap(), CoreState::Unknown);
    let _ = stranger.join();
}

#[test]
fn a_stopped_core_is_started() {
    let root = tempfile::tempdir().unwrap();
    let core = installed(root.path());
    let (mut keeper, started) = keeper(&core, Some(PINNED_VERSION));
    assert_eq!(keeper.ensure(0).unwrap(), CoreState::Running { version: PINNED_VERSION.to_string() });
    assert_eq!(started.get(), 1);
}

#[test]
fn only_the_binary_install_recorded_is_ever_started() {
    let root = tempfile::tempdir().unwrap();
    let core = installed(root.path());
    let recorded = sha(b"#!/bin/sh\n");
    // Swapped after install.
    std::fs::write(&core.binary, "#!/bin/sh\necho someone else's\n").unwrap();
    let (keeper, started) = keeper(&core, Some(PINNED_VERSION));
    let mut keeper = keeper.requiring(&recorded);
    let err = keeper.ensure(0).unwrap_err().to_string();
    assert!(err.contains("is not the herdr-core matrix-node installed"), "{err}");
    assert_eq!(started.get(), 0);

    // The recorded binary, but in a directory others can write to.
    std::fs::write(&core.binary, "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(core.binary.parent().unwrap(), std::fs::Permissions::from_mode(0o777)).unwrap();
    assert!(keeper.ensure(1).is_err());
    assert_eq!(started.get(), 0);

    // As installed: started.
    std::fs::set_permissions(core.binary.parent().unwrap(), std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(keeper.ensure(2).unwrap(), CoreState::Running { version: PINNED_VERSION.to_string() });
    assert_eq!(started.get(), 1);
}

#[test]
fn a_core_that_is_not_installed_is_reported_and_nothing_is_started() {
    let root = tempfile::tempdir().unwrap();
    let core = CorePaths { binary: root.path().join("none"), home: root.path().join("s/herdr") };
    let (mut keeper, started) = keeper(&core, Some(PINNED_VERSION));
    assert_eq!(keeper.ensure(0).unwrap(), CoreState::NotInstalled);
    assert_eq!(started.get(), 0);
}

#[test]
fn an_older_core_is_asked_to_restart_and_the_pinned_one_takes_over() {
    let root = tempfile::tempdir().unwrap();
    let core = installed(root.path());
    // Two connections: the look, then the restart.
    let old = fake_core_serving(&core.socket(), &hello("0.1.20"), After::StopOnRestart, 2);
    let (mut keeper, started) = keeper(&core, Some(PINNED_VERSION));
    assert_eq!(keeper.ensure(0).unwrap(), CoreState::Running { version: PINNED_VERSION.to_string() });
    assert_eq!(started.get(), 1);
    let calls = old.join().unwrap();
    assert_eq!(calls.len(), 1);
    assert!(calls[0].contains("\"method\":\"server.restart\""), "{}", calls[0]);
}

#[test]
fn a_newer_core_and_a_stranger_are_never_restarted_over() {
    let root = tempfile::tempdir().unwrap();
    let core = installed(root.path());
    let newer = fake_core(&core.socket(), &hello("0.1.30"), After::StopOnRestart);
    let (mut keeper, started) = keeper(&core, Some(PINNED_VERSION));
    assert_eq!(keeper.ensure(0).unwrap(), CoreState::OtherVersion { version: "0.1.30".to_string() });
    assert!(newer.join().unwrap().is_empty(), "it was not asked to restart");

    let stranger = fake_core(&core.socket(), "not a core", After::StopOnRestart);
    assert_eq!(keeper.ensure(1).unwrap(), CoreState::Unknown);
    let _ = stranger.join();
    assert_eq!(started.get(), 0);
}

#[test]
fn an_older_core_that_refuses_is_left_running() {
    let root = tempfile::tempdir().unwrap();
    let core = installed(root.path());
    // The look, the restart that is refused, and the look afterwards.
    let old = fake_core_serving(&core.socket(), &hello("0.1.20"), After::Refuse, 3);
    let (mut keeper, started) = keeper(&core, Some(PINNED_VERSION));
    assert_eq!(keeper.ensure(0).unwrap(), CoreState::OtherVersion { version: "0.1.20".to_string() });
    assert_eq!(started.get(), 0, "nothing is started over a core that is still there");
    let _ = old.join();
}

#[test]
fn a_core_that_will_not_stay_up_is_given_a_rest() {
    let root = tempfile::tempdir().unwrap();
    let core = installed(root.path());
    // The starter "succeeds" but nothing ever listens.
    let (mut keeper, started) = keeper(&core, None);
    for attempt in 0..3 {
        assert_eq!(keeper.ensure(attempt * 60_000).unwrap(), CoreState::Stopped);
    }
    assert_eq!(started.get(), 3);
    assert_eq!(keeper.ensure(200_000).unwrap(), CoreState::Failing);
    assert_eq!(started.get(), 3, "not started a fourth time inside the window");
    // Five minutes after the first attempt it may be tried again.
    assert_eq!(keeper.ensure(301_000).unwrap(), CoreState::Stopped);
    assert_eq!(started.get(), 4);
}

/// A release server with one archive at `/core/x/herdr-core.tar.gz`.
fn release_server(archive: Vec<u8>) -> (String, std::thread::JoinHandle<()>) {
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let url = format!("http://{}", server.server_addr().to_ip().unwrap());
    let handle = std::thread::spawn(move || {
        if let Ok(Some(request)) = server.recv_timeout(Duration::from_secs(10)) {
            let found = request.url() == "/core/x/herdr-core.tar.gz";
            let response = if found {
                tiny_http::Response::from_data(archive)
            } else {
                tiny_http::Response::from_data(Vec::new()).with_status_code(404)
            };
            let _ = request.respond(response);
        }
    });
    (url, handle)
}

fn archive_with(name: &str, contents: &[u8]) -> Vec<u8> {
    let mut builder =
        tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
    let mut header = tar::Header::new_gnu();
    header.set_size(contents.len() as u64);
    header.set_mode(0o755);
    header.set_cksum();
    builder.append_data(&mut header, name, contents).unwrap();
    let mut encoder = builder.into_inner().unwrap();
    encoder.flush().unwrap();
    encoder.finish().unwrap()
}

fn sha(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn pin_at(url: &str, path: &str, sha256: String) -> Pin {
    Pin { version: "0.1.23".to_string(), base_url: url.to_string(), path: path.to_string(), sha256 }
}

#[test]
fn a_release_that_matches_its_checksum_is_installed_executable() {
    let root = tempfile::tempdir().unwrap();
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let archive = archive_with("herdr-core", b"#!/bin/sh\necho core\n");
    let (url, server) = release_server(archive.clone());
    let dest = root.path().join("share/matrix-node/herdr-core/herdr-core");
    let installed = fetch(&pin_at(&url, "/core/x/herdr-core.tar.gz", sha(&archive)), &dest).unwrap();
    server.join().unwrap();
    assert_eq!(std::fs::read(&dest).unwrap(), b"#!/bin/sh\necho core\n");
    assert_eq!(installed, sha(b"#!/bin/sh\necho core\n"));
    assert_eq!(std::fs::metadata(&dest).unwrap().permissions().mode() & 0o777, 0o755);
    let left: Vec<_> =
        std::fs::read_dir(dest.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(left, vec![std::ffi::OsString::from("herdr-core")], "no scratch files left");
}

#[test]
fn a_download_that_does_not_match_the_pin_installs_nothing() {
    let root = tempfile::tempdir().unwrap();
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let archive = archive_with("herdr-core", b"something else entirely");
    let (url, server) = release_server(archive);
    let dest = root.path().join("share/matrix-node/herdr-core/herdr-core");
    // An earlier good install must survive a bad download.
    std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
    std::fs::set_permissions(dest.parent().unwrap(), std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::set_permissions(
        dest.parent().unwrap().parent().unwrap(),
        std::fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    std::fs::set_permissions(root.path().join("share"), std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(&dest, "the good one").unwrap();
    let err = fetch(&pin_at(&url, "/core/x/herdr-core.tar.gz", "0".repeat(64)), &dest).unwrap_err();
    server.join().unwrap();
    assert!(err.to_string().contains("does not match its expected checksum"), "{err}");
    assert_eq!(std::fs::read_to_string(&dest).unwrap(), "the good one");
    assert_eq!(std::fs::read_dir(dest.parent().unwrap()).unwrap().count(), 1, "no scratch files left");
}

#[test]
fn a_missing_release_and_an_archive_without_the_binary_install_nothing() {
    let root = tempfile::tempdir().unwrap();
    std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let dest = root.path().join("share/matrix-node/herdr-core/herdr-core");
    let (url, server) = release_server(Vec::new());
    let err = fetch(&pin_at(&url, "/core/x/other.tar.gz", "0".repeat(64)), &dest).unwrap_err();
    server.join().unwrap();
    assert!(err.to_string().contains("could not be downloaded (HTTP 404)"), "{err}");
    assert!(!dest.exists());

    let archive = archive_with("something-else", b"not the binary");
    let (url, server) = release_server(archive.clone());
    let err = fetch(&pin_at(&url, "/core/x/herdr-core.tar.gz", sha(&archive)), &dest).unwrap_err();
    server.join().unwrap();
    assert!(err.to_string().contains("is not a usable package"), "{err}");
    assert!(!dest.exists());
}

#[test]
fn only_a_service_that_leaves_children_alone_may_host_the_core() {
    use crate::install::InstallRecord;
    use crate::service::Manager;
    let root = tempfile::tempdir().unwrap();
    let unit = root.path().join("matrix-node.service");
    let record = |manager, service_file: Option<&Path>| InstallRecord {
        manager,
        binary_sha256: "a".repeat(64),
        version: "0.1.0".into(),
        previous_sha256: None,
        previous_version: None,
        service_file: service_file.map(Path::to_path_buf),
        service_sha256: None,
        pending_sha256: None,
        pending_version: None,
        state_dir: None,
        herdr_core: None,
    };
    // The built-in supervisor never takes the node's children with it.
    assert!(service_keeps_children(&record(Manager::Builtin, None)));
    // A unit from before matrix-node carried a terminal engine.
    std::fs::write(&unit, "[Service]\nExecStart=/x run\nRestart=always\n").unwrap();
    assert!(!service_keeps_children(&record(Manager::Systemd, Some(&unit))));
    // The unit this version writes.
    std::fs::write(&unit, "[Service]\nExecStart=/x run\nKillMode=process\nRestart=always\n").unwrap();
    assert!(service_keeps_children(&record(Manager::Systemd, Some(&unit))));
    // The same words in a comment do not count, nor does a missing file.
    std::fs::write(&unit, "[Service]\n# KillMode=process would be nice\n").unwrap();
    assert!(!service_keeps_children(&record(Manager::Systemd, Some(&unit))));
    assert!(!service_keeps_children(&record(Manager::Systemd, None)));
    assert!(!service_keeps_children(&record(Manager::Launchd, Some(&unit))));
    std::fs::write(&unit, "<dict><key>AbandonProcessGroup</key><true/></dict>").unwrap();
    assert!(service_keeps_children(&record(Manager::Launchd, Some(&unit))));
    assert!(CoreState::ServiceOutdated.to_text().contains("matrix-node install"));
}

#[test]
fn the_service_files_this_version_writes_let_the_core_run() {
    use crate::service::{launchd_plist, systemd_unit};
    let paths = node_paths(Path::new("/home/ada"));
    let env = |name: &str| (name == "HOME").then(|| "/home/ada".to_string());
    assert!(systemd_unit(&paths, &env).unwrap().contains("\nKillMode=process\n"));
    assert!(launchd_plist(&paths, &env).contains("<key>AbandonProcessGroup</key><true/>"));
}
