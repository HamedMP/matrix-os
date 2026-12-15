pub(crate) mod agents;
mod attach;
pub mod contracts;
pub(crate) mod discovery;
mod editor;
mod images;
mod inventory;
mod shell;
mod terminal;

use crate::{Core, Error, Result, wire};
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::{io::AsyncReadExt, net::UnixStream, time::timeout};

const METHODS: &[&str] = &[
    "files.list",
    "files.stat",
    "files.create",
    "files.read",
    "files.write",
    "files.download",
    "files.upload",
    "files.rename",
    "files.transfer",
    "files.duplicate",
    "files.trash",
    "layout.read",
    "layout.write",
    "core.status",
    "core.info",
    "core.stop",
    "terminals.attach",
    "terminals.start",
    "terminals.image",
    "terminals.history",
    "terminals.rename",
    "terminals.end",
    "agents.list",
    "live.edit",
    "live.world",
    "live.sessions",
];

fn failure(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

fn valid(req: &Value) -> bool {
    req["jsonrpc"] == "2.0"
        && req["method"].is_string()
        && (req["id"].is_i64() || req["id"].as_str().is_some_and(|s| s.len() <= 128))
        && req.get("params").is_none_or(Value::is_object)
}

async fn hello(s: &mut UnixStream, computer: &str) -> Result<Wants> {
    let hello = wire::read_line(s).await?;
    let id = &hello["id"];
    if !valid(&hello)
        || hello["method"] != "hello"
        || hello["params"]["framed"] != true
        || hello["params"]["generation"] != wire::GENERATION
    {
        wire::line(s, failure(id, -32602, "expected framed generation 1")).await?;
        return Err(Error::Params);
    }
    wire::line(
        s,
        json!({"jsonrpc":"2.0","id":id,"result":{
            "generation":wire::GENERATION,"computerId":computer,"framed":true,
            "methods":METHODS,"features":["core.status","terminals.facts","terminals.full-history"],"version":env!("CARGO_PKG_VERSION")
        }}),
    )
    .await?;
    let wants = |feature: &str| {
        hello["params"]["features"]
            .as_array()
            .is_some_and(|a| a.iter().any(|v| v == feature))
    };
    Ok(Wants {
        status: wants("core.status"),
        facts: wants("terminals.facts"),
    })
}

struct Wants {
    status: bool,
    facts: bool,
}

pub async fn serve(mut stream: UnixStream, core: Arc<Core>) -> Result<()> {
    wire::check_peer(&stream, wire::uid())?;
    let mut stopping = core.stop.subscribe();
    if *stopping.borrow() {
        return Ok(());
    }
    let wants = timeout(wire::DEADLINE, hello(&mut stream, &core.computer)).await??;
    let mut events = wants.status;
    let mut follow_facts = wants.facts;
    let mut status = core.status.clone();
    status.mark_changed();
    let mut facts = core.facts.clone();
    facts.mark_changed();
    let mut buf = Vec::new();
    let mut upload = images::Upload::default();
    let mut channels = attach::Channels::default();
    let mut live = crate::attach::Stream::default();
    let tag = crate::attach::tag(&core.computer);
    loop {
        tokio::select! {
            _ = stopping.changed() => {
                timeout(wire::DEADLINE, live.disconnected(&mut stream)).await??;
                return timeout(wire::DEADLINE, channels.disconnected(&mut stream)).await?;
            }
            changed = status.changed(), if events => {
                if changed.is_err() {
                    events = false;
                    continue;
                }
                let message = json!({
                    "jsonrpc": "2.0", "method": "core.status", "params": *status.borrow_and_update()
                });
                timeout(wire::DEADLINE, wire::control(&mut stream, message)).await??;
            }
            changed = facts.changed(), if follow_facts => {
                if changed.is_err() {
                    follow_facts = false;
                    continue;
                }
                let params = facts.borrow_and_update().clone();
                if params.is_null() {
                    continue;
                }
                let message = json!({"jsonrpc": "2.0", "method": "terminals.facts", "params": params});
                timeout(wire::DEADLINE, wire::control(&mut stream, message)).await??;
            }
            next = channels.first() => {
                if let Ok(first) = next {
                    timeout(wire::DEADLINE, channels.forward(first, &mut stream)).await??;
                } else {
                    timeout(wire::DEADLINE, channels.disconnected(&mut stream)).await??;
                }
            }
            next = live.first() => {
                if let Ok(first) = next {
                    timeout(wire::DEADLINE, live.forward(first, &mut stream)).await??;
                } else {
                    timeout(wire::DEADLINE, live.disconnected(&mut stream)).await??;
                }
            }
            first = stream.read_u8() => {
                let (channel, kind) = timeout(wire::DEADLINE, wire::rest(&mut stream, first?, &mut buf)).await??;
                if crate::attach::owns(channel) {
                    timeout(wire::DEADLINE, live.input(channel, kind, &buf)).await??;
                    continue;
                }
                if channel != 0 {
                    timeout(wire::DEADLINE, channels.input(channel, kind, &buf)).await??;
                    continue;
                }
                if kind != 0 {
                    return Err(Error::Params);
                }
                let mut planes = Planes { upload: &mut upload, channels: &mut channels, live: &mut live, tag: &tag };
                let (reply, stop) = dispatch(&core, &mut planes, &mut stream, &buf).await;
                timeout(wire::DEADLINE, wire::control(&mut stream, reply)).await??;
                if stop {
                    core.stop.send_replace(true);
                    timeout(wire::DEADLINE, live.disconnected(&mut stream)).await??;
                    return timeout(wire::DEADLINE, channels.disconnected(&mut stream)).await?;
                }
            }
        }
    }
}

struct Planes<'a> {
    upload: &'a mut images::Upload,
    channels: &'a mut attach::Channels,
    live: &'a mut crate::attach::Stream,
    tag: &'a str,
}

