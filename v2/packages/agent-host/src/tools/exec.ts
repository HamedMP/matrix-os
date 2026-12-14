import { execFile } from "node:child_process";

export type ExecResult = { readonly stdout: string; readonly ok: boolean; readonly overflow: boolean };

export function exec(
  command: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly timeoutMs?: number; readonly maxBuffer?: number },
) {
  return new Promise<ExecResult>((resolve) => {
    const child = execFile(
      command,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? 5000,
        killSignal: "SIGKILL",
        maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
      },
      (error, stdout) => {
        const overflow = !!error && "code" in error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        resolve({ stdout, ok: !error, overflow });
      },
    );
    child.stdin?.end();
  });
}

export const git = (cwd: string, args: readonly string[], maxBuffer?: number) =>
  exec("git", ["-c", "core.quotePath=false", ...args], { cwd, timeoutMs: 8000, ...(maxBuffer ? { maxBuffer } : {}) });
