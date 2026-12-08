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

export type EnqueueResult = { ok: true; entry: QueuedEntry } | { ok: false; reason: "not_queueable" | "full" };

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

  async function save(): Promise<void> {
    await options.storage.setItem(key, JSON.stringify(entries));
  }

  return {
    async enqueue(input: unknown): Promise<EnqueueResult> {
      await load();
      const parsed = QueuedActionSchema.safeParse(input);
      if (!parsed.success) return { ok: false, reason: "not_queueable" };
      entries = live(entries);
      const action = parsed.data;
      if (action.kind === "rename") {
        // One rename per session: the latest name, against the revision the first one saw.
        const index = entries.findIndex((entry) => entry.action.kind === "rename" && entry.action.computerId === action.computerId && entry.action.sessionId === action.sessionId);
        const existing = index >= 0 ? entries[index] : undefined;
        if (existing && existing.action.kind === "rename") {
          const merged: QueuedEntry = { ...existing, action: { ...action, baseRevision: existing.action.baseRevision } };
          entries = entries.map((entry, i) => (i === index ? merged : entry));
          await save();
          return { ok: true, entry: merged };
        }
      }
      if (entries.length >= OFFLINE_QUEUE_CAP) return { ok: false, reason: "full" };
      const entry: QueuedEntry = { clientRequestId: options.newId(), queuedAt: now(), action };
      entries = [...entries, entry];
      await save();
      return { ok: true, entry };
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
    async replay(send: (entry: QueuedEntry) => Promise<void>): Promise<{ sent: number; remaining: number; dropped: number }> {
      await load();
      entries = live(entries);
      let sent = 0;
      let dropped = 0;
      const kept: QueuedEntry[] = [];
      while (entries.length > 0) {
        const head = entries[0] as QueuedEntry;
        try {
          await send(head);
          sent += 1;
        } catch (error: unknown) {
          if (error instanceof KeepQueuedEntry) {
            kept.push(head);
          } else if (error instanceof DropQueuedEntry) {
            dropped += 1;
          } else {
            console.warn("[studio] offline replay paused", error instanceof Error ? error.name : typeof error);
            break;
          }
        }
        entries = entries.slice(1);
        await save();
      }
      entries = [...kept, ...entries];
      if (kept.length > 0) await save();
      return { sent, remaining: entries.length, dropped };
    },
  };
}
