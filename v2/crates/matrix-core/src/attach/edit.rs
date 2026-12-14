use super::{plain::Plain, watch::LAYOUT_DOC, world};
use crate::{Error, Result, files};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Edit {
    RenameSpace {
        space_id: String,
        title: String,
    },
    RenameTab {
        space_id: String,
        tab_id: String,
        title: String,
    },
    NewTab {
        space_id: String,
    },
}

fn checked(title: &str) -> Result<&str> {
    if title.trim().is_empty()
        || title.encode_utf16().count() > 80
        || title.chars().any(char::is_control)
    {
        return Err(Error::Params);
    }
    Ok(title.trim())
}

fn unique(items: &Value, id: &str) -> Result<usize> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(Error::Params);
    }
    let mut found = items
        .as_array()
        .ok_or(Error::Missing)?
        .iter()
        .enumerate()
        .filter(|(_, v)| v["id"].as_str().is_some_and(|s| s.eq_ignore_ascii_case(id)));
    let (index, _) = found.next().ok_or(Error::Missing)?;
    if found.next().is_some() {
        return Err(Error::Conflict);
    }
    Ok(index)
}

fn leaves(root: &Value, out: &mut Vec<String>, depth: usize) {
    if depth > 12 || out.len() >= 64 {
        return;
    }
    if root["type"] == "block" {
        if let Some(addr) = root["content"]["terminal"]
            .as_str()
            .filter(|s| world::address(s))
        {
            out.push(addr.to_owned());
        }
    } else if let Some(children) = root["children"].as_array() {
        for child in children.iter().take(16) {
            leaves(child, out, depth + 1);
        }
    }
}

fn containing(spaces: &Value, address: &str, title: String) -> Result<Edit> {
    let mut target = None;
    for space in spaces.as_array().ok_or(Error::Missing)? {
        for tab in space["tabs"].as_array().into_iter().flatten() {
            let mut addresses = vec![];
            leaves(&tab["root"], &mut addresses, 0);
            if addresses.iter().any(|a| a == address) {
                if target.is_some() {
                    return Err(Error::Conflict);
                }
                target = Some(Edit::RenameTab {
                    space_id: space["id"].as_str().ok_or(Error::Missing)?.to_owned(),
                    tab_id: tab["id"].as_str().ok_or(Error::Missing)?.to_owned(),
                    title: title.clone(),
                });
            }
        }
    }
    target.ok_or(Error::Missing)
}

async fn read(path: &Path) -> Result<(Plain, Value)> {
    let mut conn = Plain::open(path).await?;
    let doc = conn.call("doc.get", json!({"name":LAYOUT_DOC})).await?;
    Ok((conn, doc))
}

pub async fn rename(path: &Path, address: &str, title: String) -> Result<Value> {
    let (mut conn, doc) = read(path).await?;
    let t = conn
        .call("terminal.get", json!({"terminal":address}))
        .await?;
    if t["address"] != address || t["state"] != "live" {
        return Err(Error::Missing);
    }
    let edit = containing(&doc["value"]["spaces"], address, title)?;
    apply(&mut conn, doc, edit).await
}

pub async fn run(path: &Path, params: Value) -> Result<Value> {
    let edit: Edit = serde_json::from_value(params).map_err(|_| Error::Params)?;
    let (mut conn, doc) = read(path).await?;
    apply(&mut conn, doc, edit).await
}

