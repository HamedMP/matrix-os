#!/usr/bin/env bash
# Requires a Linux user service manager and Zellij. All services and data are private test fixtures.
set -euo pipefail
repo="$(git rev-parse --show-toplevel)"
fixture="$(mktemp -d)"
unit="matrix-test-drain-${fixture##*.}.service"
keeper="matrix-test-terminal-${fixture##*.}.service"
unitfile="$repo/distro/customer-vps/systemd/matrix-gateway.service"
cleanup() {
  touch "$fixture/finish"
  systemctl --user stop "$unit" "$keeper" 2>/dev/null || true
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
runtime_id="rt_$(tr -d '-' < /proc/sys/kernel/random/uuid)"
generation="gen_$(sha256sum "$(command -v zellij)" | cut -d' ' -f1)"
generation_dir="$fixture/runtime/generations/$generation"
mkdir -p "$fixture/system/terminal-runtimes" "$generation_dir" "$fixture/sockets"
cp "$(command -v zellij)" "$generation_dir/zellij"
cp "$repo/distro/customer-vps/host-bin/matrix-terminal-user-keeper.mjs" "$generation_dir/"
cat > "$fixture/terminal.sh" <<'TERMINAL'
#!/bin/sh
echo $$ > terminal-start
while [ ! -e after-update ]; do sleep 0.1; done
echo $$ > terminal-after-update
exec sleep 60
TERMINAL
cat > "$fixture/layout.kdl" <<LAYOUT
layout {
  pane command="/bin/sh" {
    args "$fixture/terminal.sh"
    cwd "$fixture"
  }
}
LAYOUT
cat > "$fixture/system/terminal-runtimes/$runtime_id.json" <<DESCRIPTOR
{"version":1,"runtimeId":"$runtime_id","sessionName":"matrix-$runtime_id","scope":"terminal","kind":"shell","displayName":"Update fixture","cwd":"$fixture","layoutPath":"$fixture/layout.kdl","generation":"$generation","createdAt":"2026-01-01T00:00:00Z"}
DESCRIPTOR
systemd-run --user --collect --unit "$keeper" --working-directory="$fixture" \
  --property="$(rg '^KillMode=' "$repo/distro/customer-vps/systemd-user/matrix-zellij@.service")" \
  --setenv="MATRIX_HOME=$fixture" --setenv="MATRIX_TERMINAL_RUNTIME_ROOT=$fixture/runtime" \
  --setenv="ZELLIJ_SOCKET_DIR=$fixture/sockets" --setenv="XDG_CACHE_HOME=$fixture/cache" \
  "$(command -v node)" "$generation_dir/matrix-terminal-user-keeper.mjs" "$runtime_id"
wait_file terminal-start

start_gateway() {
  systemd-run --user --collect --unit "$unit" --working-directory="$repo" \
  --property="$(rg '^KillMode=' "$unitfile")" --property="$(rg '^TimeoutStopSec=' "$unitfile")" \
  "$(command -v node)" --import=tsx "$repo/tests/deploy/customer-vps/fixtures/gateway-drain.mjs" "$fixture"
}
start_gateway
wait_file started
if [[ ${1:-restart} == bundle ]]; then
  # Exercise the updater's stop ordering. Map its service calls exclusively to this fixture.
  source <(sed -n '/^stop_runtime_services() {$/,/^}$/p' "$repo/distro/customer-vps/host-bin/matrix-sync-agent")
  sudo() {
    case "$*" in
      'systemctl stop matrix-gateway') systemctl --user stop "$unit" ;;
      'systemctl stop matrix-shell') return 0 ;;
      'systemctl show --property=ActiveState --value matrix-gateway') systemctl --user show --property=ActiveState --value "$unit" ;;
      'systemctl show --property=ActiveState --value matrix-shell') echo inactive ;;
      'systemctl cat '*) return 1 ;;
      *) echo "Unexpected updater command: $*" >&2; return 1 ;;
    esac
  }
  log() { echo "$*" >&2; }
  stop_runtime_services &
  stop_pid=$!
  wait_file draining
  touch "$fixture/finish"
  wait "$stop_pid"
  start_gateway
else
  systemctl --user restart --no-block "$unit"
  wait_file draining
  touch "$fixture/finish"
fi
wait_file replacement
touch "$fixture/after-update"
wait_file terminal-after-update
cmp "$fixture/terminal-start" "$fixture/terminal-after-update"
cmp "$fixture/started" "$fixture/finished"
test "$(cat "$fixture/draining")" != "$(cat "$fixture/replacement")"
echo 'Gateway process replaced. The same turn process finished after SIGTERM and the same terminal program produced output after replacement.'
