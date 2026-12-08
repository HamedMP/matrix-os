#!/usr/bin/env bash
# Check every formal model under specs/*/models/ (Studio v2 quality bar §9).
#   *.tla with a sibling <name>.cfg  -> TLC must finish with no error
#   *.als                            -> every `check` must be UNSAT (no counterexample),
#                                       every `run` must be SAT (not vacuous)
# Usage: scripts/formal/check-models.sh [specs/<dir> ...]   (default: all specs)
# FORMAL_ALLOW_EMPTY=1 prints SKIP instead of failing when no model file is found at all.
# A .tla with no <name>.cfg / <name>-*.cfg fails, unless its first line is
# "\* check-models: helper" (a module only EXTENDed by other models; text before ---- MODULE is ignored by TLA+).
# Needs Java 17+. Jars are downloaded once, pinned by sha256, into ~/.cache/matrix-os-tla.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cache="${XDG_CACHE_HOME:-$HOME/.cache}/matrix-os-tla"
tlc="$cache/tla2tools-1.7.4.jar"
tlc_sha=936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88
tlc_url=https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
alloy="$cache/alloy-6.2.0.jar"
alloy_sha=6b8c1cb5bc93bedfc7c61435c4e1ab6e688a242dc702a394628d9a9801edb78d
alloy_url=https://github.com/AlloyTools/org.alloytools.alloy/releases/download/v6.2.0/org.alloytools.alloy.dist.jar

command -v java >/dev/null || { echo "Java 17+ is required" >&2; exit 2; }
fetch() { # path sha url
  if [ ! -f "$1" ] || [ "$(sha256sum "$1" | cut -d' ' -f1)" != "$2" ]; then
    mkdir -p "$cache"
    local tmp; tmp="$(mktemp "$1.XXXXXX")"
    if ! curl -fsSL --max-time 180 -o "$tmp" "$3"; then rm -f "$tmp"; echo "download failed for $3" >&2; exit 2; fi
    [ "$(sha256sum "$tmp" | cut -d' ' -f1)" = "$2" ] || { rm -f "$tmp"; echo "checksum mismatch for $3" >&2; exit 2; }
    mv -f "$tmp" "$1"
  fi
}

roots=("$@"); [ ${#roots[@]} -eq 0 ] && roots=("$repo/specs")
out="$(mktemp -d)"; trap 'rm -rf "$out"' EXIT
for root in "${roots[@]}"; do [ -e "$root" ] || { echo "FAIL  no such path: $root" >&2; exit 2; }; done
# A failed search must fail the run, never look like "no models".
find "${roots[@]}" -path '*/models/*' \( -name '*.tla' -o -name '*.als' \) > "$out/found" || { echo "FAIL  model search failed" >&2; exit 2; }
mapfile -t tla < <(grep '\.tla$' "$out/found" | sort)
mapfile -t als < <(grep '\.als$' "$out/found" | sort)
checked=0; failed=0

for m in "${tla[@]}"; do
  cfgs=()
  for cfg in "${m%.tla}.cfg" "${m%.tla}"-*.cfg; do [ -f "$cfg" ] && cfgs+=("$cfg"); done
  if [ ${#cfgs[@]} -eq 0 ]; then
    if head -n 1 "$m" | grep -q 'check-models: helper'; then echo "SKIP  TLC   ${m#$repo/} (helper module)"; continue; fi
    failed=$((failed+1)); checked=$((checked+1))
    echo "FAIL  TLC   ${m#$repo/}: no ${m##*/}-matching .cfg (add <name>.cfg, or mark a helper module on line 1)"
    continue
  fi
  for cfg in "${cfgs[@]}"; do
    fetch "$tlc" "$tlc_sha" "$tlc_url"
    log="$out/$(basename "$cfg").log"
    rc=0
    ( cd "$(dirname "$m")" && java -XX:+UseParallelGC -cp "$tlc" tlc2.TLC -workers 2 \
        -config "$(basename "$cfg")" -metadir "$out/states-$(basename "$cfg")" "$(basename "$m")" ) > "$log" 2>&1 || rc=$?
    checked=$((checked+1))
    if [ "$rc" -eq 0 ] && grep -q "Model checking completed. No error has been found." "$log"; then
      echo "PASS  TLC   ${m#$repo/} [$(basename "$cfg")] ($(grep -o '[0-9]* distinct states found' "$log" | tail -1))"
    else
      failed=$((failed+1)); echo "FAIL  TLC   ${m#$repo/} [$(basename "$cfg")]"; tail -40 "$log"
    fi
  done
done

for m in "${als[@]}"; do
  fetch "$alloy" "$alloy_sha" "$alloy_url"
  log="$out/$(basename "$m").log"
  rc=0
  java -jar "$alloy" exec --output "$out/alloy-$(basename "$m")" --type text "$m" > "$log" 2>&1 || rc=$?
  # One result line per command, e.g. "00. check NoNonMentionRows   0   UNSAT".
  bad="$(awk '
    /^[[:space:]]*[0-9]+\.[[:space:]]+(check|run)[[:space:]]/ {
      n++; kind=$2; res=$NF
      if (kind=="check" && res!="UNSAT") print "counterexample: " $0
      if (kind=="run"   && res!="SAT")   print "vacuous run: " $0
    }
    END { if (n==0) print "no command results parsed" }' "$log")"
  [ "$rc" -eq 0 ] || bad="${bad:+$bad
}alloy exited with status $rc"
  checked=$((checked+1))
  if [ -z "$bad" ]; then echo "PASS  Alloy ${m#$repo/}"
  else failed=$((failed+1)); echo "FAIL  Alloy ${m#$repo/}"; echo "$bad"; tail -40 "$log"; fi
done

if [ "$checked" -eq 0 ]; then
  if [ "${FORMAL_ALLOW_EMPTY:-0}" = "1" ]; then echo "SKIP  no models found under ${roots[*]}"; exit 0; fi
  echo "FAIL  no models found under ${roots[*]}" >&2; exit 1
fi
echo "$checked model run(s), $failed failed"
[ "$failed" -eq 0 ]
