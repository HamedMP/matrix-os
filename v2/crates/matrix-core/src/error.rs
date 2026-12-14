#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("incompatible generation or engine version")]
    Incompatible,
    #[error("revision conflict")]
    Conflict,
    #[error("invalid params")]
    Params,
    #[error("unknown method")]
    Method,
    #[error("session not found")]
    Missing,
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    System(#[from] nix::errno::Errno),
    #[error(transparent)]
    Random(#[from] getrandom::Error),
    #[error("operation timed out")]
    Timeout(#[from] tokio::time::error::Elapsed),
    #[error("{0}")]
    Invalid(&'static str),
    #[error("operation failed")]
    Task(#[from] tokio::task::JoinError),
}
pub type Result<T> = std::result::Result<T, Error>;
