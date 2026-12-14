use crate::{Error, Result, files::private_dir};
use std::{env, path::PathBuf};

#[derive(Clone)]
pub struct Paths {
    pub home: PathBuf,
    pub state: PathBuf,
    pub run: PathBuf,
    pub socket: PathBuf,
}

impl Paths {
    pub fn resolve() -> Result<Self> {
        let home = env::var_os("MATRIX_CORE_HOME")
            .map(PathBuf::from)
            .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join("matrix-os")))
            .filter(|p| p.is_absolute() && p.parent().is_some())
            .ok_or(Error::Invalid("expected absolute profile directory"))?;
        let state = home.join(".core");
        let run = state.join("run");
        let socket = run.join("core.sock");
        if socket.as_os_str().len() > 100 {
            return Err(Error::Invalid("profile path too long"));
        }
        for dir in [&home, &state, &run] {
            private_dir(dir)?;
        }
        Ok(Self {
            home,
            state,
            run,
            socket,
        })
    }
}
