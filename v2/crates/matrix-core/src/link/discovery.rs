use super::agents::{Launch, detect};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

fn uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn claude(home: &Path, pid: u32) -> Option<String> {
    let file = home.join(".claude/sessions").join(format!("{pid}.json"));
    let meta = fs::symlink_metadata(&file).ok()?;
    if !meta.is_file() || meta.len() > 16384 {
        return None;
    }
    let mut data = Vec::new();
    fs::File::open(file)
        .ok()?
        .take(16384)
        .read_to_end(&mut data)
        .ok()?;
    let record: Value = serde_json::from_slice(&data).ok()?;
    let id = record["sessionId"].as_str()?;
    (record["pid"] == pid && uuid(id)).then(|| id.to_owned())
}

fn from_path(home: &Path, id: &str, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(home).ok()?.to_str()?;
    if relative.contains("/../") || relative.contains("/./") {
        return None;
    }
    let stem = path.file_stem()?.to_str()?;
    let parent = path.parent()?.file_name()?.to_str()?;
    let jsonl = path.extension()?.to_str()? == "jsonl";
    let candidate = match id {
        "codex"
            if jsonl
                && relative.starts_with(".codex/sessions/")
                && stem.starts_with("rollout-") =>
        {
            stem.get(stem.len().checked_sub(36)?..)?
        }
        "claude"
            if jsonl
                && relative.starts_with(".claude/projects/")
                && !relative.contains("/subagents/") =>
        {
            stem
        }
        "copilot"
            if relative.starts_with(".copilot/session-state/")
                && relative.ends_with("/events.jsonl") =>
        {
            parent
        }
        "pi" | "omp" if jsonl && relative.starts_with(&format!(".{id}/agent/sessions/")) => {
            return Some(path.to_str()?.into());
        }
        "opencode" | "kilo"
            if relative.starts_with(&format!(".local/share/{id}/storage/session/"))
                && stem.starts_with("ses_") =>
        {
            return Some(stem.into());
        }
        "droid" if jsonl && relative.starts_with(".factory/sessions/") => stem,
        "kimi"
            if relative.starts_with(".kimi/sessions/") && relative.ends_with("/context.jsonl") =>
        {
            parent
        }
        "qwen" if relative.starts_with(".qwen/projects/") && relative.contains("/chats/") => {
            stem.strip_prefix("session-")?
        }
        "cursor" if relative.starts_with(".cursor/chats/") && relative.ends_with("/store.db") => {
            parent
        }
        "hermes" if jsonl && relative.starts_with(".hermes/sessions/") => {
            return Some(stem.strip_prefix("session_")?.into());
        }
        "antigravity" if relative.starts_with(".gemini/antigravity/conversations/") => stem,
        "letta" | "grok" | "devin" | "qodercli" | "mastracode"
            if jsonl && relative.starts_with(&format!(".{id}/sessions/")) =>
        {
            stem
        }
        _ => return None,
    };
    uuid(candidate).then(|| candidate.to_owned())
}

#[cfg(target_os = "linux")]
fn open_paths(pid: u32) -> Vec<PathBuf> {
    let Ok(files) = fs::read_dir(format!("/proc/{pid}/fd")) else {
        return Vec::new();
    };
    files
        .take(512)
        .flatten()
        .filter_map(|file| fs::read_link(file.path()).ok())
        .collect()
}

#[cfg(target_os = "macos")]
fn open_paths(pid: u32) -> Vec<PathBuf> {
    let Ok(out) = std::process::Command::new("/usr/sbin/lsof")
        .args(["-nP", "-b", "-a", "-p", &pid.to_string(), "-Fn"])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|line| line.strip_prefix('n'))
        .take(512)
        .map(PathBuf::from)
        .collect()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn open_paths(_pid: u32) -> Vec<PathBuf> {
    Vec::new()
}

fn unique(home: &Path, id: &str, paths: Vec<PathBuf>) -> Option<String> {
    let mut candidates = paths.iter().filter_map(|path| from_path(home, id, path));
    let first = candidates.next()?;
    candidates
        .all(|candidate| candidate == first)
        .then_some(first)
}

fn discover(id: &str, pid: u32) -> Option<String> {
    let home = std::env::home_dir()?;
    if id == "claude"
        && let Some(value) = claude(&home, pid)
    {
        return Some(value);
    }
    unique(&home, id, open_paths(pid))
}

#[derive(Default)]
pub struct Discovery {
    known: BTreeMap<(String, u32, String), (Instant, Option<String>)>,
}

impl Discovery {
    pub fn enrich(&mut self, listed: &Value, facts: &mut Value) {
        let now = Instant::now();
        let mut next = BTreeMap::new();
        let Some(items) = facts["terminals"].as_array_mut() else {
            return;
        };
        let foregrounds: BTreeMap<_, _> = listed["terminals"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| Some((t["labels"]["matrix.session"].as_str()?, &t["foreground"])))
            .collect();
        for item in items {
            let Some(session) = item["sessionId"].as_str() else {
                continue;
            };
            let Some(fg) = foregrounds.get(session) else {
                continue;
            };
            let Some(pid) = fg["pid"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 1)
            else {
                continue;
            };
            let Some(id) = detect(fg) else { continue };
            if matches!(
                id.as_str(),
                "kiro" | "muse" | "gemini" | "amp" | "cline" | "maki"
            ) {
                continue;
            }
            let key = (session.to_owned(), pid, id.clone());
            let (at, previous) = self.known.remove(&key).unwrap_or((now, None));
            let (at, reference) = if now >= at {
                (
                    now + Duration::from_secs(3),
                    discover(&id, pid).or(previous),
                )
            } else {
                (at, previous)
            };
            if let Some(value) = &reference {
                let launch = Launch {
                    id,
                    reference: Some(value.clone()),
                };
                if launch.argv().is_ok() {
                    item["resume"] = serde_json::json!(launch)
                }
            }
            next.insert(key, (at, reference));
        }
        self.known = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ID: &str = "0191b532-cd1f-7000-8000-0123456789ab";
    #[test]
    fn only_a_single_open_transcript_under_the_owning_home_is_eligible() {
        let home = Path::new("/home/test");
        let path = home.join(format!(
            ".codex/sessions/2026/12/14/rollout-2026-12-14T16-30-00-{ID}.jsonl"
        ));
        let other = PathBuf::from(path.to_str().unwrap().replace("0191", "0192"));
        assert_eq!(
            unique(home, "codex", vec![path.clone()]).as_deref(),
            Some(ID)
        );
        assert_eq!(unique(home, "codex", vec![path.clone(), other]), None);
        assert_eq!(from_path(Path::new("/home/other"), "codex", &path), None);
        assert_eq!(from_path(home, "claude", &path), None);
    }
    #[test]
    fn claude_session_metadata_must_match_the_foreground_pid() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join(".claude/sessions");
        fs::create_dir_all(&dir).unwrap();
        for (pid, expected) in [(23, None), (24, Some(ID))] {
            let data = serde_json::json!({"pid":pid,"sessionId":ID});
            fs::write(dir.join("24.json"), data.to_string()).unwrap();
            assert_eq!(claude(temp.path(), 24).as_deref(), expected);
        }
    }
}
