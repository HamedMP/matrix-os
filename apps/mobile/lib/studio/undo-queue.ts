/**
 * Deferred commits with Undo (spec 2794 MB-S3, M2.10): the change shows at
 * once, the request is sent only when the 5 s Undo window closes, and a
 * failed send hands the item back so the row returns with an error.
 */
export const UNDO_WINDOW_MS = 5_000;
/** At most this many pending commits; the oldest is sent early when full. */
export const UNDO_QUEUE_CAP = 32;

export interface UndoQueueOptions<T> {
  commit: (item: T) => Promise<void>;
  onFailure: (item: T) => void;
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface UndoQueue<T> {
  schedule(id: string, item: T): void;
  /** True when the item was still pending and is now dropped (nothing was sent). */
  undo(id: string): boolean;
  /** Sends every pending item now (the app went to the background). */
  flush(): Promise<void>;
  pending(): string[];
  dispose(): void;
}

export function createUndoQueue<T>(options: UndoQueueOptions<T>): UndoQueue<T> {
  const delay = options.delayMs ?? UNDO_WINDOW_MS;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const entries = new Map<string, { item: T; timer: unknown }>();

  async function send(id: string): Promise<void> {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    clearTimer(entry.timer);
    try {
      await options.commit(entry.item);
    } catch (error: unknown) {
      console.warn("[studio] deferred commit failed", error instanceof Error ? error.name : typeof error);
      options.onFailure(entry.item);
    }
  }

  return {
    schedule(id, item) {
      if (entries.has(id)) {
        clearTimer(entries.get(id)?.timer);
        entries.delete(id);
      }
      if (entries.size >= UNDO_QUEUE_CAP) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) void send(oldest);
      }
      const timer = setTimer(() => void send(id), delay);
      entries.set(id, { item, timer });
    },
    undo(id) {
      const entry = entries.get(id);
      if (!entry) return false;
      clearTimer(entry.timer);
      entries.delete(id);
      return true;
    },
    async flush() {
      await Promise.all([...entries.keys()].map((id) => send(id)));
    },
    pending() {
      return [...entries.keys()];
    },
    dispose() {
      for (const entry of entries.values()) clearTimer(entry.timer);
      entries.clear();
    },
  };
}
