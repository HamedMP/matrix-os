/**
 * Linear links waiting for a run thread. A delegated card that cannot start a
 * run yet (the factory is at `maxActiveRuns`) is claimed later by the
 * coordinator's reconcile tick; its Linear session is kept here, by card, so
 * the first mirror to that run's thread binds it. Bounded (1024, LRU) with a
 * 24 h TTL; a restart loses only the binding, and the next Linear prompt or
 * comment on the issue binds it again.
 */
import type { ReceiveMessageInput } from "../../threads/types.js";

export type QueuedLinearMessage = Omit<ReceiveMessageInput, "threadId">;

export interface PendingLinearLink {
  organizationId: string;
  sessionId: string | null;
  issueIdentifier: string;
  /** Prompts, comments and stops that arrived before the run's thread existed; replayed into it (at most 20). */
  queued?: QueuedLinearMessage[];
}

const MAX_ENTRIES = 1024;
const MAX_QUEUED = 20;

/**
 * Hands the messages queued for `taskId` to the run's thread, including any queued while earlier ones were
 * being handed over (the queue only appends). The thread stores each once per source id. When a busy thread
 * refuses one (`rate_limited`), this stops and resolves false without touching the queue, so the next
 * attempt drains again from the start (already stored messages dedupe by source id). On true the caller
 * deletes the pending entry right after this resolves, with no await in between, so nothing queued is lost.
 */
export async function drainQueued(pending: PendingLinearLinks, taskId: string, threadId: string, receive: (input: ReceiveMessageInput) => Promise<unknown>): Promise<boolean> {
  for (let handed = 0; ; handed += 1) {
    const message = pending.peek(taskId)?.queued?.[handed];
    if (!message) return true;
    if (isRateLimited(await receive({ ...message, threadId }))) return false;
  }
}

function isRateLimited(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const { ok, code } = result as { ok?: unknown; code?: unknown };
  return ok === false && code === "rate_limited";
}
const TTL_MS = 24 * 60 * 60 * 1000;

export class PendingLinearLinks {
  private readonly entries = new Map<string, { link: PendingLinearLink; at: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  set(taskId: string, link: PendingLinearLink): void {
    const queued = this.peek(taskId)?.queued;
    this.entries.delete(taskId);
    this.entries.set(taskId, { link: queued ? { ...link, queued } : link, at: this.now() });
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  /** The link kept for `taskId`, left in place until `delete` (after the thread saved it). */
  peek(taskId: string): PendingLinearLink | null {
    const entry = this.entries.get(taskId);
    if (!entry) return null;
    if (this.now() - entry.at > TTL_MS) {
      this.entries.delete(taskId);
      return null;
    }
    return entry.link;
  }

  /** Keeps `message` for the run `taskId` will start; false when nothing is pending or the queue is full. */
  queue(taskId: string, message: QueuedLinearMessage): boolean {
    const link = this.peek(taskId);
    if (!link) return false;
    // A retry of a message already kept is accepted even when the queue is full.
    if (link.queued?.some((queued) => queued.sourceId === message.sourceId)) return true;
    if ((link.queued?.length ?? 0) >= MAX_QUEUED) return false;
    link.queued = [...(link.queued ?? []), message];
    return true;
  }

  delete(taskId: string): void {
    this.entries.delete(taskId);
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

export class KeyedSerializerSaturatedError extends Error {
  constructor() {
    super("linear work saturated");
    this.name = "KeyedSerializerSaturatedError";
  }
}

/**
 * Serializes work per key (one Linear issue, or one thread, at a time). Bounded by the number of keys in flight
 * and by the work waiting behind each key (the running call included); excess calls are rejected so callers retry.
 */
export class KeyedSerializer {
  private readonly keys = new Map<string, { tail: Promise<void>; queued: number }>();

  constructor(private readonly maxKeys = 1024, private readonly maxQueuedPerKey = 32) {}

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const existing = this.keys.get(key);
    if (!existing && this.keys.size >= this.maxKeys) return Promise.reject(new KeyedSerializerSaturatedError());
    if (existing && existing.queued >= this.maxQueuedPerKey) return Promise.reject(new KeyedSerializerSaturatedError());
    const state = existing ?? { tail: Promise.resolve(), queued: 0 };
    state.queued += 1;
    const next = state.tail.then(work, work);
    const settle = () => {
      state.queued -= 1;
    };
    const tail = next.then(settle, settle);
    state.tail = tail;
    this.keys.set(key, state);
    void tail.then(() => {
      if (state.tail === tail && this.keys.get(key) === state) this.keys.delete(key);
    });
    return next;
  }

  get size(): number {
    return this.keys.size;
  }
}

/** Keys remembered for a while (LRU cap plus TTL). */
export class BoundedRecentSet {
  private readonly entries = new Map<string, number>();

  constructor(private readonly maxEntries: number, private readonly ttlMs: number, private readonly now: () => number = Date.now) {}

  add(key: string): void {
    this.entries.delete(key);
    this.entries.set(key, this.now());
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  has(key: string): boolean {
    const at = this.entries.get(key);
    if (at === undefined) return false;
    if (this.now() - at > this.ttlMs) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}
