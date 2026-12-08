//! matrix-node: the lightweight Matrix OS compute node (spec 2798 §3.4).
//!
//! One static binary that pairs a machine with its owner's Matrix, reports
//! capacity and keeps itself up to date. It runs as the invoking user and
//! needs no root, no database and no language runtime.

pub mod cli;
pub mod config;
pub mod env;
pub mod error;
pub mod fsutil;
pub mod log;
pub mod paths;
pub mod privilege;

/// The Rust target this binary was built for, set by `build.rs`.
pub const TARGET: &str = env!("MATRIX_NODE_TARGET");
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
