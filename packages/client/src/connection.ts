/**
 * Connection state with coyote time (spec 2773 S4, quality bar §8): a lost
 * heartbeat shows `reconnecting` only after 800 ms and `offline` after 5 s,
 * so a blip never flashes.
 */
export type ConnectionState = "connected" | "reconnecting" | "offline";
export const RECONNECTING_AFTER_MS = 800;
export const OFFLINE_AFTER_MS = 5_000;
const MAX_LISTENERS = 256;

export interface ConnectionTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
const realTimers: ConnectionTimers = {
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export interface ConnectionMonitor {
  readonly state: ConnectionState;
  /** Any successful exchange with the server. */
  markAlive(): void;
  /** A failed exchange or a dropped socket. Starts the grace windows once. */
  markLost(): void;
  subscribe(listener: (state: ConnectionState) => void): () => void;
  dispose(): void;
}

export function createConnectionMonitor(timers: ConnectionTimers = realTimers): ConnectionMonitor {
  let state: ConnectionState = "connected";
  let reconnectTimer: unknown = null;
  let offlineTimer: unknown = null;
  const listeners = new Set<(state: ConnectionState) => void>();

  function set(next: ConnectionState) {
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) {
      try { listener(state); }
      catch (error: unknown) { console.warn("[matrix-client] connection listener failed", error instanceof Error ? error.name : "UnknownError"); }
    }
  }
  function clear() {
    if (reconnectTimer !== null) timers.clearTimeout(reconnectTimer);
    if (offlineTimer !== null) timers.clearTimeout(offlineTimer);
    reconnectTimer = offlineTimer = null;
  }

  return {
    get state() { return state; },
    markAlive() {
      clear();
      set("connected");
    },
    markLost() {
      if (reconnectTimer !== null || offlineTimer !== null || state === "offline") return;
      reconnectTimer = timers.setTimeout(() => { reconnectTimer = null; set("reconnecting"); }, RECONNECTING_AFTER_MS);
      offlineTimer = timers.setTimeout(() => { offlineTimer = null; set("offline"); }, OFFLINE_AFTER_MS);
    },
    subscribe(listener) {
      if (listeners.size >= MAX_LISTENERS) throw new Error("Too many connection listeners");
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      clear();
      listeners.clear();
    },
  };
}
