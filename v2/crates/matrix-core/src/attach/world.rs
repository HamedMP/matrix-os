use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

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

fn harness(app: &str) -> Option<String> {
    let app = app.to_ascii_lowercase();
    let mut bytes = app.bytes();
    let valid = app.len() <= 40
        && bytes.next().is_some_and(|b| b.is_ascii_alphanumeric())
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    valid.then_some(app)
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
    let agent = status["app"].as_str().and_then(harness).map(|h| {
        let detail = status["msg"]
            .as_str()
            .map(|m| clip(m, 200))
            .filter(|m| !m.is_empty());
        json!({"harness": h, "state": state(status["state"].as_str().unwrap_or("idle")), "detail": detail})
    });
    let text = |v: &Value, limit| v.as_str().map(|s| clip(s, limit)).filter(|s| !s.is_empty());
    let parent = t["parent"].as_str().filter(|p| address(p));
    Some(json!({
        "address": clip(addr, 64),
        "sessionId": local.then(|| session_id(tag, session, addr)),
        "title": text(&t["title"], 240),
        "name": text(&t["name"], 120),
        "where": text(&t["labels"]["where"], 240),
        "cwd": path(&t["foreground"]["cwd"]).or_else(|| path(&t["cwd"])),
        "parent": parent,
        "agent": agent,
    }))
}

fn node(value: &Value, depth: usize, seen: &mut BTreeSet<String>) -> Option<Value> {
    if depth > MAX_DEPTH {
        return None;
    }
    match value["type"].as_str()? {
        "block" => {
            let addr = clip(value["content"]["terminal"].as_str()?, 64);
            seen.insert(addr.clone());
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
                    Some(json!({"weight": weight, "node": node(child, depth + 1, seen)?}))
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

fn tab(value: &Value) -> Option<Value> {
    let mut seen = BTreeSet::new();
    let layout = node(&value["root"], 0, &mut seen)?;
    Some(json!({
        "id": ident(&value["id"])?,
        "name": value["name"].as_str().map(|n| clip(n, 80)).unwrap_or_default(),
        "layout": layout,
        "terminals": seen,
    }))
}

fn space(value: &Value) -> Option<Value> {
    let tabs: Vec<Value> = value["tabs"]
        .as_array()?
        .iter()
        .take(MAX_TABS)
        .filter_map(tab)
        .collect();
    Some(json!({
        "id": ident(&value["id"])?,
        "name": value["name"].as_str().map(|n| clip(n, 80)).unwrap_or_default(),
        "folder": path(&value["folder"]),
        "tabs": tabs,
    }))
}

pub fn build(list: &Value, doc: &Value, tag: &str, session: &str) -> Value {
    let terminals: Vec<Value> = list["terminals"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| terminal(t, tag, session))
        .take(MAX_TERMINALS)
        .collect();
    let spaces: Vec<Value> = doc["value"]["spaces"]
        .as_array()
        .into_iter()
        .flatten()
        .take(MAX_SPACES)
        .filter_map(space)
        .collect();
    let mut world = Map::new();
    world.insert("session".into(), json!(session));
    world.insert("spaces".into(), json!(spaces));
    world.insert("terminals".into(), json!(terminals));
    Value::Object(world)
}
