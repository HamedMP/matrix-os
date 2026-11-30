#!/usr/bin/env bash
set -euo pipefail

if [ -f /opt/matrix/env/postgres.env ]; then
  # shellcheck disable=SC1091
  source /opt/matrix/env/postgres.env
fi

if [ "${1:-}" = --upgrade-stream ]; then
  [[ "${MATRIX_FREE_UPGRADE_STAGED:-}" = true && ! -e /opt/matrix/free-upgrade-promoted ]]
  db="${POSTGRES_DB:-matrix}"
  [[ $db =~ ^[a-zA-Z0-9_]+$ && $db != postgres && $db != template0 && $db != template1 ]]
  export PGPASSWORD="${POSTGRES_PASSWORD:?postgres password missing}" PGCONNECT_TIMEOUT=5
  connection=(--host=127.0.0.1 --username="${POSTGRES_USER:-matrix}")
  # The staged database has no authority. Recreate it so objects removed from
  # the source between warm and final dumps cannot survive the final restore.
  psql "${connection[@]}" --dbname=postgres -X -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS \"$db\" WITH (FORCE)" -c "CREATE DATABASE \"$db\" TEMPLATE template0" >/dev/null
  exec pg_restore "${connection[@]}" --dbname="$db" --single-transaction --exit-on-error --no-owner --no-acl
fi

restore_flag="/opt/matrix/restore-complete"
latest_file="/var/lib/matrix/db/latest"
snapshot_path="/var/lib/matrix/db/latest.dump"
get_started_seed="/opt/matrix/bin/matrix-get-started-seed"
runtime_slot="${MATRIX_RUNTIME_SLOT:-primary}"
case "$runtime_slot" in
  ""|[!a-z0-9]*|*[^a-z0-9-]*|*-) echo "matrix-restore: invalid runtime slot" >&2; exit 1 ;;
esac
if [ "$runtime_slot" = "primary" ]; then
  latest_pointer_key="system/db/latest"
  snapshot_key_pattern="system/db/snapshots/*.dump"
else
  latest_pointer_key="system/runtime-slots/${runtime_slot}/db/latest"
  snapshot_key_pattern="system/runtime-slots/${runtime_slot}/db/snapshots/*.dump"
fi

if [ -L "$restore_flag" ] || { [ -e "$restore_flag" ] && [ ! -f "$restore_flag" ]; }; then
  echo "matrix-restore: invalid restore completion marker" >&2
  exit 1
fi
if [ -f "$restore_flag" ]; then
  echo "matrix-restore: local restore already completed"
  exit 0
fi

mkdir -p /home/matrix/home /home/matrix/projects /var/lib/matrix/db

seed_get_started() {
  # Spec 635: only a brand-new owner on the primary runtime is offered the Get
  # started wizard. Seeding is best effort and never blocks the restore gate.
  if [ "$runtime_slot" = "primary" ] && [ "${MATRIX_GET_STARTED_ENABLED:-}" = "true" ]; then
    "$get_started_seed" /home/matrix/home || echo "matrix-restore: get started seed skipped" >&2
  fi
}

mark_restore_complete() {
  local incoming=""
  cleanup_restore_marker() {
    if [ -n "$incoming" ]; then
      rm -f -- "$incoming"
    fi
  }
  trap cleanup_restore_marker EXIT
  trap 'cleanup_restore_marker; exit 1' HUP INT TERM
  incoming="$(mktemp "${restore_flag}.incoming.XXXXXX")" || {
    echo "matrix-restore: failed to create restore completion marker" >&2
    exit 1
  }
  chmod 0644 "$incoming"
  if ! mv -Tf -- "$incoming" "$restore_flag"; then
    rm -f -- "$incoming"
    echo "matrix-restore: failed to commit restore completion marker" >&2
    exit 1
  fi
  incoming=""
  trap - EXIT HUP INT TERM
}

check_r2_exists() {
  local key="$1"
  local label="$2"
  local status
  if /opt/matrix/bin/matrixctl r2 exists "$key"; then
    return 0
  else
    status="$?"
  fi
  if [ "$status" -eq 44 ]; then
    return 44
  fi
  echo "matrix-restore: failed to check ${label}" >&2
  exit 1
}

if [ "${MATRIX_FREE_UPGRADE_STAGED:-}" = true ] && [ ! -f /opt/matrix/free-upgrade-promoted ]; then
  mark_restore_complete
  exit 0
fi

vps_meta_status=44
latest_pointer_status=0
if [ "$runtime_slot" = "primary" ]; then
  vps_meta_status=0
  check_r2_exists system/vps-meta.json "VPS metadata" || vps_meta_status="$?"
fi
check_r2_exists "$latest_pointer_key" "latest snapshot pointer" || latest_pointer_status="$?"

if [ "${MATRIX_PAID_FREE_RESTORE:-}" = true ] && [ "$latest_pointer_status" -eq 44 ]; then
  echo "matrix-restore: paid backup unavailable" >&2
  exit 1
fi

if [ "$vps_meta_status" -eq 44 ] && [ "$latest_pointer_status" -eq 44 ]; then
  # First installation: neither registration metadata nor a backup exists.
  seed_get_started
  mark_restore_complete
  exit 0
fi
if [ "$vps_meta_status" -eq 0 ] && [ "$latest_pointer_status" -eq 44 ]; then
  # A registered host may reboot before its first scheduled backup. Its local
  # Postgres volume remains authoritative until the first pointer is written.
  mark_restore_complete
  exit 0
fi

if ! /opt/matrix/bin/matrixctl r2 get "$latest_pointer_key" "$latest_file"; then
  echo "matrix-restore: failed to fetch latest pointer" >&2
  exit 1
fi

snapshot_key="$(tr -d '\r\n' < "$latest_file")"
case "$snapshot_key" in
  $snapshot_key_pattern) ;;
  *)
    echo "matrix-restore: invalid latest pointer" >&2
    exit 1
    ;;
esac

if ! /opt/matrix/bin/matrixctl r2 get "$snapshot_key" "$snapshot_path"; then
  echo "matrix-restore: failed to fetch snapshot" >&2
  exit 1
fi

if [ ! -s "$snapshot_path" ]; then
  echo "matrix-restore: empty snapshot" >&2
  exit 1
fi

export PGPASSWORD="${POSTGRES_PASSWORD:?postgres password missing}"

echo "matrix-restore: waiting for postgres..."
for _ in $(seq 1 30); do
  if pg_isready --host=127.0.0.1 --username="${POSTGRES_USER:-matrix}" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
if ! pg_isready --host=127.0.0.1 --username="${POSTGRES_USER:-matrix}" >/dev/null 2>&1; then
  echo "matrix-restore: postgres did not become ready" >&2
  exit 1
fi

if ! timeout 300 pg_restore \
  --host=127.0.0.1 \
  --username="${POSTGRES_USER:-matrix}" \
  --dbname="${POSTGRES_DB:-matrix}" \
  --clean \
  --if-exists \
  "$snapshot_path"; then
  echo "matrix-restore: database restore failed" >&2
  exit 1
fi

mark_restore_complete
