import { z } from "zod/v4";

/**
 * Phone-offline queue for routine Studio edits (spec 2794 MB-S7): pin, rename,
 * archive and move wait here (≤ 50 items, 24 h) and replay in order with their
 * original clientRequestId. Approvals, permissions, race picks and terminal
 * input are never queued: the schema has no kind for them.
 */
export const OFFLINE_QUEUE_CAP = 50;
export const OFFLINE_QUEUE_TTL_MS = 24 * 60 * 60 * 1000;

const ComputerIdSchema = z.string().min(3).max(130);
const SessionIdSchema = z.string().min(1).max(260);

export const QueuedActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pin"), computerId: ComputerIdSchema, sessionId: SessionIdSchema, pinned: z.boolean() }).strict(),
  z.object({ kind: z.literal("archive"), computerId: ComputerIdSchema, sessionId: SessionIdSchema }).strict(),
  z.object({ kind: z.literal("rename"), computerId: ComputerIdSchema, sessionId: SessionIdSchema, name: z.string().min(1).max(120), baseRevision: z.number().int().min(0) }).strict(),
  z.object({ kind: z.literal("move"), computerId: ComputerIdSchema, sessionId: SessionIdSchema, toComputerId: ComputerIdSchema }).strict(),
]);
export type QueuedAction = z.infer<typeof QueuedActionSchema>;

export const QueuedEntrySchema = z.object({
  clientRequestId: z.string().uuid(),
  queuedAt: z.number().int(),
  action: QueuedActionSchema,
}).strict();
export type QueuedEntry = z.infer<typeof QueuedEntrySchema>;

/** Thrown by a replay sender for an entry the computer refuses for good (e.g. a stale revision): it is dropped, the rest replay. */
export class DropQueuedEntry extends Error {
  constructor() {
    super("queued entry refused");
    this.name = "DropQueuedEntry";
  }
}

/** Thrown by a replay sender for an entry whose computer is still away: it stays queued, in place, and the rest replay. */
export class KeepQueuedEntry extends Error {
  constructor() {
    super("queued entry waits");
    this.name = "KeepQueuedEntry";
  }
}

/** `storage`: the phone could not save it, so it is not queued and the caller must say so. */
export type EnqueueResult = { ok: true; entry: QueuedEntry } | { ok: false; reason: "not_queueable" | "full" | "storage" };

export interface OfflineQueueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface OfflineQueueOptions {
  storage: OfflineQueueStorage;
  ownerId: string;
  now?: () => number;
  newId: () => string;
}

