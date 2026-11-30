/**
 * The checks stage (spec 2730 "Stage engine" 3, "Runner" 5): run the owner's
 * `command` from the factory file, exactly as written, in the run's worktree,
 * with the stage time budget. Output is kept as a 64 KiB tail; a shorter tail
 * goes into the stage result (results are ≤ 32 KiB) for the next implement's
 * `prior.json`. The command never contains card, ticket or comment text.
 */
import { spawn } from "node:child_process";
import { FACTORY_LIMITS, utf8Bytes } from "@matrix-os/contracts/factory";
import { checksChildEnv } from "./child-env.js";

/** The tail carried in the stage result, leaving room for the rest of the result. */
export const CHECKS_RESULT_TAIL_BYTES = 24 * 1024;

export interface ChecksRun {
  exitCode: number | null;
  timedOut: boolean;
  /** The last ≤ 64 KiB of combined stdout and stderr. */
  tail: string;
  durationMs: number;
}

/** Keep only the last `max` bytes of a stream. */
export function createTail(max: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  return {
    push(chunk: Buffer) {
      chunks.push(chunk);
      size += chunk.length;
      while (size > max && chunks.length > 1) size -= chunks.shift()!.length;
      if (size > max) {
        chunks[0] = chunks[0]!.subarray(size - max);
        size = max;
      }
    },
    text(): string {
      return Buffer.concat(chunks).toString("utf8").replace(/^�+/, "");
    },
  };
}

export function tailBytes(text: string, max: number): string {
  const buffer = Buffer.from(text, "utf8");
  return buffer.length <= max ? text : buffer.subarray(buffer.length - max).toString("utf8").replace(/^�+/, "");
}

/** A tail whose JSON string form stays within `max` bytes (escapes can double the size). */
export function jsonTailBytes(text: string, max: number): string {
  let tail = tailBytes(text, max);
  for (let json = utf8Bytes(JSON.stringify(tail)); json > max && tail; json = utf8Bytes(JSON.stringify(tail))) {
    const raw = utf8Bytes(tail);
    tail = tailBytes(tail, Math.min(raw - 1, Math.floor((raw * max) / json)));
  }
  return tail;
}

export function runChecksCommand(input: {
  command: string;
  cwd: string;
  timeoutMs: number;
  env?: Record<string, string>;
  /** The environment the allowlist is taken from (defaults to the gateway's). */
  parentEnv?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<ChecksRun> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tail = createTail(FACTORY_LIMITS.checkOutputTailBytes);
    // Its own process group, so a timeout ends everything the command started.
    const child = spawn("sh", ["-lc", input.command], {
      cwd: input.cwd,
      // Agent-written code runs here: never hand it the gateway's platform credentials.
      env: checksChildEnv(input.parentEnv ?? process.env, input.env),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let timedOut = false;
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch (error: unknown) {
        if ((error as { code?: unknown }).code !== "ESRCH") console.warn("[factory-runner] checks kill failed");
      }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, input.timeoutMs);
    const onAbort = () => kill();
    input.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => tail.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => tail.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode: code, timedOut, tail: tail.text(), durationMs: Date.now() - started });
    });
  });
}
