use super::{
    discover::{self, Roots},
    plain::Plain,
    rpc::{self, Live},
    stream::{LIVE_BIT, Stream},
    watch::{LAYOUT_DOC, snapshot},
    world,
};
use crate::{link::contracts::Attach, wire};
use serde_json::{Value, json};
use std::{os::unix::net::UnixListener, process::Command, time::Duration};
use tokio::net::UnixStream;

fn pins() -> Value {
    serde_json::from_str(include_str!("../../../../engine/pins.json")).unwrap()
}

fn engine_dir() -> String {
    pins()["name"].as_str().unwrap().to_owned()
}

fn fixture() -> (Value, Value) {
    let list = json!({"terminals": [
        {"address": "t6", "state": "live", "cwd": "/home/ada/app", "labels": {"where": "app / lead"},
         "status": {"app": "claude-code", "state": "blocked", "msg": "Allow edit?"}, "title": "⠋ Lead", "name": null},
        {"address": "t26", "state": "live", "parent": "t6", "name": "patterns", "cwd": "/home/ada/app",
         "status": {"app": "Claude Code", "state": "done"}},
        {"address": "mac/t5", "state": "live", "cwd": "/Users/ada"},
        {"address": "t9", "state": "finished"}
    ]});
    let doc = json!({"version": 3, "value": {"spaces": [
        {"id": "spABC123", "name": "", "folder": "/home/ada/app", "tabs": [
            {"id": "tb1", "name": "lead", "root": {"type": "row", "children": [
                {"type": "block", "content": {"terminal": "t6"}, "size": {"weight": 0.25}},
                {"type": "column", "children": [
                    {"type": "block", "content": {"terminal": "t26"}},
                    {"type": "block", "content": {"terminal": "mac/t5"}}]}]}},
            {"id": "bad id", "name": "x", "root": {"type": "block", "content": {"terminal": "t6"}}}]},
        {"id": "sp2", "name": "Ops\u{7}", "folder": "relative", "tabs": []}]}});
    (list, doc)
}

#[test]
fn world_maps_spaces_tabs_layouts_and_live_terminals() {
    let (list, doc) = fixture();
    let w = world::build(&list, &doc, "0123abcd", "default");
    assert_eq!(w["spaces"][0]["id"], "spabc123");
    assert_eq!(w["spaces"][0]["tabs"].as_array().unwrap().len(), 1);
    let tab = &w["spaces"][0]["tabs"][0];
    assert_eq!(tab["layout"]["direction"], "right");
    assert_eq!(tab["layout"]["children"][0]["weight"], 0.25);
    assert_eq!(tab["layout"]["children"][1]["node"]["direction"], "down");
    assert_eq!(tab["terminals"], json!(["t6", "t26", "mac/t5"]));
    assert_eq!(w["spaces"][1]["name"], "Ops");
    assert_eq!(w["spaces"][1]["folder"], Value::Null);
    let terminals = w["terminals"].as_array().unwrap();
    assert_eq!(terminals.len(), 3);
    assert_eq!(terminals[0]["sessionId"], "ses_live-0123abcd-default-t6");
    assert_eq!(terminals[0]["agent"]["state"], "needs-you");
    assert_eq!(terminals[0]["where"], "app / lead");
    assert_eq!(terminals[1]["parent"], "t6");
    assert_eq!(terminals[1]["agent"]["harness"], "claude-code");
    assert_eq!(terminals[2]["sessionId"], Value::Null);
}

#[test]
fn live_ids_belong_to_one_computer_and_session() {
    let id = world::session_id("0123abcd", "default", "t1b");
    let live = Live::parse(&id, "0123abcd").unwrap();
    assert_eq!(
        (live.session.as_str(), live.address.as_str()),
        ("default", "t1b")
    );
    assert!(Live::parse(&id, "ffffffff").is_err());
    assert!(Live::parse("ses_live-0123abcd-other-t1", "0123abcd").is_err());
    assert!(Live::parse("ses_live-0123abcd-default-x1", "0123abcd").is_err());
    assert!(Live::parse("ses_0123abcd", "0123abcd").is_err());
    assert!(rpc::claims(&json!({"sessionId": id})));
    assert!(!rpc::claims(&json!({"sessionId": "ses_abc"})));
    assert_eq!(rpc::tag("cmp_0123abcdef"), "0123abcd");
}

