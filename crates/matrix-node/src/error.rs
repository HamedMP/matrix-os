//! One error type whose message is safe and plain enough to show an owner.

use std::fmt;

/// Exit status of `matrix-node run` when the machine was removed by its owner.
pub const EXIT_REVOKED: u8 = 3;

#[derive(Debug)]
pub enum Error {
    /// The command line was wrong. Exit code 2.
    Usage(String),
    /// Something on this machine is not as it must be (config, paths, policy).
    Local(String),
    /// The platform could not be reached. Usually worth retrying.
    Network(String),
    /// The platform answered, but refused or sent something unusable.
    Remote(String),
    /// The owner removed this machine. Exit code [`EXIT_REVOKED`], which
    /// tells the service manager not to start the node again.
    Revoked(String),
    /// A file operation failed. Keeps the path and the OS reason.
    Io { action: &'static str, path: std::path::PathBuf, source: std::io::Error },
}

impl Error {
    pub fn usage(message: impl Into<String>) -> Self {
        Error::Usage(format!("{}\nRun `matrix-node --help` for usage.", message.into()))
    }

    pub fn local(message: impl Into<String>) -> Self {
        Error::Local(message.into())
    }

    pub fn remote(message: impl Into<String>) -> Self {
        Error::Remote(message.into())
    }

    pub fn io(action: &'static str, path: &std::path::Path, source: std::io::Error) -> Self {
        Error::Io { action, path: path.to_path_buf(), source }
    }

    pub fn is_network(&self) -> bool {
        matches!(self, Error::Network(_))
    }

    pub fn exit_code(&self) -> u8 {
        match self {
            Error::Usage(_) => 2,
            Error::Revoked(_) => EXIT_REVOKED,
            Error::Local(_) | Error::Network(_) | Error::Remote(_) | Error::Io { .. } => 1,
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Usage(message)
            | Error::Local(message)
            | Error::Network(message)
            | Error::Remote(message)
            | Error::Revoked(message) => f.write_str(message),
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
