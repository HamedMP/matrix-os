import type { ChatOutboxEvent, ChatOwner } from "./records.js";

const MAX_PENDING_EVENTS_PER_TRANSACTION = 100;
const MAX_RELEASE_CHECKS_PER_TRANSACTION = 100;
const MAX_ACTIVE_BATCHES = 128;

/** Trusted synchronous lease check; performs no IO and must return literal true. */
export type ChatCommitReleaseCheck = () => true;
export interface ChatOutboxBatch {
  events: PendingChatOutboxEvent[];
  checks: ChatCommitReleaseCheck[];
  state: "open" | "sealed" | "settled";
}
/** Observers are fixed gateway subsystems (the project board), never per-request listeners. */
const MAX_OBSERVERS = 8;

export type ChatOutboxSink = (input: { owner: ChatOwner; event: ChatOutboxEvent }) => void;
export type PendingChatOutboxEvent = { owner: ChatOwner; event: ChatOutboxEvent };

export class ChatOutboxDelivery {
  private sink: ChatOutboxSink | null = null;
  private readonly observers: ChatOutboxSink[] = [];
  private released = false;
  private readonly pendingByExecutor = new WeakMap<object, ChatOutboxBatch>();
  private activeBatches = 0;

  registerSink(sink: ChatOutboxSink): { dispose(): void } {
    if (this.released) throw new Error("Chat outbox sink is unavailable");
    if (this.sink) throw new Error("Chat outbox sink already registered");
    this.sink = sink;
    let disposed = false;
    return {
      dispose: () => {
        if (disposed) return;
        disposed = true;
        if (this.sink === sink) this.sink = null;
      },
    };
  }

  /**
   * Add a committed-event observer beside the one event-stream sink. Each
   * observer is called after the sink, and one failing never affects the others.
   */
  addObserver(observer: ChatOutboxSink): { dispose(): void } {
    if (this.released) throw new Error("Chat outbox sink is unavailable");
    if (this.observers.length >= MAX_OBSERVERS) throw new Error("Chat outbox observer limit reached");
    this.observers.push(observer);
    return {
      dispose: () => {
        const index = this.observers.indexOf(observer);
        if (index >= 0) this.observers.splice(index, 1);
      },
    };
  }

  begin(executor: object): ChatOutboxBatch {
    if (this.pendingByExecutor.has(executor) || this.activeBatches >= MAX_ACTIVE_BATCHES) {
      throw new Error("Chat transaction outbox capacity exceeded");
    }
    const batch: ChatOutboxBatch = { events: [], checks: [], state: "open" };
    this.pendingByExecutor.set(executor, batch);
    this.activeBatches++;
    return batch;
  }

  beforeRelease(executor: object, check: ChatCommitReleaseCheck): void {
    const batch = this.pendingByExecutor.get(executor);
    if (!batch || batch.state !== "open" || batch.checks.length >= MAX_RELEASE_CHECKS_PER_TRANSACTION) {
      throw new Error("Chat transaction release check unavailable");
    }
    batch.checks.push(check);
  }

  seal(executor: object): void {
    const batch = this.pendingByExecutor.get(executor);
    if (!batch || batch.state !== "open") throw new Error("Chat transaction outbox unavailable");
    batch.state = "sealed";
  }

  /** Called only by the actual transaction owner after COMMIT settles. */
  commit(batch: ChatOutboxBatch): void {
    if (batch.state !== "sealed") throw new Error("Chat transaction outbox unavailable");
    batch.state = "settled";
    // No awaited work between this whole-batch preflight and the first sink call.
    for (const check of batch.checks) {
      if (check() !== true) throw new Error("Chat transaction release unavailable");
    }
    this.flush(batch.events);
  }

  /** Retain the batch through COMMIT, then clear captured closures/content on every outcome. */
  end(executor: object): void {
    const batch = this.pendingByExecutor.get(executor);
    if (!batch) return;
    batch.state = "settled";
    batch.events.length = 0;
    batch.checks.length = 0;
    this.pendingByExecutor.delete(executor);
    this.activeBatches--;
  }

  capture(executor: object, event: PendingChatOutboxEvent): void {
    const batch = this.pendingByExecutor.get(executor);
    if (!batch) return;
    if (batch.state !== "open" || batch.events.length >= MAX_PENDING_EVENTS_PER_TRANSACTION) {
      throw new Error("Chat transaction outbox limit exceeded");
    }
    batch.events.push(event);
  }

  flush(pending: PendingChatOutboxEvent[]): void {
    if (this.released) return;
    const receivers = [...(this.sink ? [this.sink] : []), ...this.observers];
    if (receivers.length === 0) return;
    for (const event of pending) {
      for (const receiver of receivers) {
        try {
          receiver(event);
        } catch (error: unknown) {
          console.warn(
            "[chat/outbox-delivery] Sink delivery failed:",
            error instanceof Error ? error.name : "UnknownError",
          );
        }
      }
    }
  }

  release(): void {
    this.released = true;
    this.sink = null;
    this.observers.length = 0;
  }
}
