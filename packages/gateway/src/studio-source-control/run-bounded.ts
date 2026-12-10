import { spawn } from "node:child_process";

export interface BoundedResult { code: number; stdout: string; stderr: string; truncated: boolean }
export interface BoundedLimits { timeoutMs?: number; maxBytes?: number }

const DEFAULT_TIMEOUT_MS = 15_000;
const SMALL_BYTES = 64 * 1024;

/**
 * Runs a command without a shell, killed at the timeout, with stdout capped at `maxBytes` and stderr at 64 KiB.
 * Rejects only when the command cannot start (ENOENT, abort); a non-zero exit is a result.
 */
export function runBounded(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, limits: BoundedLimits = {}): Promise<BoundedResult> {
  const maxBytes = limits.maxBytes ?? SMALL_BYTES;
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], signal: AbortSignal.timeout(limits.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (outBytes >= maxBytes) { truncated = true; child.kill("SIGTERM"); return; }
      out.push(chunk.subarray(0, maxBytes - outBytes));
      outBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errBytes < SMALL_BYTES) { err.push(chunk.subarray(0, SMALL_BYTES - errBytes)); errBytes += chunk.length; }
    });
    child.on("error", fail);
    child.on("close", (code) => done({ code: code ?? -1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), truncated }));
  });
}
