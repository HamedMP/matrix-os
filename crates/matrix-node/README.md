# matrix-node

The lightweight Matrix OS compute node: one static Rust binary that lets any
Mac, Linux machine, Raspberry Pi or WSL distro join its owner's Matrix as
compute. No root, no database, no language runtime. Spec:
`specs/2798-compute-and-import/spec.md` §3.4 (decision CI-D6).

## Layout

| Path | Holds |
| --- | --- |
| `src/cli.rs` | Argument parsing and command dispatch |
| `src/config.rs` | `~/.config/matrix-node/config.json` (no secrets) |
| `src/paths.rs` | Per-user file locations and their overrides |
| `src/fsutil.rs` | Private (`0700`/`0600`), atomic, symlink-safe file helpers |
| `src/log.rs` | JSON-lines logs on stderr |
| `tests/` | Integration tests that run the real binary |

## Develop

Run from `crates/` (the toolchain is pinned in `rust-toolchain.toml`):

```sh
cargo fmt --all --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

Static Linux builds use musl through zig, the same way CI does:

```sh
rustup target add aarch64-unknown-linux-musl
uvx --from cargo-zigbuild==0.24.1 --with ziglang==0.17.1 \
  cargo-zigbuild zigbuild --release --locked --target aarch64-unknown-linux-musl
```

Targets: `aarch64-apple-darwin`, `x86_64-apple-darwin`,
`x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl`,
`armv7-unknown-linux-musleabihf`. CI (`.github/workflows/matrix-node.yml`)
builds all five, checks the Linux binaries are static, and runs each one.

## Rules

- Runs as the invoking user. Root is refused unless `--allow-root`.
- Writes only under `~/.config/matrix-node`, `~/.local/state/matrix-node` and
  `~/.local/bin`. Reading status never creates a file.
- Dependencies are pinned to exact versions; keep the tree small and pure Rust
  where possible so all five targets cross-compile.
