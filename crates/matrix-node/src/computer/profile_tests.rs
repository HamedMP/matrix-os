#![allow(clippy::unwrap_used)]

use super::*;
use std::fs;
use std::io::BufReader;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Instant;

const NODE: &str = "0b9f3c1e-7a52-4d6f-9c3a-5e8b1f2a4d77";
const SLOT: &str = "owned-3fa91c07";

fn write_json(path: &Path, value: &serde_json::Value) {
    fsutil::write_private_atomic(path, value.to_string().as_bytes()).unwrap();
}

fn fixture(paths: &NodePaths, root: &Path) {
    NodeRecord {
        node_id: NODE.into(),
        owner_id: "user_example".into(),
        display_name: "Fixture".into(),
        revision: 1,
        platform_url: "https://matrix.example".into(),
        paired_at: "2026-12-10T00:00:00Z".into(),
        tailscale_login_server: None,
    }
    .save(paths)
    .unwrap();
    write_json(
        &paths.config_dir.join("host.json"),
        &json!({"requested": true, "nodeId": NODE,
        "grant": {"runtimeSlot": SLOT, "hostEpoch": 3}}),
    );

    let runtime_dir = root.join("runtime");
    fsutil::ensure_private_dir(&runtime_dir).unwrap();
    let node = runtime_dir.join("node");
    fs::write(&node, include_bytes!("../../tests/fixtures/fake-gateway.py")).unwrap();
    fs::set_permissions(&node, fs::Permissions::from_mode(0o700)).unwrap();
    write_json(
        &paths.config_dir.join("nodejs-runtime.json"),
        &json!({"dir": runtime_dir,
        "version": runtime::VERSION, "nodeSha256": fsutil::sha256_file(&node).unwrap()}),
    );

    let dir = root.join("bundle");
    fsutil::ensure_private_dir(&dir.join("gateway")).unwrap();
    let entry = dir.join(bundle::ENTRY);
    let description = dir.join("bundle.json");
    let target = target().unwrap();
    write_json(
        &description,
        &json!({"version": "1.0.0", "entry": bundle::ENTRY, "target": target, "node": "24"}),
    );
    fs::write(&entry, b"// fixture entry\n").unwrap();
    write_json(
        &paths.config_dir.join("gateway-bundle.json"),
        &json!({"current": {"dir": dir,
        "version": "1.0.0", "target": target, "archiveSha256": "0".repeat(64),
        "descriptionSha256": fsutil::sha256_file(&description).unwrap(), "entrySha256": fsutil::sha256_file(&entry).unwrap()}}),
    );
}

fn wait_for(paths: &NodePaths, state: State) -> Binding {
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let binding = super::super::server::read_status(paths).unwrap();
        if binding.state == state {
            return binding;
        }
        assert!(Instant::now() < deadline, "wanted {state:?}, got {binding:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn an_enabled_computer_starts_a_linked_gateway_and_off_drains_it() {
    let root = tempfile::tempdir().unwrap();
    fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let paths = NodePaths {
        config_dir: root.path().join("c"),
        state_dir: root.path().join("s"),
        bin_dir: root.path().join("b"),
    };
    fixture(&paths, root.path());
    let env = |_: &str| None;
    let account = root.path().canonicalize().unwrap();
    let home = launch::gateway_home(&account);
    launch::prepare_home(&home, crate::privilege::current_uid()).unwrap();
    fs::write(home.join("mode"), "migrating").unwrap();
    fs::write(home.join("chat-data"), "welcome").unwrap();
    let live = Live::default();
    let for_socket = live.clone();
    let socket_paths = paths.clone();
    let _socket =
        super::super::server::start(&paths, move || for_socket.status(&socket_paths, &|_| None)).unwrap();
    let before = wait_for(&paths, State::Off).connection_epoch.unwrap();

    let shutdown = AtomicBool::new(false);
    let mut logs = Vec::new();
    let logger = Logger::new(Level::Info, &mut logs);
    std::thread::scope(|scope| {
        let thread = scope.spawn(|| {
            supervise(
                &paths,
                &env,
                &live,
                &|| shutdown.load(Ordering::Acquire),
                |paths, authority, epoch| installed_launch(paths, authority, epoch, account.clone()),
                &keep::Policy::default(),
                &logger,
            )
        });
        struct StopOnDrop<'a>(&'a AtomicBool);
        impl Drop for StopOnDrop<'_> {
            fn drop(&mut self) {
                self.0.store(true, Ordering::Release);
            }
        }
        let stop = StopOnDrop(&shutdown);
        Enabled::save(&paths, Authority::current(&paths, &env).unwrap()).unwrap();
        let starting = wait_for(&paths, State::Starting);
        let ready = wait_for(&paths, State::Ready);
        assert!(ready.connection_epoch.unwrap() > before);
        assert_eq!(ready.connection_epoch, starting.connection_epoch);
        let seen: serde_json::Value =
            serde_json::from_slice(&fs::read(home.join("seen.json")).unwrap()).unwrap();
        assert_eq!(
            seen["identity"],
            json!({"ownerId": "user_example", "machineId": NODE,
            "runtimeSlot": SLOT, "hostEpoch": 3, "revision": 1, "connectionEpoch": ready.connection_epoch})
        );
        assert_eq!(seen["env"]["HOME"], json!(account));

        let socket = super::super::server::socket_path(&paths);
        let mut client = super::super::server::connect_once(&socket).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        writeln!(
            client,
            "{}",
            json!({"v": 1, "op": "session", "expect": {
                "ownerId": "user_example", "machineId": NODE, "runtimeSlot": SLOT,
                "connectionEpoch": ready.connection_epoch
            }})
        )
        .unwrap();
        let mut line = String::new();
        BufReader::new(client).read_line(&mut line).unwrap();
        let session: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(session, json!({"v": 1, "ok": false, "error": "not_ready", "state": "ready"}));

        disable(&paths, &mut Vec::new()).unwrap();
        wait_for(&paths, State::Off);
        let requests = fs::read_to_string(home.join("requests.log")).unwrap();
        assert!(requests
            .lines()
            .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
            .any(|request| request["target"] == "/supervisor/quiesce"
                && request["body"].as_str().is_some_and(|body| body.contains("\"reason\":\"stop\""))));
        assert_eq!(fs::read_to_string(home.join("chat-data")).unwrap(), "welcome");
        assert!(super::super::server::connect_once(&launch::socket_path(&home)).is_err());
        drop(stop);
        thread.join().unwrap();
    });

    Enabled::save(&paths, Authority::current(&paths, &env).unwrap()).unwrap();
    assert_eq!(uninstall(&paths).unwrap(), Some(vec![]));
    assert!(!Enabled::path(&paths).exists());
    assert!(!root.path().join("runtime/node").exists());
    assert!(!root.path().join("bundle").exists());
    assert_eq!(fs::read_to_string(home.join("chat-data")).unwrap(), "welcome");
}
