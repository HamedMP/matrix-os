//! Shared wire fixtures (`tests/fixtures/*.json`). The same files are read
//! by the TypeScript contract tests (`tests/contracts/compute-nodes.test.ts`),
//! so the node and the platform are tested against identical bytes.
//!
//! Fixtures the node produces are compared with what the code serializes
//! now; regenerate them with `MATRIX_NODE_UPDATE_FIXTURES=1 cargo test`.

use std::path::{Path, PathBuf};

use serde_json::Value;

fn path(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

/// Reads a fixture the platform side is expected to produce.
pub fn read(name: &str) -> Value {
    let path = path(name);
    let bytes = std::fs::read(&path).unwrap_or_else(|err| panic!("read {}: {err}", path.display()));
    serde_json::from_slice(&bytes).unwrap_or_else(|err| panic!("parse {}: {err}", path.display()))
}

/// Asserts that `value` is exactly what the fixture `name` holds.
pub fn check(name: &str, value: &Value) {
    if std::env::var("MATRIX_NODE_UPDATE_FIXTURES").as_deref() == Ok("1") {
        let mut text = serde_json::to_string_pretty(value).unwrap();
        text.push('\n');
        std::fs::write(path(name), text).unwrap();
        return;
    }
    assert_eq!(
        &read(name),
        value,
        "{name} no longer matches what matrix-node sends. If the change is intended, regenerate with \
         MATRIX_NODE_UPDATE_FIXTURES=1 cargo test and update packages/contracts/src/compute-nodes/."
    );
}
