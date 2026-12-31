import type { TerminalScrollState } from "@matrix-os/contracts";

export const NATIVE_HISTORY_RESPONSE_BUDGET_MS = 4_000;

/**
 * Minimum spacing between state queries. Each query runs a native helper
 * process on the runtime, so an idle terminal sends none: state is queried on
 * attach, after user navigation (wheel, keys, rail), and after output.
 * Output only changes the rail's size, so it refreshes less eagerly.
 */
export const NATIVE_HISTORY_QUERY_SPACING_MS = { interaction: 500, output: 2_000 } as const;

export type NativeHistoryInvalidation = keyof typeof NATIVE_HISTORY_QUERY_SPACING_MS;

/** Bounded, coalescing transport for the single rail of an attached terminal. */
export function createTerminalNativeHistory(options: {
  send(frame: { type: "scroll-query" } | { type: "scroll-to"; line: number }): void;
  canWrite(): boolean;
  onState(state: TerminalScrollState | null): void;
}) {
  let supported = false;
  let pending = false;
  let sentAt = 0;
  let target: number | null = null;
  /** Earliest time a refresh query is due; null when the state is current. */
  let queryDueAt: number | null = null;
  let state: TerminalScrollState | null = null;
  let disposed = false;
  let sourceIdentity = {};
  let timer: ReturnType<typeof setTimeout> | null = null;
  const disarm = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const arm = (delay: number) => {
    disarm();
    timer = setTimeout(() => { timer = null; request(); }, Math.max(0, delay));
  };
  const request = (): void => {
    if (!supported || disposed) return;
    const now = Date.now();
    if (pending && now - sentAt < NATIVE_HISTORY_RESPONSE_BUDGET_MS) {
      // The reply flushes queued work; the deadline only covers a lost reply.
      if (target !== null || queryDueAt !== null) arm(sentAt + NATIVE_HISTORY_RESPONSE_BUDGET_MS - now);
      return;
    }
    if (target !== null && !options.canWrite()) target = null;
    if (target === null) {
      if (queryDueAt === null) { disarm(); return; }
      if (now < queryDueAt) { arm(queryDueAt - now); return; }
    }
    disarm();
    pending = true; sentAt = now; queryDueAt = null;
    options.send(target === null ? { type: "scroll-query" } : { type: "scroll-to", line: target });
  };
  return {
    attach(enabled: boolean) {
      sourceIdentity = {};
      disarm();
      supported = enabled; pending = false; target = null; state = null; sentAt = 0;
      queryDueAt = enabled ? Date.now() : null;
      options.onState(null); request();
    },
    update(next: TerminalScrollState | null) {
      pending = false; state = next;
      if (!next || (target !== null && next.above === Math.min(target, next.above + next.below))) target = null;
      options.onState(next);
      request();
    },
    /** The native state may have changed: refresh it, throttled, without polling. */
    invalidate(reason: NativeHistoryInvalidation = "interaction") {
      if (!supported || disposed) return;
      const dueAt = Math.max(Date.now(), sentAt + NATIVE_HISTORY_QUERY_SPACING_MS[reason]);
      queryDueAt = queryDueAt === null ? dueAt : Math.min(queryDueAt, dueAt);
      request();
    },
    getState: () => state,
    getSourceIdentity: () => sourceIdentity,
    scrollTo(line: number) {
      if (!supported || disposed || !options.canWrite() || !state) return false;
      target = Math.max(0, Math.min(100_000, Math.round(line)));
      request();
      return true;
    },
    cancelScroll() { target = null; },
    dispose() { disposed = true; disarm(); target = null; queryDueAt = null; },
  };
}
