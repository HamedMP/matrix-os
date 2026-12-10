//! matrix-node: the lightweight Matrix OS compute node (spec 2798 §3.4).
//!
//! One static binary that pairs a machine with its owner's Matrix, reports
//! capacity and keeps itself up to date. It runs as the invoking user and
//! needs no root, no database and no language runtime.

pub mod acl;
pub mod capacity;
pub mod cli;
pub mod computer;
pub mod config;
pub mod daemon;
pub mod enroll;
pub mod env;
pub mod error;
pub mod exec;
#[cfg(test)]
mod fixtures;
pub mod fsutil;
pub mod harness_home;
pub mod health;
pub mod heartbeat;
pub mod herdr;
pub mod host;
pub mod hostinfo;
pub mod http;
pub mod identity;
pub mod install;
pub mod log;
pub mod machine;
pub mod node;
pub mod pairing;
pub mod panes;
pub mod paths;
pub mod policy;
pub mod power;
pub mod privilege;
pub mod reach;
pub mod service;
pub mod supervise;
pub mod tailscale;
pub mod updater;
pub mod validate;
pub mod version;

/// The Rust target this binary was built for, set by `build.rs`.
pub const TARGET: &str = env!("MATRIX_NODE_TARGET");
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
