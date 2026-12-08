// hc reports the holder's child pid and launch cwd. On a VPS the live tty,
// process group and cwd come from procfs. Missing facts block the downgrade.
import { readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";

const SHELL = /^(?:bash|dash|sh|zsh|fish|ksh|ash)$/;

export async function inspectRollbackShell(pid: number) {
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
    || children.trim() || !/^\/dev\/pts\/[0-9]+$/.test(input) || await stat() !== start) {
    throw new Error("Terminal workload prevents rollback");
  }
  return { cwd, processIdentity: `${pid}:${start}` };
}
