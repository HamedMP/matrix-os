use crate::{Error, Paths, Result, engine, link::contracts, log, wire};
use serde_json::{Value, json};
use std::{future::pending, time::Duration};
use tokio::{
    io::AsyncReadExt,
    net::UnixStream,
    sync::watch,
    time::{Instant, sleep, sleep_until, timeout},
};

const THROTTLE: Duration = Duration::from_millis(200);
const RETRY: Duration = Duration::from_secs(1);
const POLL: Duration = Duration::from_secs(2);
const MAX_TERMINALS: usize = 256;
const CREDIT: u8 = 1;
const CLOSE: u8 = 2;

fn clip(value: &str, limit: usize) -> String {
    let mut used = 0;
    value
        .chars()
        .filter(|c| !c.is_control())
        .take_while(|c| {
            used += c.len_utf16();
            used <= limit
        })
        .collect()
}

fn spinner(c: char) -> bool {
    matches!(c as u32, 0x2500..=0x27BF | 0x2800..=0x28FF) || "·*•◦∙ \t".contains(c)
}

pub fn title(raw: &str) -> String {
    clip(raw.trim_start_matches(spinner).trim_end(), 240)
}

fn state(word: &str) -> &'static str {
    match word {
        "working" => "working",
        "blocked" => "needs-you",
        "done" => "done",
        "error" => "failed",
        _ => "idle",
    }
}

fn harness(app: &str) -> Option<String> {
    let app = app.to_ascii_lowercase();
    let mut bytes = app.bytes();
    let valid = app.len() <= 40
        && bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    valid.then_some(app)
}

fn cwd(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|v| v.starts_with('/') && v.encode_utf16().count() <= 4096 && !v.contains('\0'))
        .map(str::to_owned)
}