export function createOfflineActionQueue(options: OfflineQueueOptions) {
  const now = options.now ?? Date.now;
  const key = `matrix.studio.offline-queue.${options.ownerId}`;
  let entries: QueuedEntry[] = [];
  // One shared read: a call that arrives while it is in flight waits for it,
  // so an enqueue is never overwritten by a load that finishes later.
  let loading: Promise<void> | null = null;
  // One replay at a time: a second call waits for the first and then sees what is left.
  let replaying: Promise<{ sent: number; remaining: number; dropped: number }> | null = null;
  // The entry being sent right now: an edit to it while in flight is queued separately, never merged.
  let inFlight: string | null = null;

  const live = (list: QueuedEntry[]) => list.filter((entry) => now() - entry.queuedAt < OFFLINE_QUEUE_TTL_MS);

  function load(): Promise<void> {
    loading ??= read();
    return loading;
  }

  async function read(): Promise<void> {
    try {
      const raw = await options.storage.getItem(key);
      const parsed = z.array(QueuedEntrySchema).max(OFFLINE_QUEUE_CAP).safeParse(raw ? JSON.parse(raw) : []);
      entries = parsed.success ? live(parsed.data) : [];
    } catch (error: unknown) {
      console.warn("[studio] offline queue unreadable; starting empty", error instanceof Error ? error.name : typeof error);
      entries = [];
    }
  }

  // Writes run one at a time, so a slower earlier write never lands after a later one.
  let writing: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = writing.then(task, task);
    writing = run.catch((error: unknown) => {
      console.warn("[studio] offline queue write failed", error instanceof Error ? error.name : typeof error);
    });
    return run;
  }

  async function save(): Promise<void> {
    await options.storage.setItem(key, JSON.stringify(entries));
  }

  /** Persists `next` first and only then makes it the queue: an unsaved edit is never reported queued. */
  async function commit(next: QueuedEntry[]): Promise<boolean> {
    try {
      await options.storage.setItem(key, JSON.stringify(next));
    } catch (error: unknown) {
      console.warn("[studio] offline queue not saved", error instanceof Error ? error.name : typeof error);
      return false;
    }
    entries = next;
    return true;
  }

  /**
   * Sends entries oldest first, each removed by its id once sent (edits queued
   * meanwhile stay). Stops at the first failure; Keep/Drop errors decide per entry.
   */
  async function replayNow(send: (entry: QueuedEntry) => Promise<void>): Promise<{ sent: number; remaining: number; dropped: number }> {
    await load();
    entries = live(entries);
    let sent = 0;
    let dropped = 0;
    const kept = new Set<string>();
    for (;;) {
      const head = entries.find((entry) => !kept.has(entry.clientRequestId));
      if (!head) break;
      inFlight = head.clientRequestId;
      try {
        await send(head);
        sent += 1;
      } catch (error: unknown) {
        if (error instanceof KeepQueuedEntry) {
          kept.add(head.clientRequestId);
          continue;
        }
        if (!(error instanceof DropQueuedEntry)) {
          console.warn("[studio] offline replay paused", error instanceof Error ? error.name : typeof error);
          break;
        }
        dropped += 1;
      } finally {
        inFlight = null;
      }
      entries = entries.filter((entry) => entry.clientRequestId !== head.clientRequestId);
      await serial(save);
    }
    return { sent, remaining: entries.length, dropped };
  }

  return {
    async enqueue(input: unknown): Promise<EnqueueResult> {
      const parsed = QueuedActionSchema.safeParse(input);
      if (!parsed.success) return { ok: false, reason: "not_queueable" };
      const action = parsed.data;
      await load();
      return serial(async (): Promise<EnqueueResult> => {
        const current = live(entries);
        if (action.kind === "rename") {
          // One rename per session: the latest name, against the revision the first one saw.
          const index = current.findIndex((entry) => entry.clientRequestId !== inFlight && entry.action.kind === "rename" && entry.action.computerId === action.computerId && entry.action.sessionId === action.sessionId);
          const existing = index >= 0 ? current[index] : undefined;
          if (existing && existing.action.kind === "rename") {
            const merged: QueuedEntry = { ...existing, action: { ...action, baseRevision: existing.action.baseRevision } };
            return await commit(current.map((entry, i) => (i === index ? merged : entry))) ? { ok: true, entry: merged } : { ok: false, reason: "storage" };
          }
        }
        if (current.length >= OFFLINE_QUEUE_CAP) return { ok: false, reason: "full" };
        const entry: QueuedEntry = { clientRequestId: options.newId(), queuedAt: now(), action };
        return await commit([...current, entry]) ? { ok: true, entry } : { ok: false, reason: "storage" };
      });
    },
    async list(): Promise<QueuedEntry[]> {
      await load();
      entries = live(entries);
      return [...entries];
    },
    /**
     * Sends entries oldest first. Stops at the first failure so order holds;
     * the failed entry and everything after it stay queued.
     */
    replay(send: (entry: QueuedEntry) => Promise<void>): Promise<{ sent: number; remaining: number; dropped: number }> {
      const run = (replaying ?? Promise.resolve()).then(() => replayNow(send));
      const settled = run.catch((error: unknown) => {
        console.warn("[studio] offline replay failed", error instanceof Error ? error.name : typeof error);
        return { sent: 0, remaining: entries.length, dropped: 0 };
      });
      replaying = settled;
      void settled.then(() => {
        if (replaying === settled) replaying = null;
      });
      return run;
    },
  };
}
