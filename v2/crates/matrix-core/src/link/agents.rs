use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Launch {
    pub(super) id: String,
    pub(super) reference: Option<String>,
}

fn program(id: &str) -> Option<&str> {
    Some(match id {
        "antigravity" => "agy",
        "kiro" => "kiro-cli",
        "cursor" => "cursor-agent",
        "claude" | "codex" | "opencode" | "pi" | "omp" | "muse" | "gemini" | "copilot" | "grok"
        | "kimi" | "qwen" | "droid" | "devin" | "amp" | "cline" | "kilo" | "qodercli"
        | "hermes" | "letta" | "mastracode" | "maki" => id,
        _ => return None,
    })
}

pub fn detect(foreground: &Value) -> Option<String> {
    let name = foreground["name"].as_str()?;
    let command = foreground["argv"][0].as_str().unwrap_or(name);
    let script = match command.rsplit('/').next()? {
        "node" | "nodejs" | "bun" | "python" | "python3" | "deno" => foreground["argv"][1].as_str(),
        _ => None,
    };
    [Some(name), Some(command), script]
        .into_iter()
        .flatten()
        .find_map(|raw| {
            let name = raw.rsplit('/').next()?.to_ascii_lowercase();
            let id = match name.as_str() {
                "gemini-cli" => "gemini",
                "agy" | "antigravity-cli" => "antigravity",
                "cursor-agent" => "cursor",
                "kiro-cli" => "kiro",
                "claude-code" => "claude",
                "github-copilot" | "ghcs" => "copilot",
                "amp-local" => "amp",
                "grok-build" => "grok",
                "devin-cli" => "devin",
                "hermes-agent" => "hermes",
                "kilo-code" => "kilo",
                "kimi-code" => "kimi",
                "letta-code" => "letta",
                "open-code" => "opencode",
                "muse-code" | "muse-cli" => "muse",
                "qoderclicn" | "qoder" | "qodercn" => "qodercli",
                "qwen-code" => "qwen",
                id => id,
            };
            program(id).map(|_| id.to_owned())
        })
}

impl Launch {
    pub fn argv(&self) -> Result<Vec<String>> {
        let id = self.id.as_str();
        let mut argv = vec![program(id).ok_or(Error::Params)?.to_owned()];
        let Some(reference) = &self.reference else {
            if id == "claude" {
                let mut bytes = [0; 16];
                getrandom::fill(&mut bytes)?;
                bytes[6] = (bytes[6] & 15) | 64;
                bytes[8] = (bytes[8] & 63) | 128;
                let hex = crate::files::hex(&bytes);
                let session = format!(
                    "{}-{}-{}-{}-{}",
                    &hex[..8],
                    &hex[8..12],
                    &hex[12..16],
                    &hex[16..20],
                    &hex[20..]
                );
                argv.extend(["--session-id".to_owned(), session]);
            }
            return Ok(argv);
        };
        let path = matches!(id, "pi" | "omp") && reference.starts_with('/');
        if reference.is_empty()
            || reference.len() > 4096
            || reference.chars().any(char::is_control)
            || (!path
                && (reference.len() > 256
                    || reference.starts_with('-')
                    || !reference
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._:-".contains(&b))))
        {
            return Err(Error::Params);
        }
        let flag = match id {
            "claude" | "cursor" | "grok" | "qwen" | "droid" | "devin" | "qodercli" | "hermes" => {
                "--resume"
            }
            "opencode" | "pi" | "kimi" | "kilo" => "--session",
            "codex" => "resume",
            "mastracode" => "--thread",
            "copilot" | "omp" => {
                argv.push(format!("--resume={reference}"));
                return Ok(argv);
            }
            "letta" if reference.starts_with("default:") => {
                let agent = &reference[8..];
                if agent.is_empty() || agent.starts_with('-') {
                    return Err(Error::Params);
                }
                argv.extend(["--conversation", "default", "--agent", agent].map(String::from));
                return Ok(argv);
            }
            "letta" | "antigravity" => "--conversation",
            _ => return Err(Error::Params),
        };
        argv.extend([flag.to_owned(), reference.clone()]);
        Ok(argv)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recognizes_interpreter_scripts_but_not_arguments_to_other_commands() {
        let agent =
            serde_json::json!({"name":"node", "argv":["/usr/bin/node","/usr/bin/cursor-agent"]});
        assert_eq!(detect(&agent).as_deref(), Some("cursor"));
        let other = serde_json::json!({"name":"cat", "argv":["cat","/usr/bin/cursor-agent"]});
        assert_eq!(detect(&other), None);
    }
    #[test]
    fn fresh_claude_processes_have_distinct_session_ids() {
        let launch = Launch {
            id: "claude".into(),
            reference: None,
        };
        let first = launch.argv().unwrap();
        assert_eq!(&first[..2], ["claude", "--session-id"]);
        assert_eq!(first[2].len(), 36);
        assert_ne!(first, launch.argv().unwrap());
    }
    fn plan(id: &str, value: &str) -> Result<Vec<String>> {
        Launch {
            id: id.into(),
            reference: Some(value.into()),
        }
        .argv()
    }
    #[test]
    fn only_known_programs_and_literal_references() {
        for id in [
            "claude", "cursor", "grok", "qwen", "droid", "devin", "qodercli", "hermes",
        ] {
            assert_eq!(plan(id, "thread").unwrap()[1..], ["--resume", "thread"]);
        }
        for id in ["opencode", "pi", "kimi", "kilo"] {
            assert_eq!(plan(id, "thread").unwrap()[1..], ["--session", "thread"]);
        }
        assert_eq!(
            plan("omp", "/tmp/demo file").unwrap(),
            ["omp", "--resume=/tmp/demo file"]
        );
        assert_eq!(plan("omp", "s").unwrap()[1], "--resume=s");
        assert_eq!(plan("copilot", "s").unwrap(), ["copilot", "--resume=s"]);
        assert_eq!(plan("codex", "s").unwrap(), ["codex", "resume", "s"]);
        assert_eq!(
            plan("antigravity", "s").unwrap(),
            ["agy", "--conversation", "s"]
        );
        assert_eq!(
            plan("mastracode", "s").unwrap(),
            ["mastracode", "--thread", "s"]
        );
        assert_eq!(
            plan("letta", "default:a").unwrap(),
            ["letta", "--conversation", "default", "--agent", "a"]
        );
        for (id, value) in [
            ("sh", "s"),
            ("claude", "-v"),
            ("pi", "/tmp/a\nb"),
            ("omp", "relative/path"),
            ("letta", "default:"),
            ("codex", ""),
            ("gemini", "s"),
        ] {
            assert!(plan(id, value).is_err());
        }
    }
}
