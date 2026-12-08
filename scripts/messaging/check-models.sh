#!/usr/bin/env bash
# Model-check the WS-13 Alloy models (spec 2795 quality bar 9).
# Needs Java 17+ and a pinned Alloy 6 jar: ALLOY_JAR=/path/alloy.jar ALLOY_JAR_SHA256=<hex>.
# Fails if an assertion has a counterexample or a non-vacuity run has no instance.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
: "${ALLOY_JAR:?set ALLOY_JAR to a pinned Alloy 6 dist jar}"
: "${ALLOY_JAR_SHA256:?set ALLOY_JAR_SHA256 to the jar's expected sha256}"
echo "${ALLOY_JAR_SHA256}  ${ALLOY_JAR}" | sha256sum --check --status || { echo "alloy jar sha256 mismatch" >&2; exit 1; }
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
for model in "$here"/specs/2795-messaging-v2/models/*.als; do
  echo "== $model"
  java -jar "$ALLOY_JAR" exec --output "$out" --type text "$model" | tee "$out/log.txt"
  # check commands must be UNSAT (no counterexample); run commands must be SAT (non-vacuous).
  if grep -Eiq "check .*(SAT|counterexample)" "$out/log.txt" && ! grep -Eiq "check .*UNSAT" "$out/log.txt"; then
    echo "counterexample found in $model" >&2; exit 1
  fi
  if grep -Eiq "run .*UNSAT" "$out/log.txt"; then echo "vacuous run in $model" >&2; exit 1; fi
done
