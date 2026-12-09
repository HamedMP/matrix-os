#!/usr/bin/env bash
# Requires a real Linux user service manager. Exercises only a new transient unit.
set -euo pipefail
repo="$(git rev-parse --show-toplevel)"
fixture="$(mktemp -d)"
unit="matrix-test-drain-${fixture##*.}.service"
unitfile="$repo/distro/customer-vps/systemd/matrix-gateway.service"
cleanup() {
  touch "$fixture/finish"
  systemctl --user stop "$unit" 2>/dev/null || true
  rm -rf -- "$fixture"
}
trap cleanup EXIT
mkdir "$fixture/system"
echo '{"kernel":{"anthropicApiKey":"local-test-provider"}}' > "$fixture/system/config.json"
wait_file() {
  for _ in $(seq 1 200); do
    if test -s "$fixture/$1"; then return 0; fi
    sleep 0.1
  done
  echo "Timed out waiting for $1" >&2
  return 1
}
systemd-run --user --collect --unit "$unit" --working-directory="$repo" \
  --property="$(rg '^KillMode=' "$unitfile")" --property="$(rg '^TimeoutStopSec=' "$unitfile")" \
  "$(command -v node)" --import=tsx "$repo/tests/deploy/customer-vps/fixtures/gateway-drain.mjs" "$fixture"
wait_file started
systemctl --user restart --no-block "$unit"
wait_file draining
touch "$fixture/finish"
wait_file replacement
cmp "$fixture/started" "$fixture/finished"
test "$(cat "$fixture/draining")" != "$(cat "$fixture/replacement")"
echo 'Gateway process replaced. The same turn process finished after SIGTERM.'
