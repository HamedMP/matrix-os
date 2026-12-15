mod lineage;
#[cfg(test)]
mod tests;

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
    let mut result = json!({
        "sessionId": session,
        "title": title(terminal["title"].as_str().unwrap_or_default()),
        "name": name,
        "process": process,
        "cwd": cwd(&foreground["cwd"]).or_else(|| cwd(&terminal["cwd"])),
        "agent": agent,
        "turn": terminal["turn"].as_u64().unwrap_or(0).min(1 << 53),
    });
    if let Some(created) = terminal["created_ms"]
        .as_u64()
        .filter(|ms| *ms <= 253402300799999)
    {
        result["startedAt"] = json!(created);
    }
    if let Some(parent) = terminal["parentId"].as_str() {
        result["parentId"] = json!(parent);
        result["childKind"] = json!(child_kind(terminal, &result["agent"]));
        if result["title"] == "" {
            result["title"] = json!(clip(
                terminal["name"]
                    .as_str()
                    .or_else(|| terminal["argv"][0]
                        .as_str()
                        .and_then(|s| s.rsplit('/').next()))
                    .unwrap_or_default(),
                120
            ));
        }
    }
    if let (Some(cols), Some(rows)) = (terminal["cols"].as_u64(), terminal["rows"].as_u64())
        && (1..=1000).contains(&cols)
        && (1..=500).contains(&rows)
    {
        result["size"] = json!({"cols":cols,"rows":rows});
    }
    Some(result)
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

pub fn child_address<'a>(list: &'a Value, session: &str) -> Option<&'a str> {
    lineage::routes(list)
        .into_iter()
        .find(|r| r.session == session)
        .map(|r| r.address)
}

fn child_kind(t: &Value, agent: &Value) -> &'static str {
    if !agent.is_null() {
        return "agent";
    }
    let command = t["foreground"]["name"]
        .as_str()
        .or_else(|| t["argv"][0].as_str());
    match command
        .and_then(|s| s.rsplit('/').next())
        .map(|s| s.trim_start_matches('-'))
    {
        None
        | Some(
            "sh" | "bash" | "fish" | "zsh" | "dash" | "ksh" | "tcsh" | "csh" | "nu" | "login"
            | "xonsh" | "elvish",
        ) => "shell",
        _ => "process",
    }
}

async fn publish(
    discovery: &mut crate::link::discovery::Discovery,
    engine: &mut UnixStream,
    facts: &watch::Sender<Value>,
) -> Result<bool> {
    let listed = wire::call(engine, "terminal.list", json!({})).await?;
    let mut detailed = Vec::new();
    for route in lineage::routes(&listed).into_iter().take(MAX_TERMINALS) {
        let address = route.address;
        match wire::call(engine, "terminal.get", json!({"terminal": address})).await {
            Ok(mut full) => {
                if full["address"] != address || full["created_ms"] != *route.created {
                    continue;
                }
                full["labels"]["matrix.session"] = json!(route.session);
                full["parentId"] = json!(route.parent);
                detailed.push(full);
            }
            Err(Error::Invalid("request rejected")) => continue,
            Err(e) => return Err(e),
        }
    }
    let listed = json!({ "terminals": detailed });
    let saved = std::mem::take(discovery);
    let (state, next) = tokio::task::spawn_blocking(move || {
        let mut state = saved;
        let mut next = list(&listed);
        state.enrich(&listed, &mut next);
        (state, next)
    })
    .await?;
    *discovery = state;
    let live = next["terminals"]
        .as_array()
        .is_some_and(|items| !items.is_empty());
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
    let mut discovery = crate::link::discovery::Discovery::default();
    let mut due = poll(publish(&mut discovery, &mut lister, facts).await?);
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
                due = poll(publish(&mut discovery,&mut lister, facts).await?);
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
