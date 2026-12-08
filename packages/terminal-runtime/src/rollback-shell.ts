// hc reports the holder's child pid and launch cwd. On a VPS the live tty,
// process group and cwd come from procfs. Missing facts block the downgrade.
import { constants } from "node:fs";
import { open, readFile, readlink, realpath } from "node:fs/promises";
import { basename, dirname } from "node:path";

const SHELL = /^(?:bash|dash|sh|zsh|fish|ksh|ash)$/;

// A sleeping shell can be inside "read" or another builtin. Only its primary
// prompt can issue a receipt. Any subsequent input makes its rchar stale.
const dashReceipt = `$(if [ /proc/$$/fd/9 -ef "$MATRIX_PROMPT_FILE" ]; then
  if IFS= read -r line </proc/$$/io; then
    count=\${line#rchar: }
    printf '%s %s\\n' "$$" "$((count + \${#line} + 1))" >/proc/$$/fd/9
  fi
fi)`;

// Readline can lazily read inputrc after the first prompt. Initialize it before
// measuring input, without changing any bindings or rereading the user's config.
const bashReceipt = `if [[ ! -s /proc/$$/fd/9 ]]; then bind -v >/dev/null; fi
(if [[ /proc/$$/fd/9 -ef "$MATRIX_PROMPT_FILE" ]]; then
  IFS= read -r -d '' snapshot </proc/$$/io || :
  if [[ $snapshot =~ ^rchar:[[:space:]]([0-9]+) ]]; then
    printf '%s %s\\n' "$$" "$(( \${BASH_REMATCH[1]} + \${#snapshot} ))" >/proc/$$/fd/9
  fi
fi)`;

export function rollbackShellLaunch(receipt: string): string[] {
  return ["/bin/bash", "-c", `
shell=\${SHELL:-/bin/bash}
case "$shell" in */sh|*/dash|*/bash) ;; *) exec "$shell" -i ;; esac
MATRIX_PROMPT_FILE=$1.$$
if [ ! -e /proc/$$/fd/9 ]; then
  mask=$(umask)
  umask 077
  set -C
  if exec 9>"$MATRIX_PROMPT_FILE"; then
    export MATRIX_PROMPT_FILE
    case "$shell" in
      */bash) PROMPT_COMMAND=\${PROMPT_COMMAND:+$PROMPT_COMMAND; }$3; export PROMPT_COMMAND ;;
      *) PS1=$2\${PS1:-$ }; export PS1 ;;
    esac
  fi
  set +C
  umask "$mask"
fi
exec "$shell" -i`, "matrix-terminal-shell", receipt, dashReceipt, bashReceipt];
}

async function atPrimaryPrompt(proc: string, pid: number, directory: string): Promise<boolean> {
  const descriptor = `${proc}/fd/9`;
  const path = await readlink(descriptor);
  const owner = /^seed-[a-f0-9-]{36}\.prompt\.(\d+)$/.exec(basename(path));
  if (Number(owner?.[1]) !== pid || dirname(path) !== await realpath(directory)) return false;
  const file = await open(descriptor, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 64) return false;
    const buffer = Buffer.alloc(65);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const match = /^(\d+) (\d+)\n$/.exec(buffer.toString("ascii", 0, bytesRead));
    if (!match || Number(match[1]) !== pid) return false;
    const io = /^rchar: (\d+)\n/.exec(await readFile(`${proc}/io`, "utf8"));
    return io?.[1] === match[2];
  } finally { await file.close(); }
}

export async function inspectRollbackShell(pid: number, directory: string) {
  const proc = `/proc/${pid}`;
  const stat = async () => {
    const raw = await readFile(`${proc}/stat`, "utf8");
    const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
    // Fields 3, 5–8, 20 and 22: sleeping session leader, sole thread,
    // foreground on its own tty, and a stable process start time.
    if (fields[0] !== "S" || Number(fields[2]) !== pid || Number(fields[3]) !== pid
      || Number(fields[4]) <= 0 || Number(fields[5]) !== pid || fields[17] !== "1" || !fields[19]) {
      throw new Error("Terminal workload prevents rollback");
    }
    return fields[19];
  };
  const start = await stat();
  const [executable, cmdline, children, cwd, input] = await Promise.all([
    readlink(`${proc}/exe`), readFile(`${proc}/cmdline`, "utf8"), readFile(`${proc}/task/${pid}/children`, "utf8"),
    readlink(`${proc}/cwd`), readlink(`${proc}/fd/0`),
  ]);
  const [command, ...args] = cmdline.split("\0");
  if (!SHELL.test(basename(executable)) || !command || !SHELL.test(basename(command).replace(/^-/, ""))
    || args.some((arg) => arg && !/^(?:-[il]+|--login|--noprofile|--norc)$/.test(arg))
    || children.trim() || !/^\/dev\/pts\/[0-9]+$/.test(input)
    || !await atPrimaryPrompt(proc, pid, directory) || await stat() !== start) {
    throw new Error("Terminal workload prevents rollback");
  }
  return { cwd, processIdentity: `${pid}:${start}` };
}
