mod common;
use common::Profile;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[test]
fn login_shell_echo_resize_detach_restart_and_exit() {
    let t = Instant::now();
    let profile = Profile::new();
    let mut link = profile.connect();
    let session = link.start();
    link.call(
        "terminals.rename",
        json!({"sessionId":session,"title":"demo"}),
    );
    let ch = link.attach(&session);
    link.send(ch, 3, &[91, 0, 31, 0]);
    link.send(ch, 4, &[1]);
    link.send(ch, 5, include_bytes!("../fixtures/DisplayFacts.json"));
    link.send(
        ch,
        0,
        b"echo ready-$$; stty size; export M2_CHECK=works; echo mark-$(echo 123)\n",
    );
    link.until(ch, b"mark-123");
    eprintln!("cold shell + echo {:?}", t.elapsed());
    link.send(ch, 2, &[]);
    drop(link);
    profile.command("stop");
    profile.command("start");
    let mut link = profile.connect();
    let t = Instant::now();
    let ch = link.attach(&session);
    link.until(ch, b"31 91");
    eprintln!("reattach + history {:?}", t.elapsed());
    link.send(ch, 0, b"echo resume-$M2_CHECK; exit 7\n");
    link.until(ch, b"resume-works");
    loop {
        let (c, k, p) = link.frame();
        assert_eq!(c, ch);
        if k == 2 {
            assert_eq!(
                serde_json::from_slice::<Value>(&p).unwrap(),
                json!({"reason":"exited","exitCode":7})
            );
            break;
        }
    }
}

#[test]
fn stalled_consumer_is_bounded_and_another_link_can_end_the_shell() {
    let profile = Profile::new();
    let mut link = profile.connect();
    let session = link.start();
    let ch = link.attach(&session);
    link.send(ch, 0, b"head -c 4194304 /dev/zero; sleep 10\n");
    let mut bytes = 0;
    while bytes < 262144 {
        let (c, k, p) = link.frame();
        assert_eq!((c, k), (ch, 0));
        bytes += p.len();
    }
    assert_eq!(bytes, 262144);
    link.s
        .set_read_timeout(Some(Duration::from_millis(150)))
        .unwrap();
    let err = std::io::Read::read(&mut link.s, &mut [0]).unwrap_err();
    assert!(matches!(
        err.kind(),
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
    ));
    link.s
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    profile
        .connect()
        .call("terminals.end", json!({"sessionId":session}));
    link.send(ch, 1, &262144u32.to_le_bytes());
    loop {
        let (_, k, p) = link.frame();
        if k == 2 {
            assert_eq!(
                serde_json::from_slice::<Value>(&p).unwrap()["reason"],
                "ended"
            );
            break;
        }
        link.send(ch, 1, &(p.len() as u32).to_le_bytes());
    }
}

#[cfg(target_os = "linux")]
#[test]
fn gibibyte_stream_keeps_memory_flat() {
    let profile = Profile::new();
    let mut link = profile.connect();
    let pid = link.call("core.info", json!({}))["pid"].as_u64().unwrap();
    let memory = || {
        let rollup = std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).unwrap();
        let kib = |field: &str| {
            rollup
                .lines()
                .find_map(|line| line.strip_prefix(field))
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap()
                .parse::<usize>()
                .unwrap()
        };
        (kib("Pss:"), kib("Anonymous:"))
    };
    let session = link.start();
    let ch = link.attach(&session);
    link.send(
        ch,
        0,
        b"stty raw -echo; exec head -c 1073741824 /dev/zero\n",
    );
    let mut bytes = 0;
    let mut next = 16 * 1024 * 1024;
    let mut pss = Vec::new();
    let mut anonymous = Vec::new();
    let began = Instant::now();
    loop {
        let (c, k, p) = link.frame();
        assert_eq!(c, ch);
        if k == 2 {
            break;
        }
        assert_eq!(k, 0);
        link.send(ch, 1, &(p.len() as u32).to_le_bytes());
        bytes += p.len();
        if bytes >= next {
            let (total, anon) = memory();
            pss.push(total);
            anonymous.push(anon);
            next += 64 * 1024 * 1024;
        }
    }
    eprintln!(
        "{bytes} bytes in {:?}, core PSS KiB {pss:?}, anonymous KiB {anonymous:?}",
        began.elapsed()
    );
    assert!((1 << 30..(1 << 30) + 65536).contains(&bytes));
    assert!(anonymous.iter().max().unwrap() - anonymous.iter().min().unwrap() < 1024);
    assert!(pss.iter().max().unwrap() < &15000);
}

