use super::{
    discover::{self, Roots, SESSION},
    plain::Plain,
    world,
};
use crate::{Result, log};
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    sync::watch,
    time::{Instant, sleep, sleep_until, timeout},
};

pub const LAYOUT_DOC: &str = "herdr-app";
const SETTLE: Duration = Duration::from_millis(150);
const RETRY: Duration = Duration::from_secs(2);
const REFRESH: Duration = Duration::from_secs(3);

static WORLD: OnceLock<watch::Receiver<Value>> = OnceLock::new();

struct Publisher {
    tx: watch::Sender<Value>,
    revision: u64,
    last: Value,
}

impl Publisher {
    fn publish(&mut self, state: &str, body: Value) {
        let next = json!({"state": state, "body": body});
        if next == self.last {
            return;
        }
        self.last = next;
        self.revision += 1;
        let mut world = self.last["body"].clone();
        if !world.is_object() {
            world = json!({"session": SESSION, "spaces": [], "terminals": []});
        }
        world["state"] = json!(state);
        world["revision"] = json!(self.revision);
        self.tx.send_replace(world);
    }
}

pub async fn snapshot(path: &Path, tag: &str) -> Result<Value> {
    let mut conn = Plain::open(path).await?;
    let list = conn.call("terminal.list", json!({})).await?;
    let doc = conn.call("doc.get", json!({"name": LAYOUT_DOC})).await?;
    let status = conn.call("server.status", json!({})).await?;
    let mut snapshot = world::build(&list, &doc, tag, SESSION);
    if let Some(id) = status["core"]["id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))
    {
        snapshot["machineId"] = json!(id);
    }
    Ok(snapshot)
}

async fn follow(path: &Path, tag: &str, out: &mut Publisher) -> Result<()> {
    let mut events = Plain::open(path).await?;
    let id = events.send("events.subscribe", json!({})).await?;
    timeout(crate::wire::DEADLINE, async {
        while events.next().await?["id"] != id {}
        Ok::<_, crate::Error>(())
    })
    .await??;
    out.publish("ready", snapshot(path, tag).await?);
    let mut due = Instant::now() + REFRESH;
    loop {
        let next = events.next();
        tokio::pin!(next);
        loop {
            tokio::select! {
                biased;
                () = sleep_until(due) => {
                    out.publish("ready", snapshot(path, tag).await?);
                    due=Instant::now()+REFRESH;
                }
                line = &mut next => {
                    if line?["method"] == "event" {
                        due=due.min(Instant::now()+SETTLE);
                    }
                    break;
                }
            }
        }
    }
}

async fn run(roots: Roots, tag: String, tx: watch::Sender<Value>) {
    let start = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut out = Publisher {
        tx,
        revision: u64::try_from(start).unwrap_or_default() % (1 << 40),
        last: Value::Null,
    };
    loop {
        match discover::socket(&roots, SESSION) {
            Ok(Some(path)) => {
                if let Err(e) = follow(&path, &tag, &mut out).await {
                    log("live_lost", e);
                    out.publish("unavailable", Value::Null);
                }
            }
            Ok(None) => out.publish("missing", Value::Null),
            Err(e) => {
                log("live_discover", e);
                out.publish("unavailable", Value::Null);
            }
        }
        sleep(RETRY).await;
    }
}

pub fn world(tag: &str) -> Result<watch::Receiver<Value>> {
    if let Some(rx) = WORLD.get() {
        return Ok(rx.clone());
    }
    let roots = Roots::from_env()?;
    let (tx, rx) = watch::channel(json!({"state": "starting", "revision": 0}));
    if WORLD.set(rx.clone()).is_ok() {
        tokio::spawn(run(roots, tag.to_owned(), tx));
    }
    Ok(WORLD.get().cloned().unwrap_or(rx))
}
