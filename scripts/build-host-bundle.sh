#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Studio v2 dev build only (ENG-756): bake every studio_v2* flag into the preview bundle.
source "$ROOT_DIR/distro/customer-vps/host-bin/matrix-studio-v2-dev-flags"
DIST_DIR="${HOST_BUNDLE_DIST_DIR:-$ROOT_DIR/dist/host-bundle}"
STAGE_DIR="$DIST_DIR/stage"
BUNDLE_NAME="matrix-host-bundle.tar.gz"
NODE_VERSION="${HOST_BUNDLE_NODE_VERSION:-24.18.0}"
NODE_DIST="node-v${NODE_VERSION}-linux-x64"
NODE_ARCHIVE="${NODE_DIST}.tar.xz"
NODE_BASE_URL="https://nodejs.org/dist/v${NODE_VERSION}"
NODE_URL="${NODE_BASE_URL}/${NODE_ARCHIVE}"
if [[ ${HOST_BUNDLE_ZELLIJ_VERSION+x} != ${HOST_BUNDLE_ZELLIJ_BINARY_SHA256+x} ]]; then
  echo "HOST_BUNDLE_ZELLIJ_VERSION and HOST_BUNDLE_ZELLIJ_BINARY_SHA256 must be set together" >&2
  exit 1