async fn apply(conn: &mut Plain, mut doc: Value, edit: Edit) -> Result<Value> {
    let version = doc["version"].as_u64().ok_or(Error::Missing)?;
    let space_id = match &edit {
        Edit::NewTab { space_id }
        | Edit::RenameSpace { space_id, .. }
        | Edit::RenameTab { space_id, .. } => space_id,
    };
    let index = unique(&doc["value"]["spaces"], space_id)?;
    let space = &mut doc["value"]["spaces"][index];
    let mut created = None;
    let mut labels = Vec::new();
    let mut only = None;
    match edit {
        Edit::RenameSpace { title, .. } => space["name"] = json!(checked(&title)?),
        Edit::RenameTab { tab_id, title, .. } => {
            let tab = unique(&space["tabs"], &tab_id)?;
            space["tabs"][tab]["name"] = json!(checked(&title)?);
            only = Some(tab);
        }
        Edit::NewTab { .. } => {
            let tabs = space["tabs"].as_array().ok_or(Error::Missing)?;
            if tabs.len() >= 64 {
                return Err(Error::Params);
            }
            let mut bytes = [0; 12];
            getrandom::fill(&mut bytes)?;
            let id = format!("tb{}", files::hex(&bytes));
            let folder = space["folder"]
                .as_str()
                .filter(|s| s.starts_with('/') && !s.contains('\0') && s.len() <= 4096);
            let name = format!("{}", tabs.len() + 1);
            let t = conn
                .call("terminal.run", json!({"cwd":folder,"no_parent":true}))
                .await?;
            let addr = t["address"]
                .as_str()
                .filter(|s| world::address(s))
                .ok_or(Error::Missing)?;
            only = Some(tabs.len());
            space["tabs"].as_array_mut().ok_or(Error::Missing)?.push(json!({
                "id":id,"name":name,"root":{"type":"block","id":format!("bl{}",files::hex(&bytes)),
                "content":{"type":"terminal","terminal":addr}}
            }));
            created = Some(addr.to_owned());
        }
    }
    for (i, tab) in space["tabs"]
        .as_array()
        .into_iter()
        .flatten()
        .take(64)
        .enumerate()
    {
        if only.is_some_and(|n| i != n) {
            continue;
        }
        let mut addresses = vec![];
        leaves(&tab["root"], &mut addresses, 0);
        let space_name = space["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| space["folder"].as_str()?.rsplit('/').next());
        let Some(name) = space_name else { continue };
        let tab_name = tab["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| (i + 1).to_string());
        for addr in addresses {
            labels.push((addr, format!("{name} / {tab_name}")));
        }
    }
    if created.is_none() && !labels.is_empty() {
        let mut placed = Vec::new();
        for space in doc["value"]["spaces"].as_array().into_iter().flatten() {
            for tab in space["tabs"].as_array().into_iter().flatten() {
                let mut addresses = Vec::new();
                leaves(&tab["root"], &mut addresses, 0);
                placed.extend(addresses);
            }
        }
        let list = conn.call("terminal.list", json!({})).await?;
        labels.extend(super::locations::inherited(
            &list,
            &labels,
            &placed.into_iter().collect(),
        ));
    }
    let result = conn
        .call(
            "doc.set",
            json!({"name":LAYOUT_DOC,"version":version,"value":doc["value"]}),
        )
        .await;
    if let Err(e) = result {
        if matches!(e, Error::Conflict)
            && let Some(addr) = created
        {
            conn.call("terminal.kill", json!({"terminal":addr})).await?;
        }
        return Err(e);
    }
    let deadline = tokio::time::Instant::now() + crate::wire::DEADLINE;
    let mut stale = false;
    for (addr, location) in labels {
        let update = conn.call(
            "terminal.label",
            json!({"terminal":addr,"labels":{"where":location}}),
        );
        match tokio::time::timeout_at(deadline, update).await {
            Ok(Ok(_)) => (),
            Ok(Err(Error::Missing)) => stale = true,
            _ => {
                stale = true;
                break;
            }
        }
    }
    Ok(json!({"address":created,"labelsPending":stale}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ambiguous_target_never_picks_a_winner() {
        let spaces = json!([{"id":"s","tabs":[{"id":"a","root":{"type":"block","content":{"terminal":"t1"}}},{"id":"b","root":{"type":"block","content":{"terminal":"t1"}}}]}]);
        assert!(matches!(
            containing(&spaces, "t1", "Review".to_owned()),
            Err(Error::Conflict)
        ));
        assert!(matches!(
            unique(&json!([{"id":"a"},{"id":"A"}]), "a"),
            Err(Error::Conflict)
        ));

        assert!(
            checked(
                "bad
name"
            )
            .is_err()
        );
    }
}
