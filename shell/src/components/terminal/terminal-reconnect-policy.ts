/**
 * When a terminal pane may open another /ws/terminal/tab socket after the last one closed.
 *
 * - Retries back off exponentially with equal jitter: attempt n waits between half and all of
 *   min(cap, base * 2^n), so the first retry lands in 250-500 ms and later ones never exceed the cap.
 * - A socket that stayed open for `healthyMs` resets the backoff; a quick open-then-close does not.
 * - A definitive refusal (policy/auth/forbidden/not found, or an error frame naming one) stops retries.
 * - `authorization_failed` is ambiguous: older gateways also send it when the runtime stream is gone (WS-1), so it
 *   backs off like a transient close and stops only after AMBIGUOUS_STOP_AFTER in a row without a healthy socket.
 * - While the page is hidden nothing reconnects; the pane resumes when the page is shown.
 * - While a retry is scheduled, stopped or waiting for the page, `mayConnect()` is false, so no other
 *   path (viewport measurement, focus) can open a socket ahead of the backoff.
 */

/** WebSocket close codes that mean "the same request will be refused again". */
const DEFINITIVE_CLOSE_CODES: ReadonlySet<number> = new Set([
  1002, // protocol error
  1003, // unsupported data
  1007, // invalid payload
  1008, // policy violation (gateway: unauthorized, lease expired; see LEGACY_1008_TRANSIENT_ERROR_CODES)
]);

/** Gateway error-frame codes sent just before it closes a terminal socket for good. */
const DEFINITIVE_SERVER_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_request",
  "session_not_found",
]);

/** Error frames that may be a real denial or an infrastructure failure, depending on the gateway's age. */
const AMBIGUOUS_SERVER_ERROR_CODES: ReadonlySet<string> = new Set(["authorization_failed"]);
export const AMBIGUOUS_STOP_AFTER = 3;

/**
 * Runtime failures an older gateway announced before closing with 1008 (herdr/ws.ts `fail()`); WS-1's close-code
 * candidate sends these as 1013 instead. Only a legacy 1008 is softened: a 44xx close stays definitive.
 */
const LEGACY_1008_TRANSIENT_ERROR_CODES: ReadonlySet<string> = new Set(["unavailable", "attach_failed", "capacity"]);

export type TerminalCloseClass = "definitive" | "ambiguous" | "transient";

export function classifyTerminalClose(closeCode: number | undefined, serverErrorCode?: string | null): TerminalCloseClass {
  if (serverErrorCode && DEFINITIVE_SERVER_ERROR_CODES.has(serverErrorCode)) return "definitive";
  if (serverErrorCode && AMBIGUOUS_SERVER_ERROR_CODES.has(serverErrorCode)) return "ambiguous";
  if (closeCode === undefined) return "transient";
  if (closeCode === 1008 && serverErrorCode && LEGACY_1008_TRANSIENT_ERROR_CODES.has(serverErrorCode)) return "transient";
  // 4400-4499 mirror HTTP 4xx (4401 unauthorized, 4403 forbidden, 4404 not found, 4423 locked).
  if (DEFINITIVE_CLOSE_CODES.has(closeCode) || (closeCode >= 4400 && closeCode <= 4499)) return "definitive";
  // 1000/1001/1005/1006 (abnormal, includes a refused HTTP upgrade), 1011, 1012, 1013, 1014, 4500+.
  return "transient";
}

export type TerminalReconnectDecision =
  | { kind: "retry"; delayMs: number; attempt: number }
  | { kind: "stop" }
  | { kind: "wait-visible" };

export interface TerminalReconnectPolicyOptions {
  baseMs?: number;
  capMs?: number;
  healthyMs?: number;
  random?: () => number;
  now?: () => number;
  isHidden?: () => boolean;
}

export interface TerminalReconnectPolicy {
  readonly attempt: number;
  /** A socket opened. */
  opened(): void;
  /** The gateway sent an error frame; its code decides how the close that follows is treated. */
  noteServerError(code: string | undefined): void;
  /** A socket closed: retry after a delay, stop, or wait until the page is shown. */
  closed(closeCode: number | undefined): TerminalReconnectDecision;
  /** The scheduled retry is due. False when the page is hidden (the pane then waits for it). */
  due(): boolean;
  /** A user or page-shown action: retry now from the start of the backoff. */
  resume(): void;
  /** Whether a new socket may be opened now. */
  mayConnect(): boolean;
}

function documentHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export function createTerminalReconnectPolicy({
  baseMs = 500,
  capMs = 30_000,
  healthyMs = 10_000,
  random = Math.random,
  now = Date.now,
  isHidden = documentHidden,
}: TerminalReconnectPolicyOptions = {}): TerminalReconnectPolicy {
  let attempt = 0;
  let ambiguousStreak = 0;
  let openedAt: number | null = null;
  let serverError: string | null = null;
  let state: "idle" | "backoff" | "stopped" | "wait-visible" = "idle";

  return {
    get attempt() { return attempt; },
    opened() {
      openedAt = now();
      serverError = null;
      state = "idle";
    },
    noteServerError(code) {
      if (code) serverError = code;
    },
    closed(closeCode) {
      if (openedAt !== null && now() - openedAt >= healthyMs) { attempt = 0; ambiguousStreak = 0; }
      openedAt = null;
      const verdict = classifyTerminalClose(closeCode, serverError);
      serverError = null;
      if (verdict === "ambiguous") ambiguousStreak += 1;
      if (verdict === "definitive" || (verdict === "ambiguous" && ambiguousStreak >= AMBIGUOUS_STOP_AFTER)) {
        state = "stopped";
        return { kind: "stop" };
      }
      if (isHidden()) {
        state = "wait-visible";
        return { kind: "wait-visible" };
      }
      const ceiling = Math.min(capMs, baseMs * 2 ** Math.min(attempt, 30));
      const delayMs = Math.round(ceiling / 2 + random() * (ceiling / 2));
      const scheduled = { kind: "retry" as const, delayMs, attempt };
      attempt += 1;
      state = "backoff";
      return scheduled;
    },
    due() {
      if (state !== "backoff") return state === "idle";
      if (isHidden()) {
        state = "wait-visible";
        return false;
      }
      state = "idle";
      return true;
    },
    resume() {
      attempt = 0;
      ambiguousStreak = 0;
      serverError = null;
      state = "idle";
    },
    mayConnect() {
      return state === "idle";
    },
  };
}
