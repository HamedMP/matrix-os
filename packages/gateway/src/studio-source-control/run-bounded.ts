import { spawn } from "node:child_process";

export interface BoundedResult<Stdout = string> { code: number; stdout: Stdout; stderr: string; truncated: boolean }
export interface BoundedLimits { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal }

const DEFAULT_TIMEOUT_MS = 15_000;
const SMALL_BYTES = 64 * 1024;

/**
 * Runs a command without a shell, killed at the timeout, with stdout capped at `maxBytes` and stderr at 64 KiB.
 * Rejects only when the command cannot start (ENOENT, abort); a non-zero exit is a result.
 */
export function runBounded(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, limits: BoundedLimits & { rawStdout: true }): Promise<BoundedResult<Buffer>>;
export function runBounded(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, limits?: BoundedLimits): Promise<BoundedResult>;
export function runBounded(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, limits: BoundedLimits & { rawStdout?: boolean } = {}): Promise<BoundedResult<string | Buffer>> {
  const maxBytes = limits.maxBytes ?? SMALL_BYTES;
  const timeout = AbortSignal.timeout(limits.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = limits.signal ? AbortSignal.any([limits.signal, timeout]) : timeout;
  return new Promise((done, fail) => {
    signal.throwIfAborted();
    const killSignal = limits.rawStdout ? "SIGKILL" : "SIGTERM";
    const child = spawn(command, args, {
      cwd, env, stdio: ["ignore", "pipe", "pipe"], signal, killSignal,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let failure: Error | undefined;
    child.stdout.on("data", (chunk: Buffer) => {
      const remaining = maxBytes - outBytes;
      if (remaining > 0) {
        out.push(chunk.subarray(0, remaining));
        outBytes += Math.min(remaining, chunk.length);
      }
      if (chunk.length > remaining && !truncated) {
        truncated = true;
        child.kill(killSignal);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errBytes < SMALL_BYTES) { err.push(chunk.subarray(0, SMALL_BYTES - errBytes)); errBytes += chunk.length; }
    });
    child.on("error", (error) => {
      // Byte readers keep pinned descriptors alive until the Git process exits.
      if (limits.rawStdout) failure = error;
      else fail(error);
    });
    child.on("close", (code) => {
      if (failure) { fail(failure); return; }
      const stdout = Buffer.concat(out);
      done({ code: code ?? -1, stdout: limits.rawStdout ? stdout : stdout.toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), truncated });
    });
  });
}
