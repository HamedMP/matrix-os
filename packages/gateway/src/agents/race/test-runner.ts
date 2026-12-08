import { spawn } from "node:child_process";
import { parseTestOutput, type TestCounts } from "./test-parsers.js";

/** Spec 2782 Security: test runner rules. */
export const TEST_TIMEOUT_MS = 15 * 60_000;
export const TEST_OUTPUT_MAX_BYTES = 1024 * 1024;
const MAX_ARGS = 32;
const MAX_ARG_CHARS = 512;
/** Shell operators are not interpreted, so a command that needs them is refused rather than run wrong. */
const SHELL_OPERATORS = /(&&|\|\||[|;<>`]|\$\(|\$\{)/;

/** Splits a stored test command into argv (quotes respected, no shell). Null when it is not a plain command. */
export function parseTestCommand(command: string): string[] | null {
  const argv: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let started = false;
  for (const char of command.trim()) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === "'" || char === '"') { quote = char; started = true; continue; }
    if (/\s/.test(char)) {
      if (started) { argv.push(current); current = ""; started = false; }
      continue;
    }
    current += char;
    started = true;
  }
  if (quote) return null;
  if (started) argv.push(current);
  if (argv.length === 0 || argv.length > MAX_ARGS || argv.some((arg) => arg.length > MAX_ARG_CHARS || SHELL_OPERATORS.test(arg))) return null;
  return argv;
}

export interface TestRunResult {
  exitCode: number | null;
  counts: TestCounts | null;
  timedOut: boolean;
  /** The captured output (at most 1 MiB), for readers that want more than the counts. */
  output: string;
}

/**
 * Runs argv in the worktree with an allowlisted environment (no gateway secrets),
 * a 15 min timeout and a 1 MiB output cap; the whole process group is killed on
 * timeout, cancel or shutdown.
 */
export function runTests(options: {
  argv: readonly string[];
  cwd: string;
  home: string;
  path?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<TestRunResult> {
  if (options.signal?.aborted) return Promise.resolve({ exitCode: null, counts: null, timedOut: false, output: "" });
  return new Promise((resolve) => {
    const env = {
      PATH: options.path ?? process.env.PATH ?? "/usr/bin:/bin",
      HOME: options.home,
      LANG: "C.UTF-8",
      CI: "1",
      NODE_ENV: "test",
    };
    const child = spawn(options.argv[0]!, options.argv.slice(1), { cwd: options.cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let timedOut = false;
    let settled = false;
    const collect = (chunk: Buffer) => {
      if (bytes >= TEST_OUTPUT_MAX_BYTES) return;
      const room = TEST_OUTPUT_MAX_BYTES - bytes;
      chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      bytes += Math.min(chunk.length, room);
    };
    const killGroup = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") console.warn("[agents] test process kill failed:", (error as NodeJS.ErrnoException).code ?? "unknown_error");
      }
    };
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      killGroup();
      const output = Buffer.concat(chunks).toString("utf8");
      resolve({ exitCode, counts: parseTestOutput(output), timedOut, output });
    };
    const timer = setTimeout(() => { timedOut = true; finish(null); }, options.timeoutMs ?? TEST_TIMEOUT_MS);
    const onAbort = () => finish(null);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.on("error", (error) => {
      console.warn("[agents] test command failed to start:", (error as NodeJS.ErrnoException).code ?? error.name);
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}
