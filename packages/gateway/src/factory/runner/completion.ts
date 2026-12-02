/**
 * Stage completion (spec 2730 "Runner" 4, "Robustness"). A stage completes
 * only when the agent runs `matrix-factory done` and `result.json` validates
 * against the role's `output`. While waiting the monitor watches the tab:
 *
 * - idle for 20 s without `done` → a short continuation nudge, up to `maxTurns`,
 *   then `invalid_output`;
 * - no screen change for `stallMinutes` while working → interrupt and `stalled`
 *   (retryable);
 * - the stage time budget passes → interrupt and `budget_exceeded`;
 * - the tab ends without `done` → `invalid_output`.
 *
 * An open question (`matrix-factory ask`) pauses nudges and stall detection.
 */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import type { TerminalRef } from "@matrix-os/contracts";
import {
  CommitsResultSchema, RespondResultSchema, boundedText, utf8Bytes, type FactoryErrorCode,
} from "@matrix-os/contracts/factory";
import { RESULT_FILE, STAGE_RESULT_MAX_BYTES, type StageOutput } from "./stage-inputs.js";
import type { FactoryTerminalPort } from "./terminal-port.js";

export const IDLE_NUDGE_AFTER_MS = 20_000;
const POLL_MS = 2_000;
export const NUDGE_TEXT = "The factory is still waiting for this stage. Finish the work in the contract, write result.json and run matrix-factory done. If you are blocked, run matrix-factory ask.";

/** The review stage's own `result.json`: a verdict; findings come from the round file. */
export const ReviewVerdictSchema = z.strictObject({ summary: boundedText(4000, 1) });

export type ResultCheck = { ok: true; value: unknown } | { ok: false; problems: string[] };

function problemsFrom(error: z.ZodError): string[] {
  return error.issues.slice(0, 20).map((issue) => {
    const path = issue.path.map(String).join(".") || "(root)";
    return `${path}: ${issue.code}`.slice(0, 300);
  });
}

/** Validate a stage's `result.json` (≤ 32 KiB, a regular file, schema per output). Problems are fixed strings, never file content. */
export async function readStageResult(stageDir: string, output: StageOutput): Promise<ResultCheck> {
  const path = join(stageDir, RESULT_FILE);
  // An implement result gains branch, head, diff and PR fields later: keep room for them under the relay's result limit.
  const [maxBytes, tooBig] = output === "commits" ? [STAGE_RESULT_MAX_BYTES - 1024, `${RESULT_FILE} is over 31 KiB`] : [STAGE_RESULT_MAX_BYTES, `${RESULT_FILE} is over 32 KiB`];
  let text: string;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) return { ok: false, problems: [`${RESULT_FILE} must be a regular file`] };
    if (info.size > maxBytes) return { ok: false, problems: [tooBig] };
    text = await readFile(path, "utf8");
  } catch (error: unknown) {
    if ((error as { code?: unknown }).code === "ENOENT") return { ok: false, problems: [`${RESULT_FILE} is missing`] };
    throw error;
  }
  if (utf8Bytes(text) > maxBytes) return { ok: false, problems: [tooBig] };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return { ok: false, problems: [`${RESULT_FILE} is not valid JSON`] };
    throw error;
  }
  const schema = output === "commits" ? CommitsResultSchema : output === "findings" ? ReviewVerdictSchema : RespondResultSchema;
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problems: problemsFrom(parsed.error) };
}

export type StageOutcome =
  | { kind: "done"; result: unknown }
  | { kind: "failed"; code: FactoryErrorCode; retryable: boolean };

export interface StageMonitor {
  /** Resolves when the stage is done or failed. */
  readonly outcome: Promise<StageOutcome>;
  /** `matrix-factory done` accepted a result. */
  complete(result: unknown): void;
  /** End the watch from outside (cancel, budget from usage). */
  fail(code: FactoryErrorCode, retryable?: boolean): void;
  /** An open question pauses nudges and stall detection. */
  setWaiting(waiting: boolean): void;
  /** Called on every poll where the agent is idle (deliver queued messages). */
  onIdle(listener: () => void): void;
  stop(): void;
}

