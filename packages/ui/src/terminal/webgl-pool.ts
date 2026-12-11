// A bounded pool of xterm WebGL contexts per window (spec 2772 agent-status
// S7, P9). Chromium keeps about 16 live WebGL contexts per page and silently
// drops the oldest, so terminals hold a lease and the least recently used one
// falls back to the DOM renderer instead. Terminals load WebGL after their
// first paint, as Orca does, so the renderer never delays a terminal opening.

/** Live WebGL contexts one window keeps for terminals. */
export const TERMINAL_WEBGL_MAX_CONTEXTS = 8;

export interface WebglLease {
  /** Marks the terminal as recently used (focus, output, becoming visible). */
  touch(): void;
  /** Gives the slot back; safe to call more than once. */
  release(): void;
  /** Whether this lease still holds a slot (false once evicted or released). */
  held(): boolean;
}

export interface WebglPool {
  /** Takes a slot, evicting the least recently used holder (its `evict` disposes its WebGL addon). */
  acquire(evict: () => void): WebglLease;
  size(): number;
}

export function createWebglPool(options: { max?: number } = {}): WebglPool {
  const max = Math.max(1, options.max ?? TERMINAL_WEBGL_MAX_CONTEXTS);
  // Insertion order is use order: touch() moves a lease to the end.
  const leases = new Map<symbol, () => void>();

  return {
    acquire(evict) {
      const id = Symbol("webgl-lease");
      while (leases.size >= max) {
        const [oldest, evictOldest] = leases.entries().next().value as [symbol, () => void];
        leases.delete(oldest);
        try {
          evictOldest();
        } catch (error: unknown) {
          console.warn("[terminal] WebGL eviction failed:", error instanceof Error ? error.name : "unknown_error");
        }
      }
      leases.set(id, evict);
      return {
        touch() {
          const callback = leases.get(id);
          if (!callback) return;
          leases.delete(id);
          leases.set(id, callback);
        },
        release() {
          leases.delete(id);
        },
        held() {
          return leases.has(id);
        },
      };
    },
    size() {
      return leases.size;
    },
  };
}

/** The window's shared pool. */
export const terminalWebglPool: WebglPool = createWebglPool();

export type TerminalRendererReason = "pending" | "active" | "disabled" | "unavailable" | "context-lost" | "pool-evicted" | "cached";

/** Host diagnostics contain renderer state only. The addon owns the actual renderer switch. */
export function setTerminalRendererStatus(
  terminal: { element?: HTMLElement | null }, renderer: "webgl" | "dom", reason: TerminalRendererReason,
): void {
  const element = terminal.element;
  if (!element) return;
  element.dataset.terminalRenderer = renderer;
  element.dataset.terminalRendererReason = reason;
}

/**
 * Runs `run` once the current frame has painted (two animation frames), so
 * work such as creating a WebGL context never delays a terminal's first paint.
 * Returns a cancel function.
 */
export function afterFirstPaint(run: () => void, frames: {
  requestFrame?: (callback: () => void) => number;
  cancelFrame?: (handle: number) => void;
} = {}): () => void {
  const requestFrame = frames.requestFrame ?? ((callback: () => void) => requestAnimationFrame(callback));
  const cancelFrame = frames.cancelFrame ?? ((handle: number) => cancelAnimationFrame(handle));
  let cancelled = false;
  let handle: number | null = null;
  // A frame callback may run synchronously (some hosts and test doubles do).
  const first = requestFrame(() => {
    if (cancelled) return;
    handle = requestFrame(() => {
      if (!cancelled) run();
    });
  });
  handle ??= first;
  return () => {
    cancelled = true;
    if (handle !== null) cancelFrame(handle);
  };
}
