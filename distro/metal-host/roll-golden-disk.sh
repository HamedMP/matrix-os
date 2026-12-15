#!/usr/bin/env bash
# Build and qualify the currently promoted release before advertising a golden.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly script_dir
readonly state_dir="${MATRIX_GOLDEN_STATE_DIR:-/var/lib/matrix-hostd}"
readonly lock_dir="${MATRIX_GOLDEN_LOCK_DIR:-/run/lock}"
readonly channel="${MATRIX_GOLDEN_CHANNEL:-stable}"
readonly origin="${MATRIX_GOLDEN_RELEASE_ORIGIN:-https://app.matrix-os.com}"
readonly active="$state_dir/active-golden.json"

case "$channel" in stable|beta|canary|dev) ;; *) echo 'Invalid golden release channel' >&2; exit 1 ;; esac
[[ "$origin" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?$ ]] || { echo 'Invalid golden release origin' >&2; exit 1; }

exec 9>"$lock_dir/matrix-golden-roll.lock"
flock --nonblock 9 || exit 0

read_release() {
  curl --fail --silent --show-error --proto '=https' --connect-timeout 5 --max-time 20 --max-filesize 32768 \
    "$origin/system-bundles/channels/$channel.json" |
    python3 -I -c '
import json, re, sys
release = json.load(sys.stdin)
version, sha = release.get("version"), release.get("sha256")
if (not isinstance(version, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,47}", version)
        or not isinstance(sha, str) or not re.fullmatch(r"[a-f0-9]{64}", sha) or sha == "0" * 64):
    sys.exit("Invalid golden release metadata")
print(version, sha)'
}

release="$(read_release)"
read -r version sha <<<"$release"
if [ -f "$active" ] && python3 -I - "$active" "$version" "$sha" <<'PY'
import json, sys
try:
    with open(sys.argv[1]) as source:
        ready = json.load(source)
    sys.exit(0 if ready == {"version": sys.argv[2], "sha256": sys.argv[3]} else 1)
except (OSError, ValueError):
    sys.exit(1)
PY
then
  exit 0
fi

bash "$script_dir/build-golden-disk.sh" "$version" \
  --bundle-url "$origin/system-bundles/$version/matrix-host-bundle.tar.gz" --bundle-sha256 "$sha"
python3 -I - "$state_dir/golden/$version.json" "$version" "$sha" <<'PY'
import json, sys
path, version, sha = sys.argv[1:]
with open(path) as source:
    built = json.load(source)
if (built.get("version") != version or built.get("lv") != f"vmvg/golden-{version}"
        or built.get("bundleSha256") != sha):
    sys.exit("Built golden identity differs from the release")
PY
bash "$script_dir/smoke-host.sh" --golden "$version" --cycles 1

current="$(read_release)"
if [ "$current" != "$release" ]; then
  echo 'Golden candidate superseded during qualification'
  exit 0
fi
pending="$(mktemp -- "$state_dir/.active-golden.XXXXXX")"
trap 'rm -f -- "$pending"' EXIT
printf '{"version":"%s","sha256":"%s"}\n' "$version" "$sha" >"$pending"
mv -f -- "$pending" "$active"
printf 'Activated smoke-qualified golden %s\n' "$version"
