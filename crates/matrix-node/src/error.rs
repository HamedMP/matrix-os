//! One error type whose message is safe and plain enough to show an owner.

use std::fmt;

#[derive(Debug)]
pub enum Error {
    /// The command line was wrong. Exit code 2.
    Usage(String),
    /// Something on this machine is not as it must be (config, paths, policy).
    Local(String),
    /// A file operation failed. Keeps the path and the OS reason.
    Io { action: &'static str, path: std::path::PathBuf, source: std::io::Error },
}

impl Error {
    pub fn local(message: impl Into<String>) -> Self {
        Error::Local(message.into())
    }

    pub fn io(action: &'static str, path: &std::path::Path, source: std::io::Error) -> Self {
        Error::Io { action, path: path.to_path_buf(), source }
    }

    pub fn exit_code(&self) -> u8 {
        match self {
            Error::Usage(_) => 2,
            Error::Local(_) | Error::Io { .. } => 1,
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Usage(message) | Error::Local(message) => f.write_str(message),
            Error::Io { action, path, source } => {
                write!(f, "Could not {action} {}: {source}", path.display())
            }
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;