#[test]
fn layout_conflict_does_not_replace_the_winner() {
    let profile = Profile::new();
    let mut link = profile.connect();
    assert_eq!(
        link.call("layout.read", json!({})),
        json!({"version":1,"revision":0,"places":[]})
    );
    let layout: Value = serde_json::from_str(include_str!("../fixtures/LayoutV1.json")).unwrap();
    let params = json!({"layout":layout,"baseRevision":0});
    let written = link.call("layout.write", params.clone());
    assert_eq!(written["revision"], 1);
    link.request("layout.write", params);
    let (_, _, p) = link.frame();
    assert_eq!(
        serde_json::from_slice::<Value>(&p).unwrap()["error"]["code"],
        -32009
    );
    assert_eq!(profile.connect().call("layout.read", json!({})), written);
}

#[test]
fn engine_disconnect_ends_attachment_then_restores_the_session_and_limits_restarts() {
    let profile = Profile::new();
    let mut link = profile.connect();
    let session = link.start();
    let ch = link.attach(&session);
    link.send(ch, 0, b"export TEST_M2=alive; echo check-$TEST_M2\n");
    link.until(ch, b"check-alive");
    let mut events = profile.link(true);
    assert_eq!(events.status_event(), "ready");
    profile.restart_engine();
    assert_eq!(events.status_event(), "unavailable");
    while events.status_event() != "ready" {}
    loop {
        let (c, k, p) = link.frame();
        assert_eq!(c, ch);
        if k == 2 {
            assert_eq!(
                serde_json::from_slice::<Value>(&p).unwrap()["reason"],
                "engine-restarted"
            );
            break;
        }
    }
    let mut link = profile.connect();
    let ch = link.attach(&session);
    link.send(ch, 0, b"echo restored-$TEST_M2; exit\n");
    link.until(ch, b"restored-alive");
    while link.frame().1 != 2 {}
    profile.restart_engine();
    assert_eq!(events.status_event(), "unavailable");
    while events.status_event() != "ready" {}
    let mut client = profile.connect();
    profile.restart_engine();
    assert_eq!(events.status_event(), "unavailable");
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(
        client.call("core.status", json!({}))["state"],
        "unavailable"
    );
}

fn facts_link(profile: &Profile) -> std::os::unix::net::UnixStream {
    use std::io::{Read, Write};
    let path = profile.0.path().join(".core/run/core.sock");
    let mut s = std::os::unix::net::UnixStream::connect(path).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
    writeln!(
        s,
        "{}",
        json!({"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1,"framed":true,"features":["terminals.facts"]}})
    )
    .unwrap();
    let mut b = [0];
    while b != [10] {
        s.read_exact(&mut b).unwrap();
    }
    s
}

#[test]
fn facts_name_the_foreground_program_and_the_rename() {
    use std::io::Read;
    let profile = Profile::new();
    let mut link = profile.connect();
    let session = link.start();
    link.call(
        "terminals.rename",
        json!({"sessionId":session,"title":"demo"}),
    );
    let ch = link.attach(&session);
    link.send(ch, 0, b"sleep 30\n");
    let mut facts = facts_link(&profile);
    let began = Instant::now();
    loop {
        assert!(
            began.elapsed() < Duration::from_secs(20),
            "no facts for {session}"
        );
        let mut h = [0; 9];
        facts.read_exact(&mut h).unwrap();
        let mut p = vec![0; u32::from_le_bytes(h[5..].try_into().unwrap()) as usize];
        facts.read_exact(&mut p).unwrap();
        let message: Value = serde_json::from_slice(&p).unwrap();
        if message["method"] != "terminals.facts" {
            continue;
        }
        let ours = message["params"]["terminals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["sessionId"] == session)
            .cloned();
        if let Some(t) = ours.filter(|t| t["process"]["name"] == "sleep") {
            assert_eq!(t["name"], "demo");
            assert!(t["cwd"].as_str().unwrap().starts_with('/'));
            break;
        }
    }
    profile
        .connect()
        .call("terminals.end", json!({"sessionId":session}));
}