async fn dispatch(
    core: &Core,
    planes: &mut Planes<'_>,
    stream: &mut UnixStream,
    buf: &[u8],
) -> (Value, bool) {
    let mut req: Value = match serde_json::from_slice(buf) {
        Ok(req) if valid(&req) => req,
        Err(_) => return (failure(&Value::Null, -32700, "parse error"), false),
        Ok(_) => return (failure(&Value::Null, -32600, "invalid request"), false),
    };
    let params = req["params"].take();
    let method = req["method"].as_str().unwrap_or_default();
    let id = &req["id"];
    let result = match method {
        "core.info" => Ok(json!({
            "engine": *core.status.borrow(), "running": true, "pid": std::process::id(),
            "computerId": core.computer, "socket": core.paths.socket
        })),
        m if m.starts_with("files.") && METHODS.contains(&m) => crate::files::rpc(m, params).await,
        "layout.read" | "layout.write" => {
            crate::layout::rpc(core.paths.clone(), method, params).await
        }
        "agents.list" if params["computerId"] == core.computer => inventory::list()
            .await
            .map(|items| json!(items))
            .map_err(|_| Error::Invalid("agent inventory unavailable")),
        "agents.list" => Err(Error::Params),
        "terminals.image" | "terminals.history" => {
            planes
                .upload
                .receive(&core.paths, params, method == "terminals.history")
                .await
        }
        "core.status" => Ok(json!(*core.status.borrow())),
        "core.stop" => Ok(json!({})),
        "terminals.attach" if crate::attach::claims(&params) => {
            planes.live.open(planes.tag, stream, params).await
        }
        "terminals.end" | "terminals.rename" if crate::attach::claims(&params) => {
            crate::attach::run(&core.computer, method, params).await
        }
        "live.world" | "live.sessions" | "live.edit" => {
            crate::attach::run(&core.computer, method, params).await
        }
        "terminals.attach" => planes.channels.open(&core.paths, stream, params).await,
        "terminals.start" | "terminals.rename" | "terminals.end" => {
            terminal::run(core, method, params).await
        }
        _ => Err(Error::Method),
    };
    let reply = match result {
        Ok(value) => json!({"jsonrpc":"2.0","id":id,"result":value}),
        Err(Error::Params) => failure(id, -32602, "invalid params"),
        Err(Error::Method) => failure(id, -32601, "method not found"),
        Err(Error::Missing) => failure(id, -32004, "session not found"),
        Err(Error::Conflict) => failure(id, -32009, "conflict"),
        Err(_) => failure(id, -32000, "unavailable"),
    };
    (reply, method == "core.stop")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_other_uid_and_wrong_generation_before_dispatch() {
        let (mut client, mut server) = UnixStream::pair().unwrap();
        assert!(wire::check_peer(&server, wire::uid() + 1).is_err());
        wire::line(
            &mut client,
            wire::request(7, "hello", json!({"generation":2,"framed":true})),
        )
        .await
        .unwrap();
        assert!(hello(&mut server, "cmp_demo").await.is_err());
        let reply = wire::read_line(&mut client).await.unwrap();
        assert_eq!(reply["error"]["code"], -32602);
        assert!(reply.get("result").is_none());
    }
    #[tokio::test]
    async fn rejects_oversized_header_before_allocation() {
        let mut buf = vec![];
        assert!(
            wire::read(&mut &[0, 0, 0, 0, 0, 255, 255, 255, 255][..], &mut buf)
                .await
                .is_err()
        );
        assert_eq!(buf.capacity(), 0);
    }
}
