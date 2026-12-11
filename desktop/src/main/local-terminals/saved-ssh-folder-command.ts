// Executed as a fixed program by Herdr machine.exec. Paths and page markers are
// positional argv, so the remote shell never parses their contents as commands.
export const SAVED_SSH_FOLDER_COMMAND = `
export LC_ALL=C
unset CDPATH
path=$1
show_hidden=$2
after=$3
expected_directory=$4
case "$path" in
  /*|*/|*//*|*\\\\*|*[[:cntrl:]]*) exit 10 ;;
esac
case "/$path/" in */./*|*/../*) exit 10 ;; esac

case "$HOME" in /*) ;; *) exit 15 ;; esac
cd -P -- "$HOME" 2>/dev/null || exit 13
root=$(/bin/pwd -P) || exit 15
[[ "$root" != / ]] || exit 15

protected() {
  case "$1/" in
    .ssh/*|.gnupg/*|.password-store/*|.netrc/*|.aws/*|.config/gcloud/*|.kube/*|.docker/config.json/*|\
    .config/matrix-node/*|.local/state/matrix-node/*|.local/share/matrix-node/*|.local/state/herdr-core/*|\
    .local/share/keyrings/*|.mozilla/*|.config/google-chrome/*|.config/chromium/*|\
    .config/BraveSoftware/*|.config/microsoft-edge/*|Library/*|matrixos/*|.git/*|*/.git/*) return 0 ;;
  esac
  [[ -n "$MATRIX_HOME" && "$root/$1/" = "$MATRIX_HOME/"* ]]
}
protected "$path" && exit 16

directory=$root
remaining=$path
while [[ -n "$remaining" ]]; do
  segment="\${remaining%%/*}"
  case "$remaining" in */*) remaining=\${remaining#*/} ;; *) remaining= ;; esac
  [[ -x . ]] || exit 13
  [[ ! -L "./$segment" ]] || exit 16
  [[ -e "./$segment" ]] || exit 11
  [[ -d "./$segment" ]] || exit 12
  cd -P -- "./$segment" 2>/dev/null || exit 13
  directory="$directory/$segment"
  [[ "$(/bin/pwd -P)" = "$directory" ]] || exit 16
done
[[ -r . && -x . ]] || exit 13

directory_identity() {
  /usr/bin/stat -c '%d:%i:%W:%Z' . 2>/dev/null || /usr/bin/stat -f '%d:%i:%B:%c' . 2>/dev/null
}
identity=$(directory_identity) || exit 15

git_fields() (
  if cd -P -- "$1/.git" 2>/dev/null && [[ "$(/bin/pwd -P)" = "$2/.git" ]] &&
      [[ -d objects && ! -L objects && -f HEAD && ! -L HEAD ]] &&
      { exec 3<HEAD; } 2>/dev/null && [[ ! -L HEAD && -f /dev/fd/3 && HEAD -ef /dev/fd/3 ]]; then
    head_value=$(/usr/bin/head -c 513 <&3 2>/dev/null)
    if [[ \${#head_value} -le 512 ]]; then
      case "$head_value" in
        'ref: refs/heads/'*)
          branch=\${head_value#ref: refs/heads/}
          case "$branch" in ''|*[[:cntrl:]]*) ;; *)
            if [[ \${#branch} -le 240 ]]; then printf '%s\\000%s\\000' 1 "$branch"; return; fi ;;
          esac ;;
        *)
          if [[ "$head_value" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then printf '1\\000\\000'; return; fi ;;
      esac
    fi
  fi
  printf '0\\000\\000'
)

scanned=0
outcome=complete
scanned_all=0
names=()
while IFS= read -r -d '' item; do
  if [[ -z "$item" ]]; then
    IFS= read -r -d '' enumerator_exit || exit 15
    [[ "$enumerator_exit" = 0 ]] || exit 13
    scanned_all=1
    break
  fi
  ((scanned += 1))
  if ((scanned > 2000)); then outcome=scan-limit; break; fi
  name=\${item#./}
  case "$name" in ''|*[[:cntrl:]\\\\]*) continue ;; esac
  [[ \${#name} -le 255 && -d "$item" && ! -L "$item" ]] || continue
  [[ "$show_hidden" = 1 || "$name" != .* ]] || continue
  protected "\${path:+$path/}$name" && continue
  names+=("$name")
done < <(/usr/bin/find -P . ! -name . -prune -print0 2>/dev/null; printf '\\000%s\\000' "$?")
[[ "$outcome" != complete || "$scanned_all" = 1 ]] || exit 15

snapshot_stream() { printf '%s\\000' "$outcome" "\${names[@]}"; }
if [[ -x /usr/bin/sha256sum ]]; then
  snapshot=$(snapshot_stream | /usr/bin/sha256sum) || exit 15
else
  snapshot=$(snapshot_stream | /usr/bin/shasum -a 256) || exit 15
fi
snapshot="$identity:\${snapshot%% *}"
[[ -z "$expected_directory" || "$snapshot" = "$expected_directory" ]] || exit 17
printf 'mx-folders-v1\\000%s\\000' "$snapshot"

emitted=0
for name in "\${names[@]}"; do
  if [[ -n "$after" ]]; then
    [[ "$name" != "$after" ]] || after=
    continue
  fi
  if ((emitted == 500)); then outcome=more; break; fi
  ((emitted += 1))
  item="./$name"
  [[ -d "$item" && ! -L "$item" ]] || exit 17
  printf '%s\\000' "$name"
  git_fields "$item" "$directory/$name"
done
[[ -z "$after" ]] || exit 14
[[ "$(/bin/pwd -P)" = "$directory" && "$(directory_identity)" = "$identity" ]] || exit 17
printf '\\000%s\\000' "$outcome"
`;
