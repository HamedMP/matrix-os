// Main supplies the selected home-relative path as argv. Keep this a bounded,
// read-only command on the previously enrolled machine.
export const SAVED_SSH_PROJECT_COMMAND = `
export LC_ALL=C TZ=UTC
unset CDPATH
path=$1
case "$path" in
  ''|/*|*/|*//*|*\\\\*|*[[:cntrl:]]*) exit 10 ;;
esac
case "/$path/" in */./*|*/../*) exit 10 ;; esac
case "$HOME" in /*) ;; *) exit 15 ;; esac
cd -P -- "$HOME" 2>/dev/null || exit 13
root=$(/bin/pwd -P) || exit 15
[[ "$root" != / ]] || exit 15
protected() (
  shopt -s nocasematch
  case "$1/" in
    .ssh/*|.gnupg/*|.password-store/*|.netrc/*|.aws/*|.config/gcloud/*|.kube/*|.docker/config.json/*|\\
    .config/matrix-node/*|.local/state/matrix-node/*|.local/share/matrix-node/*|.local/state/herdr-core/*|\\
    .local/share/keyrings/*|.mozilla/*|.config/google-chrome/*|.config/chromium/*|\\
    .config/BraveSoftware/*|.config/microsoft-edge/*|Library/*|matrixos/*) return 0 ;;
  esac
  [[ -n "$MATRIX_HOME" && "$root/$1/" = "$MATRIX_HOME/"* ]]
)
case "$path/" in .git/*|*/.git/*) exit 16 ;; esac

walk_directory() {
  local remaining=$1 segment directory=$root
  protected "$remaining" && return 16
  cd -P -- "$root" 2>/dev/null || return 13
  while [[ -n "$remaining" ]]; do
    segment="\${remaining%%/*}"
    case "$remaining" in */*) remaining=\${remaining#*/} ;; *) remaining= ;; esac
    [[ ! -L "./$segment" ]] || return 16
    [[ -d "./$segment" ]] || return 11
    cd -P -- "./$segment" 2>/dev/null || return 13
    directory="$directory/$segment"
    [[ "$(/bin/pwd -P)" = "$directory" ]] || return 16
  done
  [[ -r . && -x . ]] || return 13
}
walk_directory "$path" || exit $?
directory=$root/$path

identity() {
  local value
  value=$(/usr/bin/stat -c '%d:%i:%w' "$1" 2>/dev/null || /usr/bin/stat -f '%d:%i:%B' "$1" 2>/dev/null) || return 1
  [[ -n "$value" && "$value" != *:- && "$value" != *:0 ]] || return 1
  printf '%s' "$value"
}
dir_id=$(identity .) || exit 15

# Metadata is read directly from verified directory handles. Git configuration,
# filters and worktree contents never enter an executable Git operation.
read_leaf() (
  local name=$1 size line
  [[ -f "$name" && ! -L "$name" ]] || return 15
  { exec 3<"$name"; } 2>/dev/null || return 13
  [[ ! -L "$name" && -f /dev/fd/3 && "$name" -ef /dev/fd/3 ]] || return 16
  size=$(/usr/bin/stat -Lc '%s' /dev/fd/3 2>/dev/null || /usr/bin/stat -L -f '%z' /dev/fd/3 2>/dev/null) || return 15
  [[ "$size" =~ ^[0-9]{1,4}$ ]] && ((size > 0 && size <= 1024)) || return 15
  # The trailing byte preserves the file's line ending and makes NUL removal detectable.
  line=$(/usr/bin/head -c 1025 <&3 && printf '.') || return 15
  ((\${#line} == size + 1)) && [[ ! -L "$name" && "$name" -ef /dev/fd/3 ]] || return 17
  line="\${line%.}"
  line="\${line%$'\\n'}"
  case "$line" in ''|*[[:cntrl:]]*) return 15 ;; esac
  printf '%s' "$line"
)

# Resolve linked worktree locators lexically before touching their components.
# Relative commondir values such as ../.. are normal inside the home.
locator() (
  local base=$1 raw=$2 candidate part
  local parts=() valid=()
  case "$raw" in
    ''|*\\\\*|*[[:cntrl:]]*) return 15 ;;
    /*) [[ "$raw" = "$root/"* ]] || return 16; candidate="\${raw#"$root/"}" ;;
    *) candidate="$base/$raw" ;;
  esac
  IFS=/ read -r -a parts <<< "$candidate"
  for part in "\${parts[@]}"; do
    case "$part" in
      ''|.) ;;
      ..) ((\${#valid[@]})) || return 16; unset "valid[$((\${#valid[@]}-1))]" ;;
      *) valid+=("$part") ;;
    esac
  done
  ((\${#valid[@]})) || return 16
  IFS=/; printf '%s' "\${valid[*]}"
)

git_proof() (
  local marker marker_id= backlink git_dir common_dir git_id common_id head branch
  [[ ! -L .git ]] || return 16
  if [[ -d .git ]]; then
    git_dir="$path/.git"
  else
    [[ -f .git ]] || return 15
    marker_id=$(identity .git) || return 15
    marker=$(read_leaf .git) || return $?
    case "$marker" in 'gitdir: '*) git_dir=$(locator "$path" "\${marker#'gitdir: '}") || return $? ;; *) return 15 ;; esac
  fi
  walk_directory "$git_dir" || return $?
  git_id=$(identity .) || return 15
  common_dir=$git_dir
  if [[ -e commondir || -L commondir ]]; then
    [[ -n "$marker_id" ]] || return 15
    marker=$(read_leaf commondir) || return $?
    common_dir=$(locator "$git_dir" "$marker") || return $?
  fi
  walk_directory "$common_dir" || return $?
  [[ -d objects && ! -L objects ]] || return 15
  common_id=$(identity .) || return 15

  walk_directory "$git_dir" || return $?
  [[ "$(identity .)" = "$git_id" ]] || return 17
  head=$(read_leaf HEAD) || return $?
  if [[ -n "$marker_id" ]]; then
    # A Git file by itself is not evidence that the linked metadata owns this worktree.
    backlink=$(read_leaf gitdir) || return $?
    backlink=$(locator "$git_dir" "$backlink") || return $?
    [[ "$backlink" = "$path/.git" ]] || return 17
    walk_directory "$path" || return $?
    [[ "$(identity .)" = "$dir_id" && -f .git && ! -L .git && "$(identity .git)" = "$marker_id" ]] || return 17
  fi
  case "$head" in
    'ref: refs/heads/'*) branch="\${head#'ref: refs/heads/'}"; [[ -n "$branch" && \${#branch} -le 255 ]] || return 15 ;;
    *) [[ "$head" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || return 15; branch=- ;;
  esac
  printf '%s\\n%s\\n%s' "$git_id" "$common_id" "$branch"
)

proof=
branch=
status=not_git
if [[ -e .git || -L .git ]]; then
  observed=$(git_proof) || exit $?
  [[ "$(git_proof)" = "$observed" ]] || exit 17
  branch="\${observed##*$'\\n'}"
  proof="\${observed%$'\\n'*}"
  [[ "$branch" != - ]] || branch=
  status=unavailable
else
  [[ ! -e .git && ! -L .git ]] || exit 17
fi
[[ "$(/bin/pwd -P)" = "$directory" && "$(identity .)" = "$dir_id" ]] || exit 17
printf '%s\\000' mx-saved-checkout-v2 "$path" "$dir_id" "$proof" "$status" "$branch"
`;