#[test]
fn discovery_reads_the_socket_from_the_lock_and_ignores_impostors() {
    let dir = tempfile::tempdir().unwrap();
    let roots = Roots {
        state: dir.path().join(engine_dir()),
    };
    assert!(discover::sessions(&roots).unwrap().is_empty());
    let session = roots.state.join("default");
    std::fs::create_dir_all(&session).unwrap();
    let sock = dir.path().join("default.sock");
    std::fs::write(session.join("core.lock"), format!("{}\n", sock.display())).unwrap();
    assert_eq!(discover::socket(&roots, "default").unwrap(), None);
    let _listener = UnixListener::bind(&sock).unwrap();
    assert_eq!(discover::socket(&roots, "default").unwrap(), Some(sock));
    std::fs::create_dir_all(roots.state.join("Bad Name")).unwrap();
    assert_eq!(
        discover::sessions(&roots).unwrap(),
        vec![("default".to_owned(), true)]
    );
    assert!(discover::socket(&roots, "../x").is_err());
}

struct Lab {
    dir: tempfile::TempDir,
    engine: std::path::PathBuf,
}

impl Lab {
    fn session(&self) -> String {
        format!(
            "lab-{}",
            self.dir
                .path()
                .file_name()
                .unwrap()
                .to_string_lossy()
                .trim_start_matches(".tmp")
                .to_ascii_lowercase()
        )
    }

    fn command(&self, args: &[&str]) -> Value {
        let root = self.dir.path();
        let out = Command::new(&self.engine)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", root)
            .env("SHELL", "/bin/sh")
            .env("XDG_RUNTIME_DIR", root.join("run"))
            .env("XDG_STATE_HOME", root.join("state"))
            .env("XDG_CONFIG_HOME", root.join("config"))
            .env("HC_SESSION", self.session())
            .args(args)
            .output()
            .unwrap();
        assert!(out.status.success(), "{out:?}");
        serde_json::from_slice(&out.stdout).unwrap_or(Value::Null)
    }
}

