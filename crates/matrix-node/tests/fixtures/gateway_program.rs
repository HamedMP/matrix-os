use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub fn gateway_program() -> (PathBuf, Vec<OsString>) {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/fake-gateway.py");
    match std::env::var_os("MATRIX_NODE_TEST_PYTHON") {
        Some(python) => (python.into(), vec![script.into()]),
        None => ("/usr/bin/env".into(), vec!["python3".into(), script.into()]),
    }
}
