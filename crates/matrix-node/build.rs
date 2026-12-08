fn main() {
    // Cargo sets TARGET for build scripts only; pass it on to the crate.
    let target = std::env::var("TARGET").unwrap_or_else(|_| "unknown".to_string());
    println!("cargo:rustc-env=MATRIX_NODE_TARGET={target}");
    println!("cargo:rerun-if-changed=build.rs");
}
