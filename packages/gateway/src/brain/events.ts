import { sql, type Kysely } from "kysely";
import { BRAIN_EVENT_HEARTBEAT_MS, BRAIN_EVENT_PAYLOAD_MAX_BYTES, type BrainEvent } from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "./database.js";
import { BrainError } from "./errors.js";

export const BRAIN_EVENT_REPLAY_MAX = 500;
const RETENTION_MS = 24 * 60 * 60_000;
const RETENTION_ROWS = 10_000;
const RETENTION_SWEEP_MS = 10 * 60_000;
const STALE_MS = 60_000;

/** What a subscriber receives. A false return (or a throw) means the connection is gone. */
export interface BrainEventSink {
  event(event: BrainEvent): boolean;
  heartbeat(at: string): boolean;
  resyncRequired(): void;
  shutdown(): void;
}

interface Subscriber {
  ownerId: string;
  sink: BrainEventSink;
  lastTouched: number;
  /** Live events that arrive while the replay query runs; flushed in seq order after it. */
  pending: BrainEvent[] | null;
  lastSeq: bigint;
}

export interface BrainEventBusOptions {
  db: Kysely<BrainDatabase>;
  maxSubscribersPerOwner?: number;
  maxSubscribers?: number;
  now?: () => number;
  /** Tests drive timers themselves. */
  timers?: boolean;
}

type AppendableEvent = { [E in BrainEvent as E["type"]]: Omit<E, "seq" | "at"> }[BrainEvent["type"]];

/**
 * One ordered stream per owner, backed by `brain_events` (bigserial `seq`). Every view reads it, so
 * no two surfaces can disagree on order. Subscribers are capped, swept when stale, and drained on
 * shutdown; a cursor older than retention gets `resync_required`.
 */
export class BrainEventBus {
  private readonly db: Kysely<BrainDatabase>;
  private readonly maxPerOwner: number;
  private readonly maxTotal: number;
  private readonly now: () => number;
  private readonly subscribers = new Set<Subscriber>();
  private readonly timers: NodeJS.Timeout[] = [];
  private closed = false;

  constructor(options: BrainEventBusOptions) {
    this.db = options.db;
    this.maxPerOwner = options.maxSubscribersPerOwner ?? 32;
    this.maxTotal = options.maxSubscribers ?? 256;
    this.now = options.now ?? Date.now;
    if (options.timers !== false) {
      const heartbeat = setInterval(() => this.heartbeat(), BRAIN_EVENT_HEARTBEAT_MS);
      const sweep = setInterval(() => { void this.sweepRetention().catch((error: unknown) => logFailure("retention sweep", error)); }, RETENTION_SWEEP_MS);
      heartbeat.unref();
      sweep.unref();
      this.timers.push(heartbeat, sweep);
    }
  }

  get size(): number {
    return this.subscribers.size;
  }

  private appendTail: Promise<unknown> = Promise.resolve();

  /**
   * Persists then fans out, one append at a time, so sequence numbers are assigned and published in
   * the same order: an earlier event can never arrive after a later one and be skipped by a cursor.
   */
  append(ownerId: string, input: AppendableEvent): Promise<BrainEvent> {
    const payload = JSON.stringify(input.payload);
    if (Buffer.byteLength(payload) > BRAIN_EVENT_PAYLOAD_MAX_BYTES) return Promise.reject(new BrainError("too_large"));
    const run = this.appendTail.then(() => this.appendNow(ownerId, input, payload));
    this.appendTail = run.catch((error: unknown) => logFailure("event append", error));
    return run;
  }

  /** Report a committed mutation without turning a stream failure into a failed state write. */
  async appendCommitted(ownerId: string, input: AppendableEvent): Promise<void> {
    try {
      await this.append(ownerId, input);
    } catch (error: unknown) {
      logFailure(input.type, error);
    }
  }

  private async appendNow(ownerId: string, input: AppendableEvent, payload: string): Promise<BrainEvent> {
    const row = await this.db.insertInto("brain_events")
      .values({ owner_id: ownerId, type: input.type, payload: sql`${payload}::jsonb` })
      .returning(["seq", "created_at"])
      .executeTakeFirstOrThrow();
    const event = { ...input, seq: String(row.seq), at: new Date(row.created_at).toISOString() } as BrainEvent;
    this.publish(ownerId, event);
    return event;
  }

  private publish(ownerId: string, event: BrainEvent): void {
    const dead: Subscriber[] = [];
    for (const subscriber of this.subscribers) {
      if (subscriber.ownerId !== ownerId) continue;
      if (subscriber.pending) { subscriber.pending.push(event); continue; }
      if (!this.deliver(subscriber, event)) dead.push(subscriber);
    }
    for (const subscriber of dead) this.subscribers.delete(subscriber);
  }

  private deliver(subscriber: Subscriber, event: BrainEvent): boolean {
    if (BigInt(event.seq) <= subscriber.lastSeq) return true;
    try {
      if (!subscriber.sink.event(event)) return false;
    } catch (error: unknown) {
      logFailure("event send", error);
      return false;
    }
    subscriber.lastSeq = BigInt(event.seq);
    subscriber.lastTouched = this.now();
    return true;
  }