fi
ZELLIJ_VERSION="${HOST_BUNDLE_ZELLIJ_VERSION:-0.44.3}"
ZELLIJ_BINARY_SHA256="${HOST_BUNDLE_ZELLIJ_BINARY_SHA256:-397481870c4fc3bae646cd7613cde3a1cebdc204558a6cb9a7c603d4c852fc90}"
if [[ ! "$ZELLIJ_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "HOST_BUNDLE_ZELLIJ_VERSION must be a semantic version" >&2
  exit 1
fi
if [[ ! "$ZELLIJ_BINARY_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "HOST_BUNDLE_ZELLIJ_BINARY_SHA256 must be a lowercase 64-character SHA-256" >&2
  exit 1
fi
ZELLIJ_ARCHIVE="zellij-x86_64-unknown-linux-musl.tar.gz"
ZELLIJ_URL="https://github.com/zellij-org/zellij/releases/download/v${ZELLIJ_VERSION}/${ZELLIJ_ARCHIVE}"
CODEX_VERSION="0.171.0"
CODEX_ARCHIVE="codex-x86_64-unknown-linux-musl.tar.gz"
CODEX_ARCHIVE_SHA256="01baa2e47809f8597be5b2f8abd4e4dfe3fb5bcb6e504c2fbaaad97056c15e8d"
CODEX_URL="https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}/${CODEX_ARCHIVE}"
CODEX_CODE_MODE_HOST_ARCHIVE="codex-code-mode-host-x86_64-unknown-linux-musl.tar.gz"
CODEX_CODE_MODE_HOST_ARCHIVE_SHA256="d78619030c1b8d0a4d9c9c67667c1bfa23ad9d9edc63d87ffeaa86796f3d868c"
CODEX_CODE_MODE_HOST_URL="https://github.com/openai/codex/releases/download/rust-v${CODEX_VERSION}/${CODEX_CODE_MODE_HOST_ARCHIVE}"
GH_VERSION="${HOST_BUNDLE_GH_VERSION:-2.86.0}"
GH_DIST="gh_${GH_VERSION}_linux_amd64"
GH_ARCHIVE="${GH_DIST}.tar.gz"
GH_URL="https://github.com/cli/cli/releases/download/v${GH_VERSION}/${GH_ARCHIVE}"
UV_INSTALLER_URL="${HOST_BUNDLE_UV_INSTALLER_URL:-https://astral.sh/uv/install.sh}"

# Keep pure argument validation above the baseline dispatch, before any writes.
# No environment marker can bypass the actual platform/arch/libc check inside.
if ! node "$ROOT_DIR/scripts/host-bundle-baseline-builder.mjs" --check; then
  exec node "$ROOT_DIR/scripts/host-bundle-baseline-builder.mjs"
fi

rm -rf "$DIST_DIR"
mkdir -p "$STAGE_DIR/bin" "$STAGE_DIR/app" "$STAGE_DIR/runtime" "$STAGE_DIR/systemd" "$STAGE_DIR/user-systemd"

# Runtime dependencies must resolve inside the copied app payload, even when
# the calling environment is a developer shell with the shared store enabled.
pnpm install --frozen-lockfile --config.enableGlobalVirtualStore=false
# Early, so a missing header or a bad pin fails before the long builds.
bash "$ROOT_DIR/scripts/build-host-nginx.sh" "$STAGE_DIR/bin/matrix-nginx"
# node-pty belongs to the gateway workspace; a root-only rebuild skips it.
pnpm --filter '@matrix-os/gateway' rebuild node-pty
pnpm --filter '@matrix-os/observability' build
pnpm --filter '@matrix-os/brand' build
pnpm --filter '@matrix-os/kernel' build
pnpm --filter '@matrix-os/integrations-mcp' build
pnpm --filter '@matrix-os/scope-runtime' build
pnpm --filter '@matrix-os/bot-runtime' build
pnpm --filter '@matrix-os/gateway' build
test -f "$ROOT_DIR/packages/gateway/dist/chat/hermes-routine-tool.py"
test -f "$ROOT_DIR/packages/gateway/dist/coding-agents/opencode-routine-tool.mjs"
test -f "$ROOT_DIR/packages/gateway/dist/collaboration/filesystem-identity.node"
test -f "$ROOT_DIR/packages/gateway/dist/terminal/terminal-writer.node"
test -f "$ROOT_DIR/packages/gateway/dist/guardian/watcher/main.js"
mkdir -p "$ROOT_DIR/packages/gateway/dist/app-runtime"
cp -a "$ROOT_DIR/packages/gateway/src/app-runtime/"*.html "$ROOT_DIR/packages/gateway/dist/app-runtime/"
node --import=tsx "$ROOT_DIR/scripts/smoke-gateway-production-loader.mjs"
: "${NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY:?set NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY before building the customer host bundle}"
# In-app auth routes; defaults keep Clerk cross-links off the hosted Account
# Portal (accounts.matrix-os.com) on every VPS shell.
export NEXT_PUBLIC_CLERK_SIGN_IN_URL="${NEXT_PUBLIC_CLERK_SIGN_IN_URL:-/sign-in}"
export NEXT_PUBLIC_CLERK_SIGN_UP_URL="${NEXT_PUBLIC_CLERK_SIGN_UP_URL:-/sign-up}"
export NEXT_PUBLIC_POSTHOG_KEY="${NEXT_PUBLIC_POSTHOG_KEY:-}"
export NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN="${NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN:-}"
export NEXT_PUBLIC_POSTHOG_HOST="${NEXT_PUBLIC_POSTHOG_HOST:-}"
export NEXT_PUBLIC_POSTHOG_API_HOST="${NEXT_PUBLIC_POSTHOG_API_HOST:-}"
if [ "${HOST_BUNDLE_SKIP_SHELL_BUILD:-false}" = "true" ]; then
  test -d "$ROOT_DIR/shell/.next" || {
    echo "HOST_BUNDLE_SKIP_SHELL_BUILD=true but shell/.next is missing" >&2
    exit 1
  }
else
  pnpm --filter './shell' exec next build --webpack
  if git -C "$ROOT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$ROOT_DIR" restore -- shell/next-env.d.ts 2>/dev/null || true
  fi
fi
pnpm --filter '@finnaai/matrix' build
node "$ROOT_DIR/scripts/build-default-apps.mjs" "$ROOT_DIR/home/apps"
node "$ROOT_DIR/scripts/build-app-gallery-template.mjs"
pnpm exec tsx -e 'import { writeFileSync } from "node:fs"; import { generateTemplateManifest } from "./packages/kernel/src/boot.ts"; writeFileSync("home/.template-manifest.json", JSON.stringify(generateTemplateManifest("home"), null, 2) + "\n");'
curl --fail --location --max-time 120 "$NODE_URL" -o "$DIST_DIR/$NODE_ARCHIVE"
curl --fail --location --max-time 30 "$NODE_BASE_URL/SHASUMS256.txt" -o "$DIST_DIR/SHASUMS256.txt"
grep "  ${NODE_ARCHIVE}$" "$DIST_DIR/SHASUMS256.txt" > "$DIST_DIR/${NODE_ARCHIVE}.sha256"
(cd "$DIST_DIR" && sha256sum -c "${NODE_ARCHIVE}.sha256")
tar -xJf "$DIST_DIR/$NODE_ARCHIVE" -C "$STAGE_DIR/runtime"
mv "$STAGE_DIR/runtime/$NODE_DIST" "$STAGE_DIR/runtime/node"

curl --fail --location --max-time 180 "$ZELLIJ_URL" -o "$DIST_DIR/$ZELLIJ_ARCHIVE"
tar -xzf "$DIST_DIR/$ZELLIJ_ARCHIVE" -C "$STAGE_DIR/bin" zellij
if [ -L "$STAGE_DIR/bin/zellij" ] || [ ! -f "$STAGE_DIR/bin/zellij" ]; then
  echo "extracted Zellij binary must be a regular file" >&2
  exit 1
fi
printf '%s  %s\n' "$ZELLIJ_BINARY_SHA256" "$STAGE_DIR/bin/zellij" | sha256sum -c -
chmod 0755 "$STAGE_DIR/bin/zellij"
test -x "$STAGE_DIR/bin/zellij"
ZELLIJ_ACTUAL_VERSION="$("$STAGE_DIR/bin/zellij" --version)"
[ "$ZELLIJ_ACTUAL_VERSION" = "zellij $ZELLIJ_VERSION" ] || {
  echo "staged Zellij version mismatch: expected zellij $ZELLIJ_VERSION" >&2
  exit 1
}
timeout --signal=KILL 15s node "$ROOT_DIR/scripts/smoke-zellij-host-query.mjs" "$STAGE_DIR/bin/zellij"
timeout --signal=KILL 15s node "$ROOT_DIR/scripts/smoke-zellij-watcher-sizing.mjs" "$STAGE_DIR/bin/zellij"
node --import tsx "$ROOT_DIR/scripts/smoke-zellij-session-config.ts" "$STAGE_DIR/bin/zellij"
# Pinned herdr-core (spec 2772 A1): verified against desktop/herdr-core.json, then smoke-tested.
HERDR_CORE_VERSION="$(node "$ROOT_DIR/scripts/host-bundle/herdr-core-artifact.mjs" x86_64 "$DIST_DIR/herdr-core")"
install -m 0755 "$DIST_DIR/herdr-core/hc" "$STAGE_DIR/bin/hc"
install -m 0644 "$DIST_DIR/herdr-core/NOTICES.txt" "$STAGE_DIR/bin/HERDR_CORE_NOTICES.txt"
printf '%s\n' "$HERDR_CORE_VERSION" > "$STAGE_DIR/bin/HERDR_CORE_VERSION"
[ "$("$STAGE_DIR/bin/hc" --version)" = "hc $HERDR_CORE_VERSION" ]
timeout --signal=KILL 60s node "$ROOT_DIR/scripts/smoke-herdr-core.mjs" "$STAGE_DIR/bin/hc" "$HERDR_CORE_VERSION"
# Package pinned Node + complete native/JS/protocol closure before selecting a generation.
TERMINAL_RUNTIME_GENERATION="$(node "$ROOT_DIR/scripts/build-terminal-generation.mjs" \
  "$STAGE_DIR/runtime/node/bin/node" "$STAGE_DIR/bin/zellij" "$STAGE_DIR/terminal-runtime")"
TERMINAL_RUNTIME_GENERATION_DIR="$STAGE_DIR/terminal-runtime/generations/$TERMINAL_RUNTIME_GENERATION"
[ "$("$ROOT_DIR/distro/customer-vps/host-bin/matrix-terminal-generation-id" \
  "$TERMINAL_RUNTIME_GENERATION_DIR/zellij" \
  "$TERMINAL_RUNTIME_GENERATION_DIR/matrix-terminal-user-keeper.mjs" \
  "$TERMINAL_RUNTIME_GENERATION_DIR/matrix-terminal-attach.mjs")" = "$TERMINAL_RUNTIME_GENERATION" ]
ln -s "generations/$TERMINAL_RUNTIME_GENERATION" "$STAGE_DIR/terminal-runtime/current"
curl --fail --location --max-time 180 "$GH_URL" -o "$DIST_DIR/$GH_ARCHIVE"
tar -xzf "$DIST_DIR/$GH_ARCHIVE" -C "$DIST_DIR"
install -m 0755 "$DIST_DIR/$GH_DIST/bin/gh" "$STAGE_DIR/runtime/node/bin/gh"
curl --fail --location --max-time 120 "$UV_INSTALLER_URL" -o "$DIST_DIR/uv-install.sh"
INSTALLER_NO_MODIFY_PATH=1 UV_INSTALL_DIR="$STAGE_DIR/runtime/node/bin" sh "$DIST_DIR/uv-install.sh"
# Customer VPS terminals run as the matrix user. Keep the runtime prefix
# group-writable so selectable boot-time tool packs can install in place.
chmod -R g+rwX "$STAGE_DIR/runtime/node/lib/node_modules" "$STAGE_DIR/runtime/node/bin"
find "$STAGE_DIR/runtime/node/lib/node_modules" "$STAGE_DIR/runtime/node/bin" -type d -exec chmod g+s {} +

cp -a "$ROOT_DIR/distro/customer-vps/host-bin/." "$STAGE_DIR/bin/"
# A flat host-bin artifact is installed and restored by the already-running updater.
curl --fail --location --max-time 240 "$CODEX_URL" -o "$DIST_DIR/$CODEX_ARCHIVE"
curl --fail --location --max-time 240 "$CODEX_CODE_MODE_HOST_URL" -o "$DIST_DIR/$CODEX_CODE_MODE_HOST_ARCHIVE"
bash "$ROOT_DIR/scripts/stage-host-codex.sh" \
  "$DIST_DIR/$CODEX_ARCHIVE" "$CODEX_ARCHIVE_SHA256" \
  "$DIST_DIR/$CODEX_CODE_MODE_HOST_ARCHIVE" "$CODEX_CODE_MODE_HOST_ARCHIVE_SHA256" \
  "$STAGE_DIR/bin"
test "$(timeout --kill-after=5 15 "$STAGE_DIR/bin/matrix-codex" --version)" = "codex-cli $CODEX_VERSION"
# Without the sidecar, --version passes but every chat shell tool call fails to launch.
timeout --kill-after=5 15 "$STAGE_DIR/bin/codex-code-mode-host" --help > /dev/null
rm -f -- "$DIST_DIR/$CODEX_ARCHIVE" "$DIST_DIR/$CODEX_CODE_MODE_HOST_ARCHIVE"
chmod 0644 "$STAGE_DIR/bin/matrix-claude-native-recovery.py"
# Native Browser services live outside app/. Stage separate guarded Preview and
# customer lifecycle payloads; customer setup is scheduled after core readiness.
pnpm exec vite build "$ROOT_DIR/scripts/spikes/browser-vps/lab" --config "$ROOT_DIR/scripts/spikes/browser-vps/lab/vite.config.ts"
node "$ROOT_DIR/scripts/stage-browser-preview.mjs" "$ROOT_DIR/scripts/spikes/browser-vps" "$STAGE_DIR/bin"
chmod 0755 "$STAGE_DIR/bin/matrix-install-browser-preview" "$STAGE_DIR/bin/matrix-install-browser"
chmod 0644 "$STAGE_DIR/bin/matrix-browser-runtime.py"
node "$ROOT_DIR/scripts/prepare-funded-host-component.mjs" \
  "$STAGE_DIR/bin/matrix-sync-agent" "$STAGE_DIR/funded-host-config"
chmod 0755 "$STAGE_DIR/bin/matrix-postgres-start"
node "$ROOT_DIR/scripts/inline-sync-agent-recovery.mjs" \
  "$STAGE_DIR/bin/matrix-sync-agent" \
  "$STAGE_DIR/bin/matrix-sync-agent-recovery" \
  "$STAGE_DIR/bin/matrix-update-manifest" \
  "$STAGE_DIR/bin/matrix-update-request-rejection"
cp -a "$ROOT_DIR/distro/customer-vps/systemd/." "$STAGE_DIR/systemd/"
cp -a "$ROOT_DIR/distro/customer-vps/systemd-user/." "$STAGE_DIR/user-systemd/"
# The bundle is usually extracted as root:root during in-place upgrades, while
# the systemd units execute these wrappers as the matrix user.
chmod 0755 "$STAGE_DIR/bin/matrix-configure-platform-speech.py"
chmod 0755 "$STAGE_DIR/bin/matrix-configure-bwrap"
chmod 0755 "$STAGE_DIR/bin/matrix-owner-env" "$STAGE_DIR/bin/matrix-gateway" "$STAGE_DIR/bin/matrix-guardian" "$STAGE_DIR/bin/matrix-guardian-reconcile" "$STAGE_DIR/bin/matrix-register-vps" "$STAGE_DIR/bin/matrix-terminal-runtime" "$STAGE_DIR/bin/matrix-agent-bridge" "$STAGE_DIR/bin/matrix-integrations" "$STAGE_DIR/bin/matrix-integrations-mcp" "$STAGE_DIR/bin/matrix-register-integrations-mcp" "$STAGE_DIR/bin/matrix-sync-bundled-home-assets" "$STAGE_DIR/bin/matrix-shell" "$STAGE_DIR/bin/matrix-code" "$STAGE_DIR/bin/matrix-sync-agent" "$STAGE_DIR/bin/matrix-scope-runtime" "$STAGE_DIR/bin/matrix-update" "$STAGE_DIR/bin/matrix-ensure-swap" "$STAGE_DIR/bin/matrix-install-hermes" "$STAGE_DIR/bin/matrix-hermes-dashboard" "$STAGE_DIR/bin/matrix-install-openclaw" "$STAGE_DIR/bin/matrix-openclaw-gateway" "$STAGE_DIR/bin/matrix-agent-runtime-control" "$STAGE_DIR/bin/matrix-install-linux-tools" "$STAGE_DIR/bin/matrix-install-tool-pack" "$STAGE_DIR/bin/matrix-install-developer-tools" "$STAGE_DIR/bin/matrix-messaging-health" "$STAGE_DIR/bin/matrix-messaging-backup" "$STAGE_DIR/bin/matrix-messaging-restore" "$STAGE_DIR/bin/matrix-prepare-host-prerequisites" "$STAGE_DIR/bin/matrix-aws-cli-smoke" "$STAGE_DIR/bin/matrix-golden-service-diagnostics" "$STAGE_DIR/bin/matrix-golden-snapshot-activate" "$STAGE_DIR/bin/matrix-golden-snapshot-fast-path" "$STAGE_DIR/bin/matrix-golden-snapshot-sanitize" "$STAGE_DIR/bin/matrix-golden-snapshot-validate" "$STAGE_DIR/bin/matrix-write-bootstrap-attestation" "$STAGE_DIR/bin/zellij" "$STAGE_DIR/runtime/node/bin/gh"
# Terminal programs report their agent status through this (specs/2692-herdr-parity).
chmod 0755 "$STAGE_DIR/bin/matrix-status"
# Agents in a terminal run, report to and wait on helpers through this.
chmod 0755 "$STAGE_DIR/bin/matrix"

chmod 0755 "$STAGE_DIR/bin/matrix-support-access"
chmod 0755 "$STAGE_DIR/bin/matrix-ensure-support-login"
chmod 0755 "$STAGE_DIR/bin/matrix-tls-identity" "$STAGE_DIR/bin/matrix-nginx-switch"
# BEGIN support public key
# Always staged: an empty file also clears a key that an earlier release left behind.
# A .pub file ends in a line break; drop trailing ones and stage exactly one.
# The validator still rejects any embedded line break (a second key).
support_key="${MATRIX_SUPPORT_SSH_PUBLIC_KEY:-}"
while [[ "$support_key" == *$'\n' || "$support_key" == *$'\r' ]]; do support_key="${support_key%?}"; done
if [ -n "$support_key" ]; then
  printf '%s\n' "$support_key" >"$STAGE_DIR/bin/matrix-support-public-key"
  bash "$STAGE_DIR/bin/matrix-support-access" --validate-key "$STAGE_DIR/bin/matrix-support-public-key"
else
  : >"$STAGE_DIR/bin/matrix-support-public-key"
fi
# END support public key

cp -a "$ROOT_DIR/node_modules" "$STAGE_DIR/app/node_modules"
bash "$ROOT_DIR/scripts/stage-host-pnpm.sh" "$STAGE_DIR"
install -m 0755 "$DIST_DIR/$GH_DIST/bin/gh" "$STAGE_DIR/app/node_modules/.bin/gh"
cp -a "$ROOT_DIR/packages" "$STAGE_DIR/app/packages"
test -f "$STAGE_DIR/app/packages/gateway/dist/collaboration/filesystem-identity.node"
# Check the copied native bytes against the customer ABI, then load the exact
# staged dependency with the Node version shipped in this bundle.
node "$ROOT_DIR/scripts/verify-host-native-abi.mjs" "$STAGE_DIR/app" "$STAGE_DIR/runtime/node/bin/node"
# matrix-guardian runs this entry without tsx (memory cap); prove the bundled Node loads it.
(cd "$STAGE_DIR/app" && "$STAGE_DIR/runtime/node/bin/node" --disable-warning=ExperimentalWarning --input-type=module \
  -e "await import('./packages/gateway/dist/guardian/watcher/watcher.js')")
cp -a "$ROOT_DIR/shell" "$STAGE_DIR/app/shell"
bash "$ROOT_DIR/scripts/copy-host-runtime-home.sh" "$ROOT_DIR/home" "$STAGE_DIR/app/home"
mkdir -p "$STAGE_DIR/app/scripts"
cp -a "$ROOT_DIR/scripts/build-default-apps.mjs" "$STAGE_DIR/app/scripts/build-default-apps.mjs"
cp -a "$ROOT_DIR/scripts/reset-shipped-icons.mjs" "$STAGE_DIR/app/scripts/reset-shipped-icons.mjs"
cp -a "$ROOT_DIR/scripts/install-hermes-matrix-skills.sh" "$STAGE_DIR/app/scripts/install-hermes-matrix-skills.sh"
cp -a "$ROOT_DIR/scripts/configure-hermes-matrix-defaults.mjs" "$STAGE_DIR/app/scripts/configure-hermes-matrix-defaults.mjs"
cp -a "$ROOT_DIR/scripts/reconcile-agent-npm-prefix.mjs" "$STAGE_DIR/app/scripts/reconcile-agent-npm-prefix.mjs"
cp -a "$ROOT_DIR/scripts/publish-hermes-runtime.py" "$STAGE_DIR/app/scripts/publish-hermes-runtime.py"
cp -a "$ROOT_DIR/scripts/sync-matrix-agent-skills.sh" "$STAGE_DIR/app/scripts/sync-matrix-agent-skills.sh"
cp -a "$ROOT_DIR/skills" "$STAGE_DIR/app/skills"
cp -a "$ROOT_DIR/package.json" "$ROOT_DIR/pnpm-workspace.yaml" "$ROOT_DIR/pnpm-lock.yaml" "$STAGE_DIR/app/"
cp -a "$ROOT_DIR/patches" "$STAGE_DIR/app/patches"
printf '%s\n' "$TERMINAL_RUNTIME_GENERATION" > "$STAGE_DIR/app/TERMINAL_RUNTIME_GENERATION"
# Activation follows the installed app payload so the supported updater's
# app rollback atomically returns pre-activation bundles to dormant behavior.
printf '1\n' > "$STAGE_DIR/app/TERMINAL_USER_SYSTEMD_ENABLED"
if [ -f "$ROOT_DIR/.npmrc" ]; then
  cp -a "$ROOT_DIR/.npmrc" "$STAGE_DIR/app/.npmrc"
fi

# Keep the host bundle runtime-only. These directories are generated or
# build-time dependency stores; carrying them to every VPS bloats R2 artifacts
# and slows upgrades without changing runtime behavior.
rm -rf "$STAGE_DIR/app/shell/.next/cache" "$STAGE_DIR/app/shell/e2e" "$STAGE_DIR/app/shell/node_modules"
# Compiler state is local build input, never runtime or incremental release data.
# Default find traversal does not follow directory symlinks; remove links themselves.
find "$STAGE_DIR/app/packages" -name .matrix-build-cache -prune -exec rm -rf {} +
# Portable gallery starters live under app-templates, outside home/apps.
# Their dependency stores are build-only too; preserve source, lockfiles and dist.
find "$STAGE_DIR/app/home" -type d -name node_modules -prune -exec rm -rf {} +
# The QA-only fake Chat harnesses (scripts/qa/fake-harness, ENG-771) must not ship to any VPS.
if [ -e "$STAGE_DIR/app/scripts/qa" ] || grep -rqs "matrix-qa-fake-harness" "$STAGE_DIR/app/scripts" "$STAGE_DIR/bin"; then
  echo "QA-only fake harness files reached the host bundle stage; they must not ship" >&2
  exit 1
fi

# Writes release.json plus the incremental app manifest before packaging, then
# writes the bundle manifest beside the tarball.
node "$ROOT_DIR/scripts/host-bundle-release.mjs" write-release
# Bind first-upgrade repair to the final committed build metadata and exact payload.
node "$ROOT_DIR/scripts/prepare-browser-host-bootstrap.mjs" "$STAGE_DIR"
HOST_BUNDLE_INCREMENTAL_EXCLUDE_PREFIXES="${HOST_BUNDLE_INCREMENTAL_EXCLUDE_PREFIXES:-node_modules/}" \
  node "$ROOT_DIR/scripts/host-bundle-incremental-manifest.mjs" "$STAGE_DIR/app" "$STAGE_DIR/incremental-manifest.json" "$DIST_DIR/objects"
cp -a "$STAGE_DIR/incremental-manifest.json" "$DIST_DIR/incremental-manifest.json"
tar -C "$STAGE_DIR" -czf "$DIST_DIR/$BUNDLE_NAME" bin app runtime systemd user-systemd terminal-runtime release.json incremental-manifest.json funded-host-config
node "$ROOT_DIR/scripts/host-bundle-release.mjs" write-manifest

# Load the final archive's copied native/runtime closure without the build tree.
node "$ROOT_DIR/scripts/smoke-host-bundle-native.mjs" "$DIST_DIR/$BUNDLE_NAME"

printf '%s\n' "$DIST_DIR/$BUNDLE_NAME"