pub fn fact(terminal: &Value) -> Option<Value> {
    let session = terminal["labels"]["matrix.session"].as_str()?;
    if !contracts::id(session, "ses_") || terminal["state"] != "live" {
        return None;
    }
    let foreground = &terminal["foreground"];
    let process = foreground["name"].as_str().map(|name| {
        let argv: Vec<String> = foreground["argv"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .take(8)
            .map(|arg| clip(arg, 256))
            .collect();
        json!({"name": clip(name, 64), "argv": argv})
    });
    let status = &terminal["status"];
    let app = status["app"]
        .as_str()
        .and_then(harness)
        .or_else(|| crate::link::agents::detect(foreground));
    let agent = app.map(|harness| {
        let detail = status["msg"].as_str().map(|m| clip(m, 200)).filter(|m| !m.is_empty());
        json!({"harness": harness, "state": state(status["state"].as_str().unwrap_or("idle")), "detail": detail})
    });
    let name = terminal["labels"]["matrix.title"]
        .as_str()
        .map(|n| clip(n, 120))
        .filter(|n| !n.trim().is_empty());
    Some(json!({
        "sessionId": session,
        "title": title(terminal["title"].as_str().unwrap_or_default()),
        "name": name,
        "process": process,
        "cwd": cwd(&foreground["cwd"]).or_else(|| cwd(&terminal["cwd"])),
        "agent": agent,
        "turn": terminal["turn"].as_u64().unwrap_or(0).min(1 << 53),
    }))
}

pub fn list(reply: &Value) -> Value {
    let terminals: Vec<Value> = reply["terminals"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(fact)
        .take(MAX_TERMINALS)
        .collect();
    json!({ "terminals": terminals })
}

fn ours(terminal: &Value) -> Option<&str> {
    let session = terminal["labels"]["matrix.session"].as_str()?;
    let address = terminal["address"].as_str()?;
    let valid = contracts::id(session, "ses_")
        && terminal["state"] == "live"
        && address.len() <= 64
        && address.starts_with('t')
        && address.bytes().all(|b| b.is_ascii_alphanumeric());
    valid.then_some(address)
}

async fn publish(engine: &mut UnixStream, facts: &watch::Sender<Value>) -> Result<bool> {
    let listed = wire::call(engine, "terminal.list", json!({})).await?;
    let mut detailed = Vec::new();
    for terminal in listed["terminals"].as_array().into_iter().flatten() {
        let Some(address) = ours(terminal) else {
            continue;
        };
        if detailed.len() == MAX_TERMINALS {
            break;
        }
        match wire::call(engine, "terminal.get", json!({"terminal": address})).await {
            Ok(full) => detailed.push(full),
            Err(Error::Invalid("request rejected")) => continue,
            Err(e) => return Err(e),
        }
    }
    let next = list(&json!({ "terminals": detailed }));
    let live = !detailed.is_empty();
    facts.send_if_modified(|current| {
        let changed = *current != next;
        if changed {
            *current = next;
        }
        changed
    });
    Ok(live)
}

fn ready(status: &watch::Receiver<engine::Status>) -> bool {
    status.borrow().state == engine::State::Ready
}

async fn follow(
    paths: &Paths,
    facts: &watch::Sender<Value>,
    status: &mut watch::Receiver<engine::Status>,
    stop: &mut watch::Receiver<bool>,
) -> Result<()> {
    let mut lister = engine::dial(paths).await?;
    let mut events = engine::dial(paths).await?;
    let subscribed = wire::call(&mut events, "events.subscribe", json!({})).await?;
    let channel = subscribed["channel"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|n| *n != 0)
        .ok_or(Error::Invalid("events without a channel"))?;
    let poll = |live: bool| live.then(|| Instant::now() + POLL);
    let mut due = poll(publish(&mut lister, facts).await?);
    let mut buf = Vec::new();
    loop {
        let wait = async {
            match due {
                Some(at) => sleep_until(at).await,
                None => pending().await,
            }
        };
        tokio::select! {
            _ = stop.changed() => return Ok(()),
            changed = status.changed() => {
                if changed.is_err() || !ready(status) {
                    return Err(Error::Invalid("engine not ready"));
                }
            }
            () = wait => {
                due = poll(publish(&mut lister, facts).await?);
            }
            first = events.read_u8() => {
                let (ch, kind) = timeout(wire::DEADLINE, wire::rest(&mut events, first?, &mut buf)).await??;
                if ch != channel {
                    continue;
                }
                if kind == CLOSE {
                    return Err(Error::Invalid("events closed"));
                }
                let credit = u32::try_from(buf.len()).map_err(|_| Error::Params)?;
                timeout(wire::DEADLINE, wire::send(&mut events, ch, CREDIT, &credit.to_le_bytes())).await??;
                let soon = Instant::now() + THROTTLE;
                due = Some(due.map_or(soon, |at| at.min(soon)));
            }
        }
    }
}

pub async fn watch(
    paths: Paths,
    mut status: watch::Receiver<engine::Status>,
    facts: watch::Sender<Value>,
    mut stop: watch::Receiver<bool>,
) {
    loop {
        while !ready(&status) {
            tokio::select! {
                _ = stop.changed() => return,
                changed = status.changed() => if changed.is_err() { return },
            }
        }
        match follow(&paths, &facts, &mut status, &mut stop).await {
            Ok(()) => return,
            Err(e) => log("facts_error", e),
        }
        tokio::select! {
            _ = stop.changed() => return,
            () = sleep(RETRY) => (),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn facts_follow_the_contract_and_skip_foreign_terminals() {
        let reply = json!({"terminals": [
            {"labels": {"matrix.session": "ses_0f3a9c2e7b1d4e8a"}, "state": "live", "title": "✳ Fix the flaky test",
             "foreground": {"name": "claude", "argv": ["claude", "--model", "haiku"], "cwd": "/home/ada/projects/matrix", "pid": 4},
             "cwd": "/home/ada", "status": {"app": "claude-code", "state": "working"}, "turn": 3},
            {"labels": {"matrix.session": "ses_77aa01b2c3d4e5f6", "matrix.title": "dev server"}, "state": "live",
             "title": "", "foreground": null, "cwd": "relative", "status": null, "turn": 0},
            {"labels": {}, "state": "live", "title": "someone else's"},
            {"labels": {"matrix.session": "ses_done"}, "state": "finished"},
            {"labels": {"matrix.session": "t7"}, "state": "live"}
        ]});
        let fixture: Value =
            serde_json::from_str(include_str!("../fixtures/TerminalFactsList.json")).unwrap();
        assert_eq!(list(&reply), fixture);
    }

    #[test]
    fn agent_words_map_to_states_and_bad_harnesses_are_dropped() {
        let base = json!({"labels": {"matrix.session": "ses_a"}, "state": "live", "turn": 1});
        let with = |status: Value| {
            let mut t = base.clone();
            t["status"] = status;
            fact(&t).unwrap()["agent"].clone()
        };
        assert_eq!(
            with(json!({"app": "codex", "state": "blocked", "msg": "run tests?"}))["state"],
            "needs-you"
        );
        assert_eq!(
            with(json!({"app": "codex", "state": "blocked", "msg": "run tests?"}))["detail"],
            "run tests?"
        );
        assert_eq!(
            with(json!({"app": "pi", "state": "error"}))["state"],
            "failed"
        );
        assert_eq!(
            with(json!({"app": "pi", "state": "mystery"}))["state"],
            "idle"
        );
        assert_eq!(
            with(json!({"app": "Claude Code", "state": "done"})),
            Value::Null
        );
        assert_eq!(
            with(json!({"app": "OpenCode", "state": "done"}))["harness"],
            "opencode"
        );
    }

    #[test]
    fn titles_drop_spinners_and_stay_within_limits() {
        assert_eq!(title("⠋ building"), "building");
        assert_eq!(title("✻ Task"), "Task");
        assert_eq!(title("vim\u{7}x"), "vimx");
        assert_eq!(title(&"😀".repeat(200)).encode_utf16().count(), 240);
    }
}
