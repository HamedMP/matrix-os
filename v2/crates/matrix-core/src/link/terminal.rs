use super::contracts::{self, Start};
use crate::{Core, Error, Result, engine, files, wire};
use serde_json::{Value, json};
use tokio::net::UnixStream;

pub async fn address(s: &mut UnixStream, session: &str) -> Result<String> {
    if !contracts::id(session, "ses_") {
        return Err(Error::Params);
    }
    if session.starts_with("ses_child-") {
        let list = wire::call(s, "terminal.list", json!({})).await?;
        return crate::facts::child_address(&list, session)
            .map(str::to_owned)
            .ok_or(Error::Missing);
    }
    let list = wire::call(
        s,
        "terminal.list",
        json!({"labels":{"matrix.session":session}}),
    )
    .await?;
    let Some([item]) = list["terminals"].as_array().map(Vec::as_slice) else {
        return Err(Error::Missing);
    };
    let addr = item["address"].as_str().ok_or(Error::Missing)?;
    if item["labels"]["matrix.session"] != session
        || !addr.starts_with('t')
        || !addr.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Err(Error::Missing);
    }
    Ok(addr.to_owned())
}

pub async fn run(core: &Core, method: &str, params: Value) -> Result<Value> {
    let mut s = engine::dial(&core.paths).await?;
    match method {
        "terminals.start" => {
            let start = Start::parse(params)?;
            if start.computer_id != core.computer {
                return Err(Error::Params);
            }
            let mut random = [0; 16];
            getrandom::fill(&mut random)?;
            let session = format!("ses_{}", files::hex(&random));
            let shell = std::env::var("SHELL")
                .ok()
                .filter(|s| s.starts_with('/'))
                .unwrap_or_else(|| "/bin/sh".into());
            let argv = match (start.agent, start.editor) {
                (Some(agent), None) => agent.argv()?,
                (None, Some(editor)) => {
                    let cwd = start.cwd.clone();
                    tokio::task::spawn_blocking(move || editor.argv(cwd.as_deref())).await??
                }
                (Some(_), Some(_)) => return Err(Error::Params),
                (None, None) => super::shell::command(&core.paths, shell).await?,
            };
            let params = json!({
                "argv": argv,
                "cwd": start.cwd,
                "size": {"cols": start.cols, "rows": start.rows},
                "display": start.display,
                "labels": {"matrix.session": session},
                "no_parent": true
            });
            wire::call(&mut s, "terminal.run", params).await?;
            Ok(json!({"sessionId":session}))
        }
        "terminals.rename" | "terminals.end" => {
            let session = params["sessionId"].as_str().ok_or(Error::Params)?;
            let addr = address(&mut s, session).await?;
            if method == "terminals.rename" {
                let title = params["title"]
                    .as_str()
                    .filter(|t| {
                        !t.trim().is_empty()
                            && t.encode_utf16().count() <= 120
                            && !t.chars().any(char::is_control)
                    })
                    .ok_or(Error::Params)?;
                wire::call(
                    &mut s,
                    "terminal.label",
                    json!({"terminal":addr,"labels":{"matrix.title":title}}),
                )
                .await?;
            } else {
                wire::call(&mut s, "terminal.kill", json!({"terminal":addr})).await?;
            }
            Ok(json!({}))
        }
        _ => Err(Error::Method),
    }
}
