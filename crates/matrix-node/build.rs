fn main() {
    // Cargo sets TARGET for build scripts only; pass it on to the crate.
    let target = std::env::var("TARGET").unwrap_or_else(|_| "unknown".to_string());
    println!("cargo:rustc-env=MATRIX_NODE_TARGET={target}");
    println!("cargo:rerun-if-changed=build.rs");

    // The release workflow stamps in the key that verifies self-updates
    // (see src/updater.rs). A malformed key must fail the build: shipping a
    // binary that silently cannot verify updates would strand its nodes.
    println!("cargo:rerun-if-env-changed=MATRIX_NODE_RELEASE_PUBKEY");
    if let Ok(key) = std::env::var("MATRIX_NODE_RELEASE_PUBKEY") {
        // 43 base64url characters carry 258 bits; a 32-byte key uses 256,
        // so the last character's two low bits must be zero. Without this
        // check a mistyped key would build and then fail to decode at run
        // time, leaving a release that cannot update.
        const LAST: &[u8] = b"AEIMQUYcgkosw048";
        let well_formed = key.is_empty()
            || (key.len() == 43
                && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
                && key.bytes().last().is_some_and(|b| LAST.contains(&b)));
        if !well_formed {
            panic!(
                "MATRIX_NODE_RELEASE_PUBKEY must be the 43 base64url characters of a 32-byte Ed25519 public key"
            );
        }
    }
}
