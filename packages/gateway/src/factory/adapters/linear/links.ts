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
 * Hands a pending link's queued messages to the run's thread; the thread stores each once per source id.
 * Messages a busy thread refuses (`rate_limited`) stay queued on `link` for the next attempt; the
 * result is true once nothing is left, so callers drop the link only then.
 */
export async function replayQueued(link: PendingLinearLink, threadId: string, receive: (input: ReceiveMessageInput) => Promise<unknown>): Promise<boolean> {
  const refused: QueuedLinearMessage[] = [];
  for (const message of link.queued ?? []) {
    const result = await receive({ ...message, threadId });
    if (isRateLimited(result)) refused.push(message);
  }
  link.queued = refused.length > 0 ? refused : undefined;
  return refused.length === 0;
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
    if (!link || (link.queued?.length ?? 0) >= MAX_QUEUED) return false;
    if (!link.queued?.some((queued) => queued.sourceId === message.sourceId)) link.queued = [...(link.queued ?? []), message];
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

/** Serializes work per key (one Linear issue, or one thread, at a time); bounded by the number of keys in flight. */
export class KeyedSerializer {
  private readonly tails = new Map<string, Promise<unknown>>();

  constructor(private readonly maxKeys = 1024) {}

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key);
    if (!previous && this.tails.size >= this.maxKeys) return Promise.reject(new KeyedSerializerSaturatedError());
    const next = (previous ?? Promise.resolve()).then(work, work);
    const tail = next.then(() => undefined, () => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }

  get size(): number {
    return this.tails.size;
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