impl Drop for Lab {
    fn drop(&mut self) {
        let status = self.command(&["server", "status"]);
        let pid = status["pid"].as_i64().unwrap();
        assert!(pid > 1);
        Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status()
            .unwrap();
    }
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[tokio::test]
async fn attaches_types_and_ends_a_terminal_in_a_running_session() {
    let pins = pins();
    let sha = pins["targets"]["linux-x64"]["binarySha256"]
        .as_str()
        .unwrap();
    let engine = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/engine")
        .join(sha);
    assert!(
        engine.exists(),
        "fetch the pinned engine into target/engine first"
    );
    let lab = Lab {
        dir: tempfile::tempdir_in("/tmp").unwrap(),
        engine,
    };
    std::fs::create_dir_all(lab.dir.path().join("run")).unwrap();
    lab.command(&["server", "start"]);
    let roots = Roots {
        state: lab.dir.path().join("state").join(engine_dir()),
    };
    let path = discover::socket(&roots, &lab.session()).unwrap().unwrap();
    let mut conn = Plain::open(&path).await.unwrap();
    let lead = conn
        .call("terminal.run", json!({"argv": ["/bin/cat"], "cwd": "/tmp"}))
        .await
        .unwrap();
    let addr = lead["address"].as_str().unwrap().to_owned();
    conn.call(
        "terminal.run",
        json!({"argv": ["/bin/sleep", "60"], "cwd": "/tmp", "parent": addr}),
    )
    .await
    .unwrap();
    let doc = json!({"spaces": [{"id": "sp1", "name": "lab", "folder": "/tmp", "tabs": [
        {"id": "tb1", "name": "", "root": {"type": "block", "content": {"terminal": addr}}}]}]});
    conn.call(
        "doc.set",
        json!({"name": LAYOUT_DOC, "value": doc, "version": 0}),
    )
    .await
    .unwrap();
    let w = snapshot(&path, "0123abcd").await.unwrap();
    assert!(w["machineId"].is_string());
    assert_eq!(w["spaces"][0]["tabs"][0]["terminals"], json!([addr]));
    assert_eq!(w["terminals"][1]["parent"], addr.as_str());

    super::edit::rename(&path, &addr, "Review".into())
        .await
        .unwrap();
    super::edit::run(
        &path,
        json!({"kind":"renameSpace","spaceId":"sp1","title":"Studio"}),
    )
    .await
    .unwrap();
    let new_tab = super::edit::run(&path, json!({"kind":"newTab","spaceId":"sp1"}))
        .await
        .unwrap();
    let second = new_tab["address"].as_str().unwrap();
    let updated = snapshot(&path, "0123abcd").await.unwrap();
    assert_eq!(updated["spaces"][0]["name"], "Studio");
    assert_eq!(updated["spaces"][0]["tabs"][0]["name"], "Review");
    assert_eq!(updated["terminals"][0]["where"], "Studio / Review");
    assert_eq!(updated["terminals"][1]["where"], "Studio / Review");
    assert_eq!(
        updated["spaces"][0]["tabs"][1]["terminals"],
        json!([second])
    );
    assert!(
        super::edit::run(&path, json!({"kind":"newTab","spaceId":"missing"}))
            .await
            .is_err()
    );
    assert!(super::edit::rename(&path, &addr, " ".into()).await.is_err());
    rpc::kill_at(&path, second).await.unwrap();
    let (mut client, mut theirs) = UnixStream::pair().unwrap();
    let mut stream = Stream::default();
    let attach = Attach::parse(json!({"sessionId": world::session_id("0123abcd", "default", &addr),
        "cols": 80, "rows": 24, "history": 0, "display": {"fg": "#ffffff", "bg": "#000000", "cursor": "#ffffff", "cell": [8, 16]}}))
    .unwrap();
    let opened = stream
        .open_at(&path, &mut client, &attach, &addr)
        .await
        .unwrap();
    let ch = u32::try_from(opened["channel"].as_u64().unwrap()).unwrap();
    assert_ne!(ch & LIVE_BIT, 0);
    stream.input(ch, 0, b"matrix-live\r").await.unwrap();
    let mut seen = Vec::new();
    let mut buf = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !String::from_utf8_lossy(&seen).contains("matrix-live") {
            tokio::select! {
                first = stream.first() => { stream.forward(first.unwrap(), &mut client).await.unwrap(); }
                frame = wire::read(&mut theirs, &mut buf) => {
                    let (got, kind) = frame.unwrap();
                    assert_eq!((got, kind), (ch, 0));
                    seen.extend_from_slice(&buf);
                    stream.input(ch, 1, &u32::try_from(buf.len()).unwrap().to_le_bytes()).await.unwrap();
                }
            }
        }
    })
    .await
    .unwrap();
    rpc::kill_at(&path, &addr).await.unwrap();
    assert!(rpc::kill_at(&path, &addr).await.is_err());
}

#[test]
fn live_names_order_hidden_and_peer_metadata() {
    let list = json!({"hidden_finished":4, "machines":[{"name":"studio","state":"connected","target":"private","id":"abc"}],
      "terminals":[
       {"state":"live","address":"t8","title":"~","turn":14,"labels":{"where":"Work / Release"},"foreground":{"name":"codex","cwd":"/repo"}},
       {"state":"live","address":"t2","parent":"t8","foreground":{"name":"node"}},
       {"state":"finished","address":"t1"}]});
    let doc = json!({"value":{"spaces":[{"id":"s1","name":"Space","tabs":[
        {"id":"a","root":{"type":"block","content":{"terminal":"t1"}}},
        {"id":"b","root":{"type":"block","content":{"terminal":"t8"}}}]}]}});
    let w = world::build(&list, &doc, "12345678", "default");
    assert_eq!(w["spaces"][0]["name"], "Work");
    assert_eq!(w["spaces"][0]["tabs"].as_array().unwrap().len(), 1);
    assert_eq!(w["spaces"][0]["tabs"][0]["name"], "Release");
    assert_eq!(w["terminals"][0]["title"], "Release");
    assert_eq!(w["terminals"][0]["agent"]["harness"], "codex");
    assert_eq!(w["terminals"][1]["title"], "node");
    assert_eq!(w["details"]["t8"]["turn"], 14);
    assert_eq!(w["details"]["t2"]["childKind"], "process");
    assert_eq!(w["hiddenFinished"], 4);
    assert_eq!(w["machines"][0]["name"], "studio");
    assert!(w["machines"][0].get("target").is_none());
}
