// Main supplies the selected home-relative path as argv. Keep this a bounded,
// read-only command on the previously enrolled machine.
export const SAVED_SSH_PROJECT_COMMAND = `
export LC_ALL=C TZ=UTC
unset CDPATH
set -o pipefail
path=$1
case "$path" in
  ''|/*|*/|*//*|*\\\\*|*[[:cntrl:]]*) exit 10 ;;
esac
case "/$path/" in */./*|*/../*) exit 10 ;; esac
case "$HOME" in /*) ;; *) exit 15 ;; esac
cd -P -- "$HOME" 2>/dev/null || exit 13
root=$(/bin/pwd -P) || exit 15
[[ "$root" != / ]] || exit 15
case "$path/" in
  .ssh/*|.gnupg/*|.password-store/*|.netrc/*|.aws/*|.config/gcloud/*|.kube/*|.docker/config.json/*|\\
  .config/matrix-node/*|.local/state/matrix-node/*|.local/share/matrix-node/*|.local/state/herdr-core/*|\\
  .local/share/keyrings/*|.mozilla/*|.config/google-chrome/*|.config/chromium/*|\\
  .config/BraveSoftware/*|.config/microsoft-edge/*|Library/*|matrixos/*|.git/*|*/.git/*) exit 16 ;;
esac
[[ -z "$MATRIX_HOME" || "$root/$path/" != "$MATRIX_HOME/"* ]] || exit 16

directory=$root
remaining=$path
while [[ -n "$remaining" ]]; do
  segment="\${remaining%%/*}"
  case "$remaining" in */*) remaining=\${remaining#*/} ;; *) remaining= ;; esac
  [[ ! -L "./$segment" ]] || exit 16
  [[ -d "./$segment" ]] || exit 11
  cd -P -- "./$segment" 2>/dev/null || exit 13
  directory="$directory/$segment"
  [[ "$(/bin/pwd -P)" = "$directory" ]] || exit 16
done
[[ -r . && -x . ]] || exit 13

identity() {
  local value
  value=$(/usr/bin/stat -c '%d:%i:%w' "$1" 2>/dev/null || /usr/bin/stat -f '%d:%i:%B' "$1" 2>/dev/null) || return 1
  [[ -n "$value" && "$value" != *:- && "$value" != *:0 ]] || return 1
  printf '%s' "$value"
}
dir_id=$(identity .) || exit 15

git_read() {
  /usr/bin/env -i PATH=/usr/bin:/bin HOME="$root" LC_ALL=C GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \\
    GIT_TERMINAL_PROMPT=0 GIT_NO_LAZY_FETCH=1 GIT_CEILING_DIRECTORIES="$root" \\
    /usr/bin/git --no-optional-locks -c core.fsmonitor=false -c core.hooksPath=/dev/null "$@" 2>/dev/null
}
git_proof() {
  local facts top metadata common physical
  facts=$(git_read rev-parse --path-format=absolute --show-toplevel --absolute-git-dir --git-common-dir) || return 1
  {
    IFS= read -r top && IFS= read -r metadata && IFS= read -r common || return 1
    if IFS= read -r physical; then return 1; fi
  } <<< "$facts"
  [[ "$top" = "$directory" && "$metadata" = "$root/"* && "$common" = "$root/"* ]] || return 1
  for physical in "$metadata" "$common"; do
    [[ "$(cd -P -- "$physical" 2>/dev/null && /bin/pwd -P)" = "$physical" ]] || return 1
    identity "$physical" || return 1
    printf '\\n'
  done
}

proof=
branch=
ahead=
behind=
status=not_git
if [[ -e .git || -L .git ]]; then
  [[ ! -L .git ]] || exit 16
  proof=$(git_proof) || exit 15
  status=unavailable
  if lines=$(git_read -c core.quotepath=true status --porcelain=v2 --branch --ignore-submodules=all | /usr/bin/head -c 131073) && ((\${#lines} <= 131072)); then
    status=clean
    while IFS= read -r line; do
      case "$line" in
        '# branch.head (detached)'|'# branch.head (unknown)') ;;
        '# branch.head '*) branch="\${line#'# branch.head '}" ;;
        '# branch.ab '*)
          if [[ "$line" =~ ^'# branch.ab +'([0-9]+)' -'([0-9]+)$ ]]; then
            ahead=\${BASH_REMATCH[1]}
            behind=\${BASH_REMATCH[2]}
          fi ;;
        ''|'# '*) ;;
        *) status=dirty ;;
      esac
    done <<< "$lines"
  fi
  [[ ! -L .git && "$(git_proof)" = "$proof" ]] || exit 17
else
  [[ ! -e .git && ! -L .git ]] || exit 17
fi
[[ "$(/bin/pwd -P)" = "$directory" && "$(identity .)" = "$dir_id" ]] || exit 17
printf '%s\\000' mx-saved-checkout-v1 "$path" "$dir_id" "$proof" "$status" "$branch" "$ahead" "$behind"
`;
