use super::{
    discover::{self, Roots, SESSION},
    plain::Plain,
    watch, world,
};
use crate::{Error, Result, link::contracts};
use serde_json::{Value, json};
use std::path::Path;

pub const PREFIX: &str = "ses_live-";

pub struct Live {
    pub session: String,
    pub address: String,
}

impl Live {
    pub fn parse(id: &str, tag: &str) -> Result<Self> {
        let rest = id
            .strip_prefix(PREFIX)
            .filter(|_| contracts::id(id, "ses_"))
            .ok_or(Error::Params)?;
        let (owner, rest) = rest.split_once('-').ok_or(Error::Params)?;
        let (session, address) = rest.rsplit_once('-').ok_or(Error::Params)?;
        if owner != tag || session != SESSION || !world::address(address) {
            return Err(Error::Missing);
        }
        Ok(Self {
            session: session.to_owned(),
            address: address.to_owned(),
        })
    }
}

pub fn tag(computer: &str) -> String {
    computer
        .strip_prefix("cmp_")
        .unwrap_or(computer)
        .chars()
        .take(8)
        .collect()
}

pub fn claims(params: &Value) -> bool {
    params["sessionId"]
        .as_str()
        .is_some_and(|id| id.starts_with(PREFIX))
}

async fn kill(live: &Live) -> Result<Value> {
    let roots = Roots::from_env()?;
    let path = discover::socket(&roots, &live.session)?.ok_or(Error::Missing)?;
    kill_at(&path, &live.address).await
}

pub async fn kill_at(path: &Path, address: &str) -> Result<Value> {
    let mut conn = Plain::open(path).await?;
    let found = conn
        .call("terminal.get", json!({"terminal": address}))
        .await?;
    if found["address"] != address || found["state"] != "live" {
        return Err(Error::Missing);
    }
    conn.call("terminal.kill", json!({"terminal": address}))
        .await?;
    Ok(json!({}))
}

pub async fn run(computer: &str, method: &str, params: Value) -> Result<Value> {
    let tag = tag(computer);
    match method {
        "terminals.end" => {
            let id = params["sessionId"].as_str().ok_or(Error::Params)?;
            kill(&Live::parse(id, &tag)?).await
        }
        "terminals.rename" | "live.edit" => {
            let path = discover::socket(&Roots::from_env()?, SESSION)?.ok_or(Error::Missing)?;
            if method == "live.edit" {
                return super::edit::run(&path, params).await;
            }
            let live = Live::parse(params["sessionId"].as_str().ok_or(Error::Params)?, &tag)?;
            let title = params["title"].as_str().ok_or(Error::Params)?;
            super::edit::rename(&path, &live.address, title.to_owned()).await
        }
        "live.world" => {
            if params.as_object().is_some_and(|p| p.len() > 1) {
                return Err(Error::Params);
            }
            let since = params["since"].as_u64();
            let world = watch::world(&tag)?.borrow().clone();
            if since.is_some() && world["revision"].as_u64() == since {
                return Ok(json!({"unchanged": true, "revision": since}));
            }
            Ok(world)
        }
        "live.sessions" => {
            let found = discover::sessions(&Roots::from_env()?)?;
            let sessions: Vec<Value> = found
                .into_iter()
                .map(|(name, running)| json!({"name": name, "running": running}))
                .collect();
            Ok(json!({"sessions": sessions, "attached": SESSION}))
        }
        _ => Err(Error::Method),
    }
}