export interface StageMonitorOptions {
  terminal: Pick<FactoryTerminalPort, "status" | "screen" | "send" | "interrupt">;
  ref: TerminalRef;
  maxTurns: number;
  stallMinutes: number;
  maxStageMinutes: number;
  /** When the stage started (epoch ms, on `now`'s clock); defaults to now. */
  startedAt?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  log?: (message: string) => void;
}

export function startStageMonitor(options: StageMonitorOptions): StageMonitor {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.(); }));
  const pollMs = options.pollMs ?? POLL_MS;
  const log = options.log ?? ((message: string) => console.warn(`[factory-runner] ${message}`));
  const startedAt = options.startedAt ?? now();
  let settled: StageOutcome | null = null;
  let resolveOutcome!: (outcome: StageOutcome) => void;
  const outcome = new Promise<StageOutcome>((resolve) => { resolveOutcome = resolve; });
  let waiting = false;
  let stopped = false;
  let nudges = 0;
  let idleSince: number | null = null;
  let lastScreen: string | null = null;
  let lastOutputAt = now();
  const idleListeners: Array<() => void> = [];

  const settle = (value: StageOutcome) => {
    if (settled) return;
    settled = value;
    resolveOutcome(value);
  };

  async function interruptQuietly(): Promise<void> {
    try {
      await options.terminal.interrupt(options.ref);
    } catch (error: unknown) {
      log(`interrupt failed: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }

  async function tick(): Promise<void> { // the deadline holds even while the terminal keeps failing
    if (now() - startedAt >= options.maxStageMinutes * 60_000) {
      await interruptQuietly();
      return settle({ kind: "failed", code: "budget_exceeded", retryable: false });
    }
    const status = await options.terminal.status(options.ref);
    if (settled) return;
    if (status === "exited") return settle({ kind: "failed", code: "invalid_output", retryable: false });
    const screen = await options.terminal.screen(options.ref);
    if (screen !== lastScreen) {
      lastScreen = screen;
      lastOutputAt = now();
    }
    if (waiting) {
      idleSince = null;
      lastOutputAt = now();
      return;
    }
    if (status === "working") {
      idleSince = null;
      if (now() - lastOutputAt >= options.stallMinutes * 60_000) {
        await interruptQuietly();
        return settle({ kind: "failed", code: "stalled", retryable: true });
      }
      return;
    }
    if (status === "idle" || status === "done") {
      for (const listener of idleListeners) listener();
      idleSince ??= now();
      if (now() - idleSince < IDLE_NUDGE_AFTER_MS) return;
      if (nudges >= options.maxTurns) return settle({ kind: "failed", code: "invalid_output", retryable: false });
      nudges += 1;
      idleSince = null;
      lastOutputAt = now();
      await options.terminal.send(options.ref, NUDGE_TEXT).catch((error: unknown) => {
        log(`nudge failed: ${error instanceof Error ? error.name : "unknown"}`);
      });
      return;
    }
    // blocked, error or no report: stall detection by output still applies.
    idleSince = null;
    if (now() - lastOutputAt >= options.stallMinutes * 60_000) {
      await interruptQuietly();
      settle({ kind: "failed", code: "stalled", retryable: true });
    }
  }

  void (async () => {
    while (!settled && !stopped) {
      try {
        await tick();
      } catch (error: unknown) {
        // A busy terminal runtime is not a verdict on the agent; look again next poll.
        log(`stage watch failed: ${error instanceof Error ? error.name : "unknown"}`);
      }
      if (settled || stopped) break;
      await sleep(pollMs);
    }
  })();

  return {
    outcome,
    complete: (result) => settle({ kind: "done", result }),
    fail: (code, retryable = false) => settle({ kind: "failed", code, retryable }),
    setWaiting: (value) => { waiting = value; },
    onIdle: (listener) => { idleListeners.push(listener); },
    stop: () => {
      // Shutdown: the tab keeps running and the next runner start reattaches it.
      stopped = true;
      settle({ kind: "failed", code: "runner_restarted", retryable: true });
    },
  };
}
