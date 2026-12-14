use super::world::{address, clip, session_id};
use serde_json::{Value, json};

pub fn program(t: &Value) -> Option<String> {
    t["foreground"]["name"]
        .as_str()
        .or_else(|| t["argv"][0].as_str())
        .and_then(|s| s.rsplit('/').next())
        .map(|s| clip(s.trim_start_matches('-'), 64))
        .filter(|s| !s.is_empty())
}

pub fn harness(t: &Value) -> Option<String> {
    let reported = t["status"]["app"].as_str();
    let name = reported
        .map(str::to_owned)
        .or_else(|| program(t))?
        .to_ascii_lowercase();
    let id = match name.as_str() {
        "claude" | "claude code" | "claude-code" => "claude-code",
        "cursor-agent" => "cursor",
        "gemini-cli" => "gemini",
        "codex" | "opencode" | "pi" | "omp" | "cursor" | "antigravity" | "kiro" | "muse"
        | "gemini" | "copilot" | "grok" | "kimi" | "qwen" | "droid" | "devin" | "amp" | "cline"
        | "kilo" | "qodercli" | "hermes" | "letta" | "mastracode" | "maki" => &name,
        _ if reported.is_some()
            && name.len() <= 40
            && name
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) =>
        {
            &name
        }
        _ => return None,
    };
    Some(id.to_owned())
}

pub fn details(t: &Value, tag: &str, session: &str) -> Value {
    let process = program(t);
    let kind = if harness(t).is_some() {
        "agent"
    } else {
        match process.as_deref() {
            None
            | Some(
                "bash" | "zsh" | "fish" | "sh" | "dash" | "ksh" | "tcsh" | "csh" | "nu" | "login"
                | "xonsh" | "elvish",
            ) => "shell",
            _ => "process",
        }
    };
    let parent = t["parent"]
        .as_str()
        .filter(|s| address(s))
        .map(|p| session_id(tag, session, p));
    json!({"turn": t["turn"].as_u64().unwrap_or_default().min((1<<53)-1),
        "program":process,"parentId":parent,"childKind":kind})
}

pub fn machines(list: &Value) -> Vec<Value> {
    list["machines"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let name = m["name"].as_str().filter(|n| {
                !n.is_empty()
                    && n.len() <= 64
                    && n.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            })?;
            let state = match m["state"].as_str()? {
                s @ ("connected" | "connecting" | "needs_login" | "unreachable") => s,
                _ => return None,
            };
            let id = m["id"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control))?;
            Some(json!({"name":name,"id":id,"state":state}))
        })
        .take(32)
        .collect()
}

pub fn location(terminal: &Value) -> Option<(&str, &str)> {
    let (space, tab) = terminal["where"].as_str()?.rsplit_once(" / ")?;
    Some((space.trim(), tab.trim()))
}
