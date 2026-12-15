#!/usr/bin/env bash
# CLAUDE.md Mandatory Pattern Scanner
#
# Runs mechanical sweeps against source files to catch recurring defect
# patterns documented in CLAUDE.md § Mandatory Code Patterns.
#
# Exit codes:
#   0 — no violations found
#   1 — violations found (details on stdout)
#   2 — script error
#
# Usage:
#   ./scripts/review/check-patterns.sh              # scan all packages
#   ./scripts/review/check-patterns.sh --diff main   # scan only files changed vs main
#   ./scripts/review/check-patterns.sh --strict       # treat warnings as errors
#   ./scripts/review/check-patterns.sh --diff origin/main --pr  # also enforce PR size
#
# Section 9 runs scripts/review/check-added-patterns.mjs, which applies
# repo-wide rules to added lines only: against --diff <base>...HEAD, or with
# no --diff against merge-base(origin/main) plus uncommitted and untracked work.

set -euo pipefail

RED='\033[0;31m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
RESET='\033[0m'

SCAN_PATHS="packages shell"
DIFF_BASE=""
STRICT=false
PR_MODE=false
NO_RG_FILES=false
VIOLATIONS=0
WARNINGS=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --diff)  DIFF_BASE="$2"; shift 2 ;;
    --strict) STRICT=true; shift ;;
    --pr) PR_MODE=true; shift ;;
    --help)
      echo "Usage: $0 [--diff <base-branch>] [--pr] [--strict]"
      echo "  --diff <branch>  Only scan files changed vs <branch>"
      echo "  --pr             Enforce the PR size limit over the --diff range (always on without --diff)"
      echo "  --strict         Treat warnings as errors"
      exit 0 ;;
    *) echo "Unknown option: $1"; exit 2 ;;
  esac
done

if ! command -v rg &>/dev/null; then
  echo "Error: ripgrep (rg) is required. Install via: brew install ripgrep" >&2
  exit 2
fi

# Build file list
if [[ -n "$DIFF_BASE" ]]; then
  if ! git rev-parse --verify "$DIFF_BASE" &>/dev/null; then
    echo "Error: diff base '$DIFF_BASE' not found. Run 'git fetch' first." >&2
    exit 2
  fi
  FILES=$(git diff --name-only --diff-filter=ACMR "$DIFF_BASE"...HEAD -- $SCAN_PATHS | grep -E '\.(ts|tsx)$' || true)
  FILE_ARGS="$FILES"
  SCAN_MODE="changed files vs $DIFF_BASE"
  if [[ -z "$FILES" ]]; then
    NO_RG_FILES=true
    SCAN_MODE="added lines vs $DIFF_BASE (no TypeScript files changed under $SCAN_PATHS)"
  fi
else
  FILE_ARGS=""
  SCAN_MODE="all files in: $SCAN_PATHS"
fi

header() {
  echo ""
  echo -e "${BOLD}${CYAN}── $1 ──${RESET}"
}

violation() {
  echo -e "  ${RED}VIOLATION${RESET} $1"
  VIOLATIONS=$((VIOLATIONS + 1))
}

warning() {
  echo -e "  ${YELLOW}WARNING${RESET} $1"
  WARNINGS=$((WARNINGS + 1))
}

rg_scan() {
  local pattern="$1"
  shift
  if $NO_RG_FILES; then
    return
  fi
  if [[ -n "$FILE_ARGS" ]]; then
    local filtered_files
    filtered_files=$(echo "$FILE_ARGS" | grep -Ev '(\.test\.ts|\.spec\.ts)$|/node_modules/|/dist/' || true)
    if [[ -z "$filtered_files" ]]; then
      return
    fi
    echo "$filtered_files" | xargs rg --with-filename -n "$pattern" "$@" 2>/dev/null || true
  else
    rg -n "$pattern" "$@" $SCAN_PATHS 2>/dev/null || true
  fi
}

echo -e "${BOLD}CLAUDE.md Pattern Scanner${RESET}"
echo "Scanning: $SCAN_MODE"
echo ""

# ═══════════════════════════════════════════════════════════════
# PASS 1: Mechanical CLAUDE.md sweeps (Category 3 from review)
# ═══════════════════════════════════════════════════════════════

header "1. Error Handling — bare/empty catch blocks"

ADDED_PATTERNS="$(dirname "${BASH_SOURCE[0]}")/check-added-patterns.mjs"
# Drop hits carrying a valid `pattern-allow swallowed-error` marker; the
# added-line checks apply the same exception rule.
allow_swallowed_errors() {
  if [[ -z "$1" ]]; then
    return
  fi
  printf '%s\n' "$1" | node "$ADDED_PATTERNS" --filter-exceptions swallowed-error || {
    echo "Error: swallowed-error exception filter failed" >&2
    exit 2
  }
}

