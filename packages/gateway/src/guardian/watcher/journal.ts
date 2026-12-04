import type { ChildProcess, SpawnOptions } from "node:child_process";
import { normalizeUnit } from "./rules.js";

/** One log line as the rules see it. */
export interface WatcherLine {
  unit: string;
  message: string;
  at: number;
}

/** Lines longer than this are truncated before parsing; the rest is discarded unread. */
export const MAX_LINE_BYTES = 16 * 1024;

const WATCHED_UNITS = ["matrix-gateway", "matrix-shell", "matrix-sync-agent", "matrix-code"] as const;

export const JOURNAL_ARGS: readonly string[] = [
  "-f", "-o", "json", "--since", "now",
  ...WATCHED_UNITS.flatMap((unit) => ["-u", `${unit}.service`]),
];

const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;
/** A child that ran this long resets the backoff. */
const HEALTHY_RUN_MS = 60_000;

export interface LineSplitter {
  push(chunk: Buffer | string): void;
  pendingBytes(): number;
}

/** Splits a byte stream into lines, holding at most MAX_LINE_BYTES of an unfinished line. */
export function createLineSplitter(onLine: (line: string) => void, maxBytes = MAX_LINE_BYTES): LineSplitter {
  let pending = "";
  let discarding = false;
  return {
    push(chunk) {
      let text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      while (text.length > 0) {
        const newline = text.indexOf("\n");
        const piece = newline === -1 ? text : text.slice(0, newline);
        text = newline === -1 ? "" : text.slice(newline + 1);
        if (!discarding) {
          pending += piece;
          if (pending.length >= maxBytes) {
            pending = pending.slice(0, maxBytes);
            discarding = true;
          }
        }
        if (newline !== -1) {
          onLine(pending);
          pending = "";
          discarding = false;
        }
      }
    },
    pendingBytes: () => pending.length,
  };
}

/** journald JSON export record to a watched line, or null. */
export function parseJournalLine(raw: string): WatcherLine | null {
  let record: unknown;
  try {
    record = JSON.parse(raw);
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  if (!record || typeof record !== "object") return null;
  const fields = record as Record<string, unknown>;
  // Non-UTF-8 messages arrive as byte arrays; they cannot match a rule.
  if (typeof fields.MESSAGE !== "string") return null;
  const candidates = [fields.UNIT, fields._SYSTEMD_UNIT];
  const unit = candidates.map((value) => (typeof value === "string" ? normalizeUnit(value) : null)).find(Boolean);
  if (!unit) return null;
  const micros = typeof fields.__REALTIME_TIMESTAMP === "string" ? Number(fields.__REALTIME_TIMESTAMP) : Number.NaN;
  const at = Number.isFinite(micros) && micros > 0 ? Math.floor(micros / 1000) : Date.now();
  return { unit, message: fields.MESSAGE, at };
}

type JournalChild = Pick<ChildProcess, "kill" | "on"> & { stdout: NodeJS.ReadableStream | null };

export interface JournalFollowerOptions {
  spawn: (command: string, args: readonly string[], options: SpawnOptions) => JournalChild;
  onLine: (line: WatcherLine) => void;
  log: (message: string) => void;
  now?: () => number;
}

/** Runs `journalctl -f` and restarts it with exponential backoff whenever it exits. */
export function startJournalFollower(options: JournalFollowerOptions): { stop(): void } {
  const now = options.now ?? Date.now;
  let child: JournalChild | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let backoff = BACKOFF_START_MS;
  let stopped = false;

  const start = () => {
    timer = null;
    if (stopped) return;
    const startedAt = now();
    const splitter = createLineSplitter((raw) => {
      const line = parseJournalLine(raw);
      if (line) options.onLine(line);
    });
    let current: JournalChild;
    try {
      current = options.spawn("journalctl", JOURNAL_ARGS, { stdio: ["ignore", "pipe", "ignore"] });
    } catch (err: unknown) {
      options.log(`journalctl spawn failed: ${err instanceof Error ? err.name : "UnknownError"}`);
      schedule(startedAt);
      return;
    }
    child = current;
    current.stdout?.on("data", (chunk: Buffer | string) => splitter.push(chunk));
    let exited = false;
    const onEnd = (reason: string) => {
      if (exited) return;
      exited = true;
      if (child === current) child = null;
      if (stopped) return;
      options.log(`journalctl ended (${reason}); restarting`);
      schedule(startedAt);
    };
    current.on("exit", (code: number | null) => onEnd(`exit ${code ?? "signal"}`));
    current.on("error", (err: Error) => onEnd(err.name));
  };

  const schedule = (startedAt: number) => {
    if (now() - startedAt >= HEALTHY_RUN_MS) backoff = BACKOFF_START_MS;
    const delay = backoff;
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    timer = setTimeout(start, delay);
    timer.unref?.();
  };

  start();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      child?.kill("SIGTERM");
      child = null;
    },
  };
}