  /**
   * Registers first (buffering live events), then replays from the cursor, then flushes the buffer,
   * so nothing between the replay query and registration is lost or duplicated.
   */
  async subscribe(ownerId: string, after: string | undefined, sink: BrainEventSink): Promise<() => void> {
    if (this.closed) throw new BrainError("unavailable");
    this.evictStale();
    if (this.subscribers.size >= this.maxTotal) throw new BrainError("capacity");
    let perOwner = 0;
    for (const subscriber of this.subscribers) if (subscriber.ownerId === ownerId) perOwner++;
    if (perOwner >= this.maxPerOwner) throw new BrainError("capacity");
    const subscriber: Subscriber = { ownerId, sink, lastTouched: this.now(), pending: [], lastSeq: after === undefined ? 0n : BigInt(after) };
    this.subscribers.add(subscriber);
    const unsubscribe = () => { this.subscribers.delete(subscriber); };
    try {
      if (after === undefined) {
        const latest = await this.db.selectFrom("brain_events").select(sql<string>`max(seq)`.as("seq"))
          .where("owner_id", "=", ownerId).executeTakeFirst();
        subscriber.lastSeq = latest?.seq ? BigInt(latest.seq) : 0n;
      } else {
        const rows = await this.db.selectFrom("brain_events").select(["seq", "type", "payload", "created_at"])
          .where("owner_id", "=", ownerId).where("seq", ">", after).orderBy("seq").limit(BRAIN_EVENT_REPLAY_MAX + 1).execute();
        const oldest = await this.db.selectFrom("brain_events").select(sql<string>`min(seq)`.as("seq"))
          .where("owner_id", "=", ownerId).executeTakeFirst();
        // The watermark covers an owner whose events were all swept (min(seq) is null then).
        const watermark = await this.db.selectFrom("brain_settings").select("events_swept_seq")
          .where("owner_id", "=", ownerId).executeTakeFirst();
        const swept = watermark?.events_swept_seq ? BigInt(watermark.events_swept_seq) > BigInt(after) : false;
        const gap = swept || (oldest?.seq !== null && oldest?.seq !== undefined && BigInt(oldest.seq) > BigInt(after) + 1n);
        if (gap || rows.length > BRAIN_EVENT_REPLAY_MAX) {
          sink.resyncRequired();
          subscriber.lastSeq = rows.length > 0 ? BigInt(rows.at(-1)!.seq) : subscriber.lastSeq;
        } else {
          for (const row of rows) {
            const event = { type: row.type, seq: String(row.seq), at: new Date(row.created_at).toISOString(), payload: row.payload } as BrainEvent;
            if (!this.deliver(subscriber, event)) { unsubscribe(); return unsubscribe; }
          }
        }
      }
      const pending = subscriber.pending ?? [];
      subscriber.pending = null;
      for (const event of pending) if (!this.deliver(subscriber, event)) { unsubscribe(); break; }
      return unsubscribe;
    } catch (error: unknown) {
      unsubscribe();
      throw error;
    }
  }

  heartbeat(): void {
    const at = new Date(this.now()).toISOString();
    for (const subscriber of [...this.subscribers]) {
      let ok = false;
      try { ok = subscriber.sink.heartbeat(at); } catch (error: unknown) { logFailure("heartbeat", error); }
      if (ok) subscriber.lastTouched = this.now();
      else this.subscribers.delete(subscriber);
    }
  }

  /** Drops subscribers that have not accepted a frame for 60 s (partitions can skip close handlers). */
  evictStale(): void {
    const cutoff = this.now() - STALE_MS;
    for (const subscriber of [...this.subscribers]) if (subscriber.lastTouched < cutoff) this.subscribers.delete(subscriber);
  }

  /**
   * Deletes events past retention and, in the same statement, records the highest swept seq per
   * owner, so a cursor older than that watermark gets `resync_required` even when no event is left.
   */
  async sweepRetention(): Promise<void> {
    const cutoff = new Date(this.now() - RETENTION_MS);
    await sql`WITH gone AS (
      DELETE FROM brain_events WHERE created_at < ${cutoff} RETURNING owner_id, seq
    ) ${WATERMARK_UPSERT}`.execute(this.db);
    await sql`WITH gone AS (
      DELETE FROM brain_events e USING (
        SELECT owner_id, seq FROM (
          SELECT owner_id, seq, row_number() OVER (PARTITION BY owner_id ORDER BY seq DESC) AS rank FROM brain_events
        ) ranked WHERE rank > ${RETENTION_ROWS}
      ) old WHERE e.seq = old.seq RETURNING e.owner_id, e.seq
    ) ${WATERMARK_UPSERT}`.execute(this.db);
  }

  /** Shutdown: tell every subscriber, then clear the registry and timers. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    for (const subscriber of this.subscribers) {
      try { subscriber.sink.shutdown(); } catch (error: unknown) { logFailure("shutdown notice", error); }
    }
    this.subscribers.clear();
  }
}

/** The watermark lives on the owner's settings row; the pause revision is left untouched. */
const WATERMARK_UPSERT = sql`INSERT INTO brain_settings (owner_id, events_swept_seq)
  SELECT owner_id, max(seq) FROM gone GROUP BY owner_id
  ON CONFLICT (owner_id) DO UPDATE
    SET events_swept_seq = greatest(coalesce(brain_settings.events_swept_seq, 0), excluded.events_swept_seq)`;

function logFailure(what: string, error: unknown): void {
  console.warn(`[brain] ${what} failed:`, error instanceof Error ? error.name : typeof error);
}
