#!/usr/bin/env bash
set -euo pipefail

if [ -f /opt/matrix/env/postgres.env ]; then
  # shellcheck disable=SC1091
  source /opt/matrix/env/postgres.env
fi

if [ "${1:-}" = --upgrade-stream ]; then
  export PGPASSWORD="${POSTGRES_PASSWORD:?postgres password missing}" PGCONNECT_TIMEOUT=5
  exec pg_dump --host=127.0.0.1 --username="${POSTGRES_USER:-matrix}" --dbname="${POSTGRES_DB:-matrix}" \
    --format=custom --no-owner --no-acl
fi

if [ "${MATRIX_FREE_UPGRADE_STAGED:-}" = true ] && [ ! -f /opt/matrix/free-upgrade-promoted ]; then
  exit 0
fi

# Keep the paid backup pointer until both local restore steps have finished.
if [ "${MATRIX_PAID_FREE_RESTORE:-}" = true ] && {
  [ ! -f /opt/matrix/restore-complete ] ||
    [ ! -f /var/lib/matrix/db/paid-home-restored ]
}; then
  exit 0
fi

snapshot_dir="/var/lib/matrix/db/snapshots"
mkdir -p "$snapshot_dir"

runtime_slot="${MATRIX_RUNTIME_SLOT:-primary}"
case "$runtime_slot" in
  ""|[!a-z0-9]*|*[^a-z0-9-]*|*-) echo "matrix-db-backup: invalid runtime slot" >&2; exit 1 ;;
esac

ts="$(date -u +%Y-%m-%dT%H%MZ)"
snapshot_name="${ts}.dump"
snapshot_path="${snapshot_dir}/${snapshot_name}"
if [ "$runtime_slot" = "primary" ]; then
  snapshot_key="system/db/snapshots/${snapshot_name}"
else
  snapshot_key="system/runtime-slots/${runtime_slot}/db/snapshots/${snapshot_name}"
fi

export PGPASSWORD="${POSTGRES_PASSWORD:?postgres password missing}"

if ! timeout 300 pg_dump \
  --host=127.0.0.1 \
  --username="${POSTGRES_USER:-matrix}" \
  --dbname="${POSTGRES_DB:-matrix}" \
  --format=custom \
  --file="$snapshot_path"; then
  rm -f "$snapshot_path"
  echo "matrix-db-backup: dump failed" >&2
  exit 1
fi

if [ ! -s "$snapshot_path" ]; then
  rm -f "$snapshot_path"
  echo "matrix-db-backup: empty snapshot" >&2
  exit 1
fi

/opt/matrix/bin/matrixctl r2 put "$snapshot_path" "$snapshot_key"
/opt/matrix/bin/matrixctl r2 put-latest "$snapshot_key"

find "$snapshot_dir" -maxdepth 1 -type f -name '*.dump' -printf '%T@ %p\n' \
  | sort -rn \
  | awk 'NR>24 {print $2}' \
  | xargs -r rm -f
