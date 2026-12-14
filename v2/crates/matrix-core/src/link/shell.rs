use crate::{Paths, Result, files};
use std::path::Path;

const BASH: &str = r#"__matrix_prompt() {
    local status=$? path=$PWD
    export -n PROMPT_COMMAND PS0
    path=${path//%/%25}
    path=${path//#/%23}
    path=${path//\?/%3F}
    if [[ $path != *[[:cntrl:]]* ]]; then printf '\033]7;file://%s\007' "$path"; fi
    printf '\033]133;A\007'
    return "$status"
}
__matrix_prompt"#;

const ZSH: &str = r#"if [[ -n $MATRIX_USER_ZDOTDIR ]]; then
    export ZDOTDIR=$MATRIX_USER_ZDOTDIR
else
    unset ZDOTDIR
fi
unset MATRIX_USER_ZDOTDIR
if [[ -r ${ZDOTDIR:-$HOME}/.zshenv ]]; then source "${ZDOTDIR:-$HOME}/.zshenv"; fi
if [[ -o interactive ]]; then
    function _matrix_precmd() {
        emulate -L zsh
        local dir=$PWD
        dir=${dir//\%/%25}
        dir=${dir//\#/%23}
        dir=${dir//\?/%3F}
        if [[ $dir != *[[:cntrl:]]* ]]; then printf '\033]7;file://%s\007' "$dir"; fi
        printf '\033]133;A\007'
    }
    function _matrix_preexec() { printf '\033]133;C\007' }
    typeset -ga precmd_functions preexec_functions
    precmd_functions+=(_matrix_precmd)
    preexec_functions+=(_matrix_preexec)
fi
"#;

const FISH: &str = r#"function __matrix_prompt --on-event fish_prompt
    printf '\033]7;file://%s\007\033]133;A\007' (string escape --style=url -- "$PWD" | string replace -ai '%2F' '/')
end
function __matrix_preexec --on-event fish_preexec
    printf '\033]133;C\007'
end"#;

pub async fn command(paths: &Paths, shell: String) -> Result<Vec<String>> {
    let login = vec![shell.clone(), "-l".into()];
    match Path::new(&shell).file_name().and_then(|v| v.to_str()) {
        Some("bash") => Ok(vec![
            "/usr/bin/env".into(),
            format!("PROMPT_COMMAND={BASH}"),
            "PS0=\x1b]133;C\x07".into(),
            shell,
            "-l".into(),
        ]),
        Some("fish") => Ok(vec![shell, "-l".into(), "-C".into(), FISH.into()]),
        Some("zsh") => {
            let dir = paths.state.join("shell");
            let original = std::env::var("ZDOTDIR").unwrap_or_default();
            if Path::new(&original) == dir {
                return Ok(login);
            }
            let zdotdir = format!("ZDOTDIR={}", dir.display());
            tokio::task::spawn_blocking(move || {
                files::private_dir(&dir)?;
                files::atomic(&dir.join(".zshenv"), ZSH.as_bytes(), 0o600, false)
            })
            .await??;
            Ok(vec![
                "/usr/bin/env".into(),
                format!("MATRIX_USER_ZDOTDIR={original}"),
                zdotdir,
                shell,
                "-l".into(),
            ])
        }
        _ => Ok(login),
    }
}
