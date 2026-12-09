import type { StudioConnection } from "@matrix-os/contracts/studio";

/** Grace windows (quality bar §8 coyote time; spec 2781 R18). */
export const RECONNECTING_AFTER_MS = 800;
export const OFFLINE_AFTER_MS = 5_000;
/** Background retry backoff once offline; after the last one retrying stops until focus or Reconnect. */
export const RETRY_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
export const MAX_AUTO_RETRIES = RETRY_BACKOFF_MS.length;

export type ConnectionEvent =
  | { type: "ok"; at: number }
  | { type: "lost"; at: number }
  | { type: "retry-failed"; at: number }
  /** Window regained focus or the user pressed Reconnect: retrying starts again from attempt 1. */
  | { type: "resume"; at: number };

export interface ConnectionMachine {
  /** When the computer last answered; null before the first answer. */
  okAt: number | null;
  /** When it stopped answering; null while it answers. */
  lostAt: number | null;
  /** Failed background retries since it went offline (0–5). */
  attempts: number;
  /** When the next background retry is due; null when none is scheduled. */
  nextRetryAt: number | null;
}

export const INITIAL_CONNECTION: ConnectionMachine = { okAt: null, lostAt: null, attempts: 0, nextRetryAt: null };

/** Pure transition. Any success returns the computer to connected with no other trace (no toast). */
export function connectionStep(state: ConnectionMachine, event: ConnectionEvent): ConnectionMachine {
  switch (event.type) {
    case "ok":
      return { okAt: event.at, lostAt: null, attempts: 0, nextRetryAt: null };
    case "lost":
      if (state.lostAt !== null) return state;
      return { ...state, lostAt: event.at, attempts: 0, nextRetryAt: event.at + OFFLINE_AFTER_MS + RETRY_BACKOFF_MS[0] };
    case "retry-failed": {
      if (state.lostAt === null) return state;
      const attempts = Math.min(MAX_AUTO_RETRIES, state.attempts + 1);
      return { ...state, attempts, nextRetryAt: attempts >= MAX_AUTO_RETRIES ? null : event.at + RETRY_BACKOFF_MS[attempts]! };
    }
    case "resume":
      if (state.lostAt === null) return state;
      return { ...state, attempts: 0, nextRetryAt: event.at };
    default: {
      const never: never = event;
      return never;
    }
  }
}

export interface ConnectionView {
  connection: StudioConnection;
  /** "retry 3 of 5" while retrying in the background. */
  retry?: { attempt: number; of: number };
  /** Retrying stopped after 5 failures; only focus or Reconnect restarts it. */
  stopped: boolean;
}

/** What the UI shows at `now`. A blip shorter than 800 ms never shows; red only after 5 s. */
export function connectionView(state: ConnectionMachine, now: number): ConnectionView {
  if (state.lostAt === null) return { connection: "connected", stopped: false };
  const lost = now - state.lostAt;
  if (lost < RECONNECTING_AFTER_MS) return { connection: "connected", stopped: false };
  if (lost < OFFLINE_AFTER_MS) return { connection: "reconnecting", stopped: false };
  const stopped = state.attempts >= MAX_AUTO_RETRIES && state.nextRetryAt === null;
  return { connection: "offline", stopped, ...(state.attempts > 0 ? { retry: { attempt: state.attempts, of: MAX_AUTO_RETRIES } } : {}) };
}

/** The next moment the view or a retry changes, for a single timer per computer; null when nothing is due. */
export function nextWakeAt(state: ConnectionMachine, now: number): number | null {
  if (state.lostAt === null) return null;
  const candidates = [state.lostAt + RECONNECTING_AFTER_MS, state.lostAt + OFFLINE_AFTER_MS, state.nextRetryAt ?? Number.POSITIVE_INFINITY].filter((t) => t > now);
  const next = Math.min(...candidates);
  return Number.isFinite(next) ? next : null;
}

export function retryDue(state: ConnectionMachine, now: number): boolean {
  return state.lostAt !== null && state.nextRetryAt !== null && now >= state.nextRetryAt && now - state.lostAt >= OFFLINE_AFTER_MS;
}

/** Row meta for a computer that is not connected ("retry 3", "offline"). */
export function connectionMeta(view: ConnectionView): string | undefined {
  if (view.connection === "reconnecting") return "reconnecting";
  if (view.connection !== "offline") return undefined;
  if (view.stopped) return "offline";
  return view.retry ? `retry ${view.retry.attempt}` : "offline";
}
