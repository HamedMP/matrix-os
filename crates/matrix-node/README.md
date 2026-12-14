# matrix-node

The lightweight Matrix OS compute node: one static Rust binary that lets any
Mac, Linux machine, Raspberry Pi or WSL distro join its owner's Matrix as
compute. No root, no database, no language runtime. Spec:
`specs/2798-compute-and-import/spec.md` §3.4 (decision CI-D6); capacity rules:
`specs/2782-agents-orchestration/capacity-and-job-computers.md` (CJ-1, CJ-7).

## Commands

| Command | Does |
| --- | --- |
| `pair [--pair CODE] [--qr] [--tailscale] [--json]` (alias `join`) | Device-code pairing; makes the node's Ed25519 key on this machine |
| `status [--json]` | Paired? Running? Last report, last error |
| `capacity [--json]` | One CJ-1 sample: memory, swap, pressure, CPU, disk, power, per-agent memory |
| `run` | The loop: signed heartbeats every 15 s (agents running) or 60 s (idle) |
| `health [--json]` | The five readiness checks, each with its fix |
| `install`, `start`, `stop` | Run as the owner's own service: systemd user unit, launchd agent, or the built-in supervisor |
| `update [--channel stable\|preview] [--wait SECONDS]`, `rollback` | Signed self-update; goes back by itself if the new version is not healthy |
| `disconnect --yes [--local]` | Revoke the node in Matrix and forget the pairing here |
| `uninstall --yes [--keep-pairing]` | Remove the service, the binary and the node's own state files |

Exit status: `0` ok, `1` failed, `2` usage, `3` the owner removed this machine
(service managers are told not to restart on `3`).

## Files (all under the owner's home, nothing system-wide)

| Path | Holds |
| --- | --- |
| `~/.config/matrix-node/config.json` | Platform URL and update channel. No secrets |
| `~/.config/matrix-node/identity.key` | The node's private key, `0600`, created exclusively, never sent |
| `~/.config/matrix-node/node.json` | Node id, owner id, name, the platform it paired with |
| `~/.config/matrix-node/install.json` | What `install` put on the machine, with a SHA-256 of each file |
| `~/.config/matrix-node/lifecycle.lock` | Held by whichever setup command is running, so they run one at a time |
| `~/.local/state/matrix-node/` | `state.json`, locks, `node.log` (built-in supervisor only), `update/` (private staging for updates) |
| `~/.local/bin/matrix-node`, `.matrix-node.prev` | The installed binary and the one before the last update |

Overrides: `MATRIX_NODE_CONFIG_DIR`, `MATRIX_NODE_STATE_DIR`,
`MATRIX_NODE_BIN_DIR`, `MATRIX_PLATFORM_URL`, `MATRIX_NODE_RELEASE_URL`,
`MATRIX_NODE_SERVICE_MANAGER` (`systemd`, `launchd`, `none`, `auto`),
`MATRIX_NODE_LOG`.

## Protocols

- **Platform** (`/api/compute-nodes/*`): enrollment and the signed heartbeat.
  The exact JSON lives in `packages/contracts/src/compute-nodes/` and is
  checked against fixtures this crate generates (`tests/fixtures/`).
- **Request signing**: Ed25519 over the compact JSON array
  `["matrix-compute-node-v1", ownerId, nodeId, revision, nonce, timestampMs, method, path, sha256(body)]`.
- **Agent memory**: processes are attributed to an agent by the inherited
  environment variable `MATRIX_AGENT_NODE_ID`. Whoever starts agents sets it.
- **Updates**: `<release url>/<channel>/manifest.json` plus `.sig` (base64
  Ed25519 over `"matrix-node-release-v1\n" + manifest bytes`), and
  `<channel>/<version>/matrix-node-<target>.tar.gz` holding one file,
  `matrix-node`. Only a newer version is ever installed.

## Release key

Release builds verify updates with the key stamped in at build time:

```sh
MATRIX_NODE_RELEASE_PUBKEY=<base64url Ed25519 public key> cargo build --release --locked
```

A release build without it refuses to update. Debug builds trust a
development key whose private half is in the source (`updater::DEV_RELEASE_SEED`)
so tests can sign releases; it is compiled out of release builds.

## Develop

Run from `crates/` (the toolchain is pinned in `rust-toolchain.toml`):

```sh
cargo fmt --all --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

Integration tests run the real binary against a fake platform and a fake
release server on loopback (`tests/common/`). The loop is also driven with
virtual time (`tests/run_loop.rs`), so hours of pacing run in milliseconds.

Static Linux builds use musl through zig, the same way CI does:

```sh
rustup target add aarch64-unknown-linux-musl
uvx --from cargo-zigbuild==0.24.1 --with ziglang==0.17.1 \
  cargo-zigbuild zigbuild --release --locked --target aarch64-unknown-linux-musl
```

Targets: `aarch64-apple-darwin`, `x86_64-apple-darwin`,
`x86_64-unknown-linux-musl`, `aarch64-unknown-linux-musl`,
`armv7-unknown-linux-musleabihf`. CI (`.github/workflows/matrix-node.yml`)
tests on Linux and macOS, builds all five, checks the Linux binaries are
static, and runs each one.

## Rules

- Runs as the invoking user. Root is refused unless `--allow-root`.
- Outbound connections only; matrix-node opens no listening port.
- The platform is not trusted to send printable or well-formed data: every
  reply is validated before it is printed, stored or acted on.
- Reading (`status`, `capacity`, `health`) never creates a file.
- A file is matrix-node's only if the install record holds its hash. Nothing is identified by its name or by running it; install, update and uninstall leave anything else alone.
- An update is downloaded, verified, unpacked and self-checked in a private directory before anything reaches `~/.local/bin`.
- Dependencies are pinned to exact versions; keep the tree small and pure Rust
  where possible so all five targets cross-compile.

## Not here yet

`herdr-core` install and live handover, the same-UID live-pane proxy
(`live_adopt`), sleep and lid inhibitors, the enterprise device-policy file,
and the built-in user-space Tailscale node are specified in 2798 and are not
part of this crate yet.

### Standalone Linux distribution

The Matrix Node Release Artifacts workflow prepares per-target binaries and
their SHA-256 files. A reviewed `node-v<version>` release can serve those
exact bytes. For a first install, obtain a trusted checksum for your
architecture from the release operator, or obtain their Ed25519 public key
as a PEM file for detached-signature verification. Download and verify the
installer itself using the checksum shown in Studio before running it.

```sh
MATRIX_NODE_SHA256="$reviewed_binary_sha256" sh ./install.sh --join --pair XXXX-XXXX
```

With a signed checksum asset, use `MATRIX_NODE_RELEASE_VERIFY_KEY=/path/to/release-public.pem`
in place of `MATRIX_NODE_SHA256`. `MATRIX_NODE_VERSION` selects an exact
published version. Approve the enrollment in Matrix. The installer then
registers a service for the current user. Add `--dry-run` to see the target
and planned actions before making changes.

Use Desktop to link a Mac. Desktop installs Matrix Node with the app and
updates it through the app’s signed update flow. Standalone self-update
requires a release binary built with the operator’s trusted update key.
