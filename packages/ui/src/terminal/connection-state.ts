// E7 (spec 2772): what a terminal shows when its core or computer is unreachable.
// Coyote time: nothing changes for 800 ms; then "reconnecting" (output dims);
// after 5 s "offline" with Retry. Re-attach backs off 250 ms → 5 s, and every
// 30 s once offline. Tabs stay open with their last frame.
export const RECONNECTING_AFTER_MS = 800;
export const OFFLINE_AFTER_MS = 5_000;
const BACKOFF_START_MS = 250;
const BACKOFF_MAX_MS = 5_000;
const OFFLINE_RETRY_MS = 30_000;

export type TerminalConnectionPhase = "live" | "grace" | "reconnecting" | "offline";

export interface TerminalConnectionView {
  phase: TerminalConnectionPhase;
  /** Dim the last frame (reconnecting and offline). */
  dimmed: boolean;
  /** When output last arrived, for "Last update <hh:mm>". */
  lastOutputAt: number | null;
}

/** Re-attach delay for the n-th attempt (0-based) and how long the line has been down. */
export function reattachDelay(attempt: number, downForMs: number): number {
  if (downForMs >= OFFLINE_AFTER_MS) return OFFLINE_RETRY_MS;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** Math.max(0, attempt));
}

export function connectionPhase(downSince: number | null, now: number): TerminalConnectionPhase {
  if (downSince === null) return "live";
  const down = now - downSince;
  if (down < RECONNECTING_AFTER_MS) return "grace";
  return down < OFFLINE_AFTER_MS ? "reconnecting" : "offline";
}

export function connectionView(downSince: number | null, lastOutputAt: number | null, now: number): TerminalConnectionView {
  const phase = connectionPhase(downSince, now);
  return { phase, dimmed: phase === "reconnecting" || phase === "offline", lastOutputAt };
}

/**
 * Keys typed while detached (UX "Coyote time"): held up to 64 KB and sent on
 * re-attach only within the 5 s offline threshold; past it they are dropped
 * with a count, so delayed input never lands in a changed context.
 */
export const HELD_INPUT_MAX_BYTES = 64 * 1024;

export function createHeldInput(now: () => number = Date.now) {
  let chunks: string[] = [];
  let bytes = 0;
  let firstAt: number | null = null;
  let overflowed = 0;
  const encoder = new TextEncoder();
  return {
    hold(data: string): boolean {
      const size = encoder.encode(data).byteLength;
      if (bytes + size > HELD_INPUT_MAX_BYTES) { overflowed += 1; return false; }
      chunks.push(data);
      bytes += size;
      firstAt ??= now();
      return true;
    },
    get pending(): string { return chunks.join(""); },
    /** On re-attach: what to send, or how many keystrokes were dropped. */
    release(): { send: string } | { dropped: number } | null {
      if (chunks.length === 0 && overflowed === 0) return null;
      const late = firstAt !== null && now() - firstAt > OFFLINE_AFTER_MS;
      const result = late || overflowed > 0
        ? { dropped: chunks.join("").length + overflowed }
        : { send: chunks.join("") };
      chunks = []; bytes = 0; firstAt = null; overflowed = 0;
      return result;
    },
  };
}
