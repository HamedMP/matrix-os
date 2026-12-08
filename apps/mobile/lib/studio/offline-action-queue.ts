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
    async enqueue(action: unknown): Promise<EnqueueResult> {
      await load();
      const parsed = QueuedActionSchema.safeParse(action);
      if (!parsed.success) return { ok: false, reason: "not_queueable" };
      entries = live(entries);
      if (entries.length >= OFFLINE_QUEUE_CAP) return { ok: false, reason: "full" };
      const entry: QueuedEntry = { clientRequestId: options.newId(), queuedAt: now(), action: parsed.data };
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
    async replay(send: (entry: QueuedEntry) => Promise<void>): Promise<{ sent: number; remaining: number }> {
      await load();
      entries = live(entries);
      let sent = 0;
      while (entries.length > 0) {
        const head = entries[0] as QueuedEntry;
        try {
          await send(head);
        } catch (error: unknown) {
          console.warn("[studio] offline replay paused", error instanceof Error ? error.name : typeof error);
          break;
        }
        entries = entries.slice(1);
        sent += 1;
        await save();
      }
      return { sent, remaining: entries.length };
    },
  };
}
