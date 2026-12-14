use super::metadata;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const MAX_TERMINALS: usize = 1000;
const MAX_SPACES: usize = 64;
const MAX_TABS: usize = 64;
const MAX_DEPTH: usize = 12;

pub fn clip(value: &str, limit: usize) -> String {
    let mut used = 0;
    value
        .chars()
        .filter(|c| !c.is_control())
        .take_while(|c| {
            used += c.len_utf16();
            used <= limit
        })
        .collect::<String>()
        .trim()
        .to_owned()
}

pub fn address(value: &str) -> bool {
    value.len() <= 13
        && value.starts_with('t')
        && value.len() > 1
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn ident(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|v| (1..=64).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_alphanumeric()))
        .map(str::to_ascii_lowercase)
}

fn path(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|v| v.starts_with('/') && v.encode_utf16().count() <= 4096 && !v.contains('\0'))
        .map(str::to_owned)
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

pub fn session_id(tag: &str, session: &str, address: &str) -> String {
    format!("ses_live-{tag}-{session}-{address}")
}

fn terminal(t: &Value, tag: &str, session: &str) -> Option<Value> {
    let addr = t["address"].as_str()?;
    if t["state"] != "live" || addr.len() > 64 {
        return None;
    }
    let local = address(addr);
    let status = &t["status"];
    let agent = metadata::harness(t).map(|h| {
        let message = status["msg"]
            .as_str()
            .map(|m| clip(m, 200))
            .filter(|m| !m.is_empty());
        let detail = match t["turn"].as_u64().filter(|n|*n>0) {
            Some(turn) => Some(clip(&format!("Turn {turn}{}",message.map(|s|format!(" · {s}")).unwrap_or_default()),200)),
            None => message,
        };
        json!({"harness": h, "state": state(status["state"].as_str().unwrap_or("idle")), "detail": detail})
    });
    let text = |v: &Value, limit| v.as_str().map(|s| clip(s, limit)).filter(|s| !s.is_empty());
    let parent = t["parent"].as_str().filter(|p| local && address(p));
    Some(json!({
        "address": clip(addr, 64),
        "sessionId": local.then(|| session_id(tag, session, addr)),
        "title": text(&t["title"], 240).map(|s|crate::facts::title(&s)).filter(|s| !s.is_empty() && s!="~" && !s.ends_with(":~"))
            .or_else(|| metadata::program(t)),
        "name": text(&t["name"], 120),
        "where": text(&t["labels"]["where"], 240),
        "cwd": path(&t["foreground"]["cwd"]).or_else(|| path(&t["cwd"])),
        "parent": parent,
        "startedAt": t["created_ms"].as_u64().filter(|ms| *ms <= 253402300799999),
        "agent": agent,
    }))
}

fn node(
    value: &Value,
    depth: usize,
    seen: &mut Vec<String>,
    live: &BTreeMap<&str, &Value>,
) -> Option<Value> {
    if depth > MAX_DEPTH {
        return None;
    }
    match value["type"].as_str()? {
        "block" => {
            let addr = clip(value["content"]["terminal"].as_str()?, 64);
            if !live.contains_key(addr.as_str()) || seen.len() >= 64 || seen.contains(&addr) {
                return None;
            }
            seen.push(addr.clone());
            Some(json!({"kind": "pane", "address": addr}))
        }
        kind @ ("row" | "column") => {
            let children: Vec<Value> = value["children"]
                .as_array()?
                .iter()
                .take(16)
                .filter_map(|child| {
                    let weight = child["size"]["weight"]
                        .as_f64()
                        .filter(|w| w.is_finite() && *w > 0.0)
                        .unwrap_or(1.0)
                        .min(1000.0);
                    Some(json!({"weight": weight, "node": node(child, depth + 1, seen,live)?}))
                })
                .collect();
            match children.len() {
                0 => None,
                1 => children.into_iter().next().map(|mut c| c["node"].take()),
                _ => Some(json!({
                    "kind": "split",
                    "direction": if kind == "row" { "right" } else { "down" },
                    "children": children,
                })),
            }
        }
        _ => None,
    }
}

fn tab(value: &Value, live: &BTreeMap<&str, &Value>) -> Option<Value> {
    let mut seen = Vec::new();
    let layout = node(&value["root"], 0, &mut seen, live)?;
    let location = seen
        .iter()
        .find_map(|a| metadata::location(live[a.as_str()]));
    let name = clip(value["name"].as_str().unwrap_or_default(), 80);
    let name = if name.is_empty() || name == "~" {
        location.map(|(_, tab)| clip(tab, 80)).unwrap_or_default()
    } else {
        name
    };
    Some(json!({
        "id": ident(&value["id"])?,
        "name": name,
        "layout": layout,
        "terminals": seen,
    }))
}

fn space(value: &Value, live: &BTreeMap<&str, &Value>) -> Option<Value> {
    let tabs: Vec<Value> = value["tabs"]
        .as_array()?
        .iter()
        .take(MAX_TABS)
        .filter_map(|item| tab(item, live))
        .collect();
    let mut name = clip(value["name"].as_str().unwrap_or_default(), 80);
    if matches!(name.as_str(), "" | "~" | "Space") {
        name = tabs
            .iter()
            .flat_map(|tab| tab["terminals"].as_array().into_iter().flatten())
            .find_map(|a| metadata::location(live[a.as_str()?]))
            .map(|(s, _)| clip(s, 80))
            .filter(|s| !s.is_empty() && s != "~" && s != "Space")
            .or_else(|| {
                path(&value["folder"])
                    .and_then(|p| p.split('/').rfind(|s| !s.is_empty()).map(|s| clip(s, 80)))
            })
            .unwrap_or(name);
    }
    Some(json!({
        "id": ident(&value["id"])?,
        "name": name,
        "folder": path(&value["folder"]),
        "tabs": tabs,
    }))
}

pub fn build(list: &Value, doc: &Value, tag: &str, session: &str) -> Value {
    let mut terminals = Vec::new();
    let mut details = Map::new();
    for t in list["terminals"].as_array().into_iter().flatten() {
        if let Some(item) = terminal(t, tag, session) {
            if let Some(addr) = item["address"].as_str().filter(|s| address(s)) {
                details.insert(addr.to_owned(), metadata::details(t, tag, session));
            }
            terminals.push(item);
            if terminals.len() >= MAX_TERMINALS {
                break;
            }
        }
    }
    let live = terminals
        .iter()
        .filter_map(|t| Some((t["address"].as_str()?, t)))
        .collect();
    let spaces: Vec<Value> = doc["value"]["spaces"]
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_SPACES)
        .filter_map(|item| space(item, &live))
        .collect();
    let names: BTreeMap<_, _> = spaces
        .iter()
        .flat_map(|s| s["tabs"].as_array().into_iter().flatten())
        .filter(|tab| tab["name"] != "")
        .flat_map(|tab| {
            tab["terminals"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|addr| Some((addr.as_str()?, &tab["name"])))
        })
        .collect();
    for terminal in &mut terminals {
        if let Some(name) = terminal["address"].as_str().and_then(|a| names.get(a)) {
            terminal["title"] = (*name).clone();
        }
    }
    json!({"session":session,"spaces":spaces,"terminals":terminals,"details":details,
        "machines":metadata::machines(list),"hiddenFinished":list["hidden_finished"].as_u64().unwrap_or_default().min((1<<53)-1)})
}
