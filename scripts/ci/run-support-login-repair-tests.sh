#!/usr/bin/env bash
set -euo pipefail

# Runs every support login repair scenario with no skipping. The arguments are
# the command that enters a private mount namespace as root, for example:
#   sudo -n unshare -m      (CI)
#   unshare -Ur -m          (local, where user namespaces are allowed)
[ "$#" -gt 0 ] || { echo "usage: $0 <namespace command...>" >&2; exit 64; }
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
keys="$(mktemp -d)"
trap 'rm -rf -- "$keys"' EXIT
for name in active other; do ssh-keygen -q -t ed25519 -N '' -C matrix-support -f "$keys/$name"; done
scenarios=(managed-missing self-hosted legacy-self-hosted no-host-env no-bundled-key
  existing-login removed-after-install retry-after-failure symlinked-key
  platform-rotated platform-no-key platform-unreachable pending-stale-key
  pending-stale-key-empty-bundle pending-staged-rotation)
for scenario in "${scenarios[@]}"; do
  "$@" bash "$repo/tests/fixtures/support-login-repair-isolated.sh" "$repo/distro/customer-vps/host-bin" \
    "$keys/active.pub" "$keys/other.pub" "$scenario"
  echo "ok $scenario"
done