MATCHES=$(rg_scan 'catch\s*\{' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
MATCHES=$(allow_swallowed_errors "$MATCHES")
if [[ -n "$MATCHES" ]]; then
  violation "Bare catch {} blocks (CLAUDE.md: every catch must check error type)"
  printf '%s\n' "$MATCHES" | head -20 || true
fi

MATCHES=$(rg_scan '\.catch\(\s*\(\s*\)\s*=>' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
MATCHES=$(allow_swallowed_errors "$MATCHES")
if [[ -n "$MATCHES" ]]; then
  violation "Empty .catch(() => ...) — error param ignored (CLAUDE.md: no bare catch)"
  printf '%s\n' "$MATCHES" | head -20 || true
fi

MATCHES=$(rg_scan '\.catch\(\s*\(\s*_\w*\s*\)\s*=>' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
if [[ -n "$MATCHES" ]]; then
  warning "Catch with explicitly unused param (_err) — verify error is logged"
  printf '%s\n' "$MATCHES" | head -10 || true
fi

header "2. External Calls — fetch() without AbortSignal.timeout"

# Matches inside template literals are usually documentation (agent
# prompts, iframe-injected bridge scripts, etc.) rather than runtime
# code paths on the gateway. Skip them by tracking backtick parity from
# the file start through the match line: an odd count means the match
# sits inside an unclosed template literal. Escaped backticks (`\``) are
# stripped before counting.
is_in_template_literal() {
  local file="$1" target_line="$2"
  awk -v target="$target_line" '
    NR > target { exit }
    {
      line = $0
      gsub(/\\`/, "", line)
      n = gsub(/`/, "&", line)
      count += n
    }
    END { exit (count % 2 == 0 ? 1 : 0) }
  ' "$file"
}

MATCHES=$(rg_scan 'fetch\(' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
if [[ -n "$MATCHES" ]]; then
  # Check a short source window for each fetch call so multiline options
  # objects with `signal:` on a later line are recognized correctly.
  MISSING_SIGNAL=""
  while IFS= read -r line; do
    file=$(echo "$line" | cut -d: -f1)
    line_no=$(echo "$line" | cut -d: -f2)
    # Documentation strings inside template literals aren't real fetch calls.
    if is_in_template_literal "$file" "$line_no"; then
      continue
    fi
    window_end=$((line_no + 12))
    call_window=$(sed -n "${line_no},${window_end}p" "$file" 2>/dev/null || true)
    # Avoid a producer pipe: grep -q can exit before echo finishes writing,
    # causing SIGPIPE to turn a successful match into failure with pipefail.
    if ! grep -Eq 'signal[[:space:]]*:' <<< "$call_window"; then
      MISSING_SIGNAL+="$line"$'\n'
    fi
  done <<< "$MATCHES"
  if [[ -n "$MISSING_SIGNAL" ]]; then
    violation "fetch() without signal: (CLAUDE.md: every fetch MUST have AbortSignal.timeout)"
    printf '%s\n' "$MISSING_SIGNAL" | head -20 || true
  fi
fi

header "3. Input Validation — missing bodyLimit on mutating endpoints"

MATCHES=$(rg_scan 'c\.req\.(json|text|blob|arrayBuffer)\(' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
if [[ -n "$MATCHES" ]]; then
  warning "Body consumption calls — verify bodyLimit middleware is applied to each route"
  printf '%s\n' "$MATCHES" | head -20 || true
fi

header "4. Resource Management — unbounded in-memory structures"

MATCHES=$(rg_scan 'new (Map|Set)\(' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
if [[ -n "$MATCHES" ]]; then
  warning "Map/Set creation — verify each has a size cap and eviction policy"
  printf '%s\n' "$MATCHES" | head -20 || true
fi

MATCHES=$(rg_scan 'buffer \+=' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
if [[ -n "$MATCHES" ]]; then
  warning "Buffer concatenation — verify bounded with a size cap"
  printf '%s\n' "$MATCHES" | head -10 || true
fi

header "5. Resource Management — writeFileSync/appendFileSync in handlers"

MATCHES=$(rg_scan '(writeFileSync|appendFileSync)' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
SYNC_IO_ALLOWLIST='packages/kernel/src/(audit|boot|build-pipeline|identity|memory|onboarding|usage)\.ts|packages/gateway/src/(app-fork|app-ops|app-upload|conversation-summary|conversations|cron/store|logger|postgres-manager|security/outbound-queue|session-store|social-connectors/index|storage-tracker|voice/call-store|voice/usage)\.ts'
if [[ -n "$MATCHES" ]]; then
  MATCHES=$(printf '%s\n' "$MATCHES" | grep -Ev "$SYNC_IO_ALLOWLIST" || true)
fi
if [[ -n "$MATCHES" ]]; then
  violation "Sync file I/O (CLAUDE.md: banned in request handlers, use fs/promises)"
  printf '%s\n' "$MATCHES" | head -10 || true
fi

# ═══════════════════════════════════════════════════════════════
# PASS 2: Trust-boundary sweep (Category 2 from review)
# ═══════════════════════════════════════════════════════════════

header "6. Trust Boundaries — path operations on external input"

MATCHES=$(rg_scan '(join|resolve|realpath|rename|unlink)\(' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
if [[ -n "$MATCHES" ]]; then
  warning "Path operations — verify input is validated via resolveWithinPrefix or equivalent"
  printf '%s\n' "$MATCHES" | head -30 || true
fi

header "7. Trust Boundaries — headers and identifiers from external sources"

MATCHES=$(rg_scan '(X-Forwarded-For|X-Peer-Id|X-Real-Ip|peerId|userId)' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**' -i)
if [[ -n "$MATCHES" ]]; then
  warning "External headers/identifiers — verify validated before use in keys, paths, or SQL"
  printf '%s\n' "$MATCHES" | head -20 || true
fi

header "8. Auth Boundaries — legacy request principal resolver"

MATCHES=$(rg_scan 'getUserIdFromContext\s*\(' --glob '*.ts' --glob '!**/*.test.ts' --glob '!**/*.spec.ts' --glob '!**/node_modules/**' --glob '!**/dist/**')
if [[ -n "$MATCHES" ]]; then
  MATCHES=$(printf '%s\n' "$MATCHES" | grep -Ev '^packages/gateway/src/auth\.ts:' || true)
fi
if [[ -n "$MATCHES" ]]; then
  violation "Legacy getUserIdFromContext() used outside auth compatibility wrapper; use request-principal helpers"
  printf '%s\n' "$MATCHES" | head -20 || true
fi

header "10. Blackboard blocks — colour literals (theme tokens only)"

# Spec 2797: blocks read theme tokens only, so an owner's theme always applies.
MATCHES=$(rg_scan '(["'"'"'`])#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})["'"'"'`]|:\s*#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b' --glob 'packages/blocks/src/**/*.{ts,tsx}' --glob '!packages/blocks/src/lint/**' --glob '!**/node_modules/**')
# rg skips --glob for files named on its command line (diff scans), so filter by path here too.
MATCHES=$(printf '%s\n' "$MATCHES" | grep -E '^packages/blocks/src/' | grep -Ev '^packages/blocks/src/lint/' || true)
if [[ -n "$MATCHES" ]]; then
  violation "Colour literal in packages/blocks; use a theme token such as var(--ac)"
  printf '%s\n' "$MATCHES" | head -20 || true
fi

# ═══════════════════════════════════════════════════════════════
# PASS 3: Repo-wide rules on added lines (scripts/review/check-added-patterns.mjs)
# ═══════════════════════════════════════════════════════════════

header "9. Added lines — repo-wide rules (swallowed errors, large files, PR size)"

ADDED_ARGS=()
if [[ -n "$DIFF_BASE" ]]; then
  ADDED_ARGS+=(--base "$DIFF_BASE")
fi
# CI push ranges can span several merged PRs, so size is checked per PR only.
if $PR_MODE || [[ -z "$DIFF_BASE" ]]; then
  ADDED_ARGS+=(--pr-size)
fi
ADDED_STATUS=0
ADDED_OUTPUT=$(node "$ADDED_PATTERNS" ${ADDED_ARGS[@]+"${ADDED_ARGS[@]}"}) || ADDED_STATUS=$?
if [[ $ADDED_STATUS -gt 1 ]]; then
  echo "Error: added-line checks failed to run (exit $ADDED_STATUS)" >&2
  exit 2
fi
printf '%s\n' "$ADDED_OUTPUT" | grep -v '^added-line summary:' || true
ADDED_SUMMARY=$(printf '%s\n' "$ADDED_OUTPUT" | sed -n 's/^added-line summary: \([0-9]*\) violation(s), \([0-9]*\) warning(s)$/\1 \2/p')
if [[ -n "$ADDED_SUMMARY" ]]; then
  VIOLATIONS=$((VIOLATIONS + ${ADDED_SUMMARY% *}))
  WARNINGS=$((WARNINGS + ${ADDED_SUMMARY#* }))
fi

# ═══════════════════════════════════════════════════════════════
# Summary
# ═══════════════════════════════════════════════════════════════

echo ""
echo -e "${BOLD}════════════════════════════════════════${RESET}"
if [[ $VIOLATIONS -gt 0 ]]; then
  echo -e "${RED}${BOLD}FAIL${RESET}: $VIOLATIONS violation(s), $WARNINGS warning(s)"
  if $STRICT; then
    exit 1
  else
    exit 1
  fi
elif [[ $WARNINGS -gt 0 ]]; then
  echo -e "${YELLOW}${BOLD}WARN${RESET}: $WARNINGS warning(s), 0 violations"
  if $STRICT; then
    echo "(--strict mode: treating warnings as errors)"
    exit 1
  fi
  exit 0
else
  echo -e "${CYAN}${BOLD}PASS${RESET}: no violations or warnings"
  exit 0
fi
