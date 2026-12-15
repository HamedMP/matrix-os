use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Location {
    path: String,
    line: u32,
    column: u32,
}

impl Location {
    pub fn argv(self, cwd: Option<&str>) -> Result<Vec<String>> {
        if self.path.is_empty()
            || self.path.len() > 4096
            || self.path.chars().any(char::is_control)
            || !(1..=99_999_999).contains(&self.line)
            || !(1..=99_999_999).contains(&self.column)
        {
            return Err(Error::Params);
        }
        let path = Path::new(&self.path);
        let full = if let Ok(relative) = path.strip_prefix("~") {
            std::env::home_dir().ok_or(Error::Params)?.join(relative)
        } else if path.is_absolute() {
            path.to_owned()
        } else {
            PathBuf::from(cwd.filter(|v| v.starts_with('/')).ok_or(Error::Params)?).join(path)
        };
        if !std::fs::metadata(&full).is_ok_and(|m| m.is_file()) {
            return Err(Error::Missing);
        }
        let editor = std::env::var("EDITOR").unwrap_or_else(|_| "vi".to_owned());
        command(&editor, &full, self.line, self.column)
    }
}

fn command(editor: &str, path: &Path, line: u32, column: u32) -> Result<Vec<String>> {
    let path = path
        .to_str()
        .filter(|v| v.starts_with('/'))
        .ok_or(Error::Params)?;
    let mut args = editor
        .split_whitespace()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let app = args
        .first()
        .and_then(|v| v.rsplit('/').next())
        .ok_or(Error::Params)?;
    match app {
        "vi" | "vim" | "nvim" | "view" => {
            args.extend([format!("+call cursor({line},{column})"), path.into()])
        }
        "hx" | "helix" | "kak" => args.push(format!("{path}:{line}:{column}")),
        "emacs" | "emacsclient" => args.extend([format!("+{line}:{}", column - 1), path.into()]),
        "nano" | "micro" => args.extend([format!("+{line},{column}"), path.into()]),
        "code" | "cursor" | "codium" => {
            args.extend(["--goto".into(), format!("{path}:{line}:{column}")])
        }
        _ => args.push(path.into()),
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn path_remains_one_argument() {
        let path = Path::new("/src/one $(x).rs");
        assert_eq!(
            command("nvim -R", path, 12, 3).unwrap(),
            ["nvim", "-R", "+call cursor(12,3)", "/src/one $(x).rs"]
        );
        assert!(command("vi", Path::new("-c"), 1, 1).is_err());
    }
}
