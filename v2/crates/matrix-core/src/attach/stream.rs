use super::{discover, rpc::Live};
use crate::{
    Error, Result,
    link::contracts::{self, Attach, Display, End, Reason},
    wire,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};
use tokio::{io::AsyncReadExt, net::UnixStream, time::timeout};

pub const LIVE_BIT: u32 = 1 << 30;
const WINDOW: u32 = 256 * 1024;
const DATA: u8 = 0;
const CREDIT: u8 = 1;
const CLOSE: u8 = 2;
const RESIZE: u8 = 3;
const FOCUS: u8 = 4;
const FACTS: u8 = 5;

pub fn owns(channel: u32) -> bool {
    channel & LIVE_BIT != 0
}

#[derive(Default)]
pub struct Stream {
    engine: Option<UnixStream>,
    outstanding: BTreeMap<u32, u32>,
    buf: Vec<u8>,
}

impl Stream {
    pub async fn first(&mut self) -> std::io::Result<u8> {
        match &mut self.engine {
            Some(s) => s.read_u8().await,
            None => std::future::pending().await,
        }
    }

    fn stream(&mut self) -> Result<&mut UnixStream> {
        self.engine
            .as_mut()
            .ok_or(Error::Invalid("live session disconnected"))
    }

    pub async fn open(
        &mut self,
        tag: &str,
        client: &mut UnixStream,
        params: Value,
    ) -> Result<Value> {
        let a = Attach::parse(params)?;
        let live = Live::parse(&a.session_id, tag)?;
        let roots = discover::Roots::from_env()?;
        let path = discover::socket(&roots, &live.session)?.ok_or(Error::Missing)?;
        self.open_at(&path, client, &a, &live.address).await
    }

    pub async fn open_at(
        &mut self,
        path: &Path,
        client: &mut UnixStream,
        a: &Attach,
        address: &str,
    ) -> Result<Value> {
        if self.outstanding.len() >= 32 {
            return Err(Error::Invalid("too many attachments"));
        }
        if self.engine.is_none() {
            let (stream, _) = wire::connect(path).await?;
            self.engine = Some(stream);
        }
        let req = wire::request(
            2,
            "terminal.attach",
            json!({
                "terminal": address, "cols": a.cols, "rows": a.rows,
                "history": a.history, "display": a.display
            }),
        );
        let response = timeout(wire::DEADLINE, async {
            wire::control(self.stream()?, req).await?;
            loop {
                let first = self.first().await?;
                if let Some(reply) = self.forward(first, client).await? {
                    return Ok::<_, Error>(reply);
                }
            }
        })
        .await;
        let reply = match response {
            Ok(Ok(reply)) => reply,
            _ => {
                timeout(wire::DEADLINE, self.disconnected(client)).await??;
                return Err(Error::Invalid("attach failed"));
            }
        };
        let ch = reply["result"]["channel"]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| *n != 0 && *n < LIVE_BIT)
            .ok_or(Error::Missing)?;
        if self.outstanding.contains_key(&ch) {
            return Err(Error::Invalid("duplicate channel"));
        }
        self.outstanding.insert(ch, 0);
        Ok(json!({"channel": ch | LIVE_BIT}))
    }

    pub async fn input(&mut self, link: u32, kind: u8, payload: &[u8]) -> Result<()> {
        let ch = link & !LIVE_BIT;
        let Some(pending) = self.outstanding.get_mut(&ch) else {
            return Ok(());
        };
        match (kind, payload) {
            (DATA, _) => (),
            (CREDIT, [a, b, c, d]) => {
                let amount = u32::from_le_bytes([*a, *b, *c, *d]);
                *pending = pending.checked_sub(amount).ok_or(Error::Params)?;
            }
            (CLOSE, []) => {
                self.outstanding.remove(&ch);
            }
            (RESIZE, [a, b, c, d])
                if contracts::size(u16::from_le_bytes([*a, *b]), u16::from_le_bytes([*c, *d])) => {}
            (FOCUS, [0 | 1]) => (),
            (FACTS, bytes)
                if bytes.len() <= 1024
                    && serde_json::from_slice::<Display>(bytes).is_ok_and(|d| d.valid()) => {}
            _ => return Err(Error::Params),
        }
        wire::send(self.stream()?, ch, kind, payload).await
    }

    pub async fn forward(&mut self, first: u8, client: &mut UnixStream) -> Result<Option<Value>> {
        let s = self.engine.as_mut().ok_or(Error::Invalid("no stream"))?;
        let (ch, kind) = wire::rest(s, first, &mut self.buf).await?;
        if ch == 0 {
            let reply: Value = serde_json::from_slice(&self.buf)?;
            return Ok((reply["id"] == 2).then_some(reply));
        }
        let Some(pending) = self.outstanding.get_mut(&ch) else {
            return Ok(None);
        };
        match kind {
            DATA => {
                *pending += u32::try_from(self.buf.len()).map_err(|_| Error::Params)?;
                if *pending > WINDOW {
                    return Err(Error::Invalid("credit exceeded"));
                }
                wire::send(client, ch | LIVE_BIT, kind, &self.buf).await?;
            }
            CLOSE => {
                self.outstanding.remove(&ch);
                let end = end(&self.buf);
                wire::send(client, ch | LIVE_BIT, CLOSE, &serde_json::to_vec(&end)?).await?;
            }
            RESIZE => wire::send(client, ch | LIVE_BIT, kind, &self.buf).await?,
            _ => return Err(Error::Invalid("unexpected frame")),
        }
        Ok(None)
    }

    pub async fn disconnected(&mut self, client: &mut UnixStream) -> Result<()> {
        self.engine = None;
        let end = serde_json::to_vec(&End {
            reason: Reason::EngineRestarted,
            exit_code: None,
        })?;
        for (ch, _) in std::mem::take(&mut self.outstanding) {
            wire::send(client, ch | LIVE_BIT, CLOSE, &end).await?;
        }
        Ok(())
    }
}

fn end(bytes: &[u8]) -> End {
    let info = serde_json::from_slice::<Value>(bytes).unwrap_or_default();
    let reason = match info["reason"].as_str() {
        Some("exited" | "signaled") => Reason::Exited,
        Some("killed") => Reason::Ended,
        Some("server_stop" | "stopped_by_restart") => Reason::EngineRestarted,
        _ => Reason::Lost,
    };
    let exit_code = info["exit_code"]
        .as_i64()
        .and_then(|n| i32::try_from(n).ok());
    End { reason, exit_code }
}
