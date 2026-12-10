import { sql, type Kysely } from "kysely";
import {
  AGENTS_STREAM_HEARTBEAT_MS, AgentsEventSchema, type ActivityInboxItem, type AgentNode, type AgentsEvent, type AgentsServerFrame,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentsDatabase } from "./database.js";

export const STREAM_MAX_SUBSCRIBERS = 64;
export const STREAM_STALE_MS = 60_000;
export const STREAM_MAX_BACKLOG_BYTES = 1024 * 1024;
/** Most events one replay or pump sends before asking the client to resnapshot. */
export const STREAM_MAX_REPLAY = 1_000;
const PUMP_PAGE = 250;
const EVENT_RETENTION_MS = 7 * 86_400_000;
const EVENT_RETENTION_ROWS = 100_000;

export interface AgentsStreamSubscriber {
  includeNextRepingAt?: boolean;
  includeLastReplyAt?: boolean;
  send(frame: AgentsServerFrame): void;
  close(): void;
  /** Bytes queued on the transport. */
  backlog?(): number;
}

export interface AgentsStreamSubscription {
  touch(): void;
  /** The client asks to continue from `cursor` (after a refetch). */
  resume(cursor: number): void;
  close(): void;
}

interface State {
  ownerId: string;
  subscriber: AgentsStreamSubscriber;
  cursor: number;
  live: boolean;
  lastTouched: number;
  closed: boolean;
  /** Bumped by every resume: older positioning work stops delivering (ordered stream). */
  generation: number;
}

type EventEntry = { seq: number; event: AgentsEvent; nextRepingAt: Date | null; lastReplyAt: Date | null };

function eventFrame(entry: EventEntry, subscriber: AgentsStreamSubscriber): AgentsServerFrame {
  const { seq, event, nextRepingAt } = entry;
  if (subscriber.includeNextRepingAt && nextRepingAt && event.type === "inbox.item.upserted") {
    // The hub validated this payload against the inbox item schema while reading the page.
    const { item } = event.payload as { item: ActivityInboxItem };
    return { type: "event", seq, event: { ...event, payload: { item: { ...item, nextRepingAt: new Date(nextRepingAt).toISOString() } } } };
  }
  if (subscriber.includeLastReplyAt && event.type.startsWith("node.")) {
    const { node } = event.payload as { node: AgentNode };
    const lastReplyAt = entry.lastReplyAt?.toISOString() ?? null;
    return { type: "event", seq, event: { ...event, payload: { node: { ...node, lastReplyAt } } } };
  }
  return { type: "event", seq, event };
}

export interface AgentsStreamHub {
  /** Awaited: the first frame (`ready` or `resync_required`) is sent before it resolves. */
  subscribe(ownerId: string, cursor: number | null, subscriber: AgentsStreamSubscriber): Promise<AgentsStreamSubscription>;
  /** A write committed; fan it out. Cheap and safe to call often. */
  notify(ownerId: string): void;
  /** Resolves once every queued fan-out for this owner has run (tests, shutdown). */
  settled(ownerId: string): Promise<void>;
  size(ownerId?: string): number;
  /** Retention: events older than 7 days or beyond 100k rows per owner. */
  sweepEvents(): Promise<number>;
  shutdown(): void;
}

export function createAgentsStreamHub(options: {
  db: Kysely<AgentsDatabase>;
  now?: () => number;
  heartbeatMs?: number;
  staleMs?: number;
  maxSubscribers?: number;
  maxReplay?: number;
}): AgentsStreamHub {
  const { db } = options;
  const now = options.now ?? Date.now;
  const staleMs = options.staleMs ?? STREAM_STALE_MS;
  const maxSubscribers = options.maxSubscribers ?? STREAM_MAX_SUBSCRIBERS;
  const maxReplay = options.maxReplay ?? STREAM_MAX_REPLAY;
  const owners = new Map<string, Set<State>>();
  const pumps = new Map<string, { running: Promise<void>; again: boolean }>();
  let stopped = false;

  const heartbeat = setInterval(() => {
    for (const [ownerId, states] of owners) {
      for (const state of states) {
        if (now() - state.lastTouched > staleMs) {
          evict(state, "stale");
          continue;
        }
        // A socket that fails a heartbeat is gone: evict it now, not at the stale timeout.
        if (state.live && !deliver(state, { type: "heartbeat", seq: state.cursor, at: new Date(now()).toISOString() })) evict(state, "send_failed");
      }
      if (states.size === 0) owners.delete(ownerId);
    }
  }, options.heartbeatMs ?? AGENTS_STREAM_HEARTBEAT_MS);
  heartbeat.unref?.();

  function deliver(state: State, frame: AgentsServerFrame): boolean {
    if (state.closed) return false;
    try {
      state.subscriber.send(frame);
      return true;
    } catch (error: unknown) {
      // Isolated: one dead socket never stops the others. Evicted after the loop.
      console.warn("[agents] stream send failed:", error instanceof Error ? error.name : "unknown_error");
      return false;
    }
  }

  function evict(state: State, reason: string): void {
    if (state.closed) return;
    state.closed = true;
    owners.get(state.ownerId)?.delete(state);
    try {
      state.subscriber.close();
    } catch (error: unknown) {
      console.warn(`[agents] stream close failed (${reason}):`, error instanceof Error ? error.name : "unknown_error");
    }
  }

  async function head(ownerId: string): Promise<{ min: number; max: number }> {
    const row = await db.selectFrom("agent_events")
      .select([sql<string | null>`min(seq)`.as("min"), sql<string | null>`max(seq)`.as("max")])
      .where("owner_id", "=", ownerId).executeTakeFirst();
    return { min: Number(row?.min ?? 0), max: Number(row?.max ?? 0) };
  }

  async function page(ownerId: string, after: number, limit: number) {
    const rows = await db.selectFrom("agent_events").selectAll().where("owner_id", "=", ownerId).where("seq", ">", sql<string>`${after}`)
      .orderBy("seq", "asc").limit(limit).execute();
    return rows.map((row) => ({
      seq: Number(row.seq),
      nextRepingAt: row.inbox_next_reping_at,
      lastReplyAt: row.node_last_reply_at,
      event: AgentsEventSchema.parse({
        type: row.type,
        subjectKind: row.subject_kind,
        subjectId: row.subject_id,
        revision: row.revision,
        at: (row.created_at instanceof Date ? row.created_at : new Date(row.created_at)).toISOString(),
        payload: typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload,
      }),
    }));
  }

  /** Puts a subscriber at `cursor`: replays what it missed, or asks it to resnapshot. */
  async function position(state: State, cursor: number | null, generation: number): Promise<void> {
    const current = () => state.generation === generation && !state.closed;
    const send = (frame: AgentsServerFrame) => {
      if (deliver(state, frame)) return true;
      evict(state, "send_failed");
      return false;
    };
    const { min, max } = await head(state.ownerId);
    if (!current()) return;
    if (cursor === null) {
      state.cursor = max;
      if (!send({ type: "ready", seq: max })) return;
    } else if (cursor > max || (max > 0 && cursor < min - 1) || max - cursor > maxReplay) {
      // A cursor past the head belongs to another log (a reset database); one older than the
      // retained log, or too far behind, cannot be replayed: the client refetches and resumes.
      state.cursor = max;
      if (!send({ type: "resync_required", seq: max })) return;
    } else {
      const entries = await page(state.ownerId, cursor, maxReplay);
      // A newer resume started while this one read: it owns the subscriber now.
      if (!current()) return;
      state.cursor = cursor;
      if (!send({ type: "ready", seq: max })) return;
      for (const entry of entries) {
        if (!send(eventFrame(entry, state.subscriber))) return;
        state.cursor = entry.seq;
      }
    }
    state.live = true;
  }

  async function pumpOnce(ownerId: string): Promise<void> {
    const states = [...(owners.get(ownerId) ?? [])].filter((state) => state.live && !state.closed);
    if (states.length === 0) return;
    let after = Math.min(...states.map((state) => state.cursor));
    const failed = new Set<State>();
    for (;;) {
      const entries = await page(ownerId, after, PUMP_PAGE);
      for (const state of states) {
        // A subscriber being repositioned by a resume is not live: its replay delivers in order.
        if (state.closed || failed.has(state) || !state.live) continue;
        for (const entry of entries) {
          if (!state.live) break;
          if (entry.seq <= state.cursor) continue;
          if ((state.subscriber.backlog?.() ?? 0) > STREAM_MAX_BACKLOG_BYTES) {
            const { max } = await head(ownerId);
            state.cursor = max;
            if (!deliver(state, { type: "resync_required", seq: max })) failed.add(state);
            break;
          }
          if (!deliver(state, eventFrame(entry, state.subscriber))) {
            failed.add(state);
            break;
          }
          state.cursor = entry.seq;
        }
      }
      if (entries.length < PUMP_PAGE) break;
      after = entries.at(-1)!.seq;
    }
    for (const state of failed) evict(state, "send_failed");
  }

  function notify(ownerId: string): void {
    if (stopped) return;
    const current = pumps.get(ownerId);
    if (current) {
      current.again = true;
      return;
    }
    const entry = { running: Promise.resolve(), again: false };
    entry.running = (async () => {
      do {
        entry.again = false;
        try {
          await pumpOnce(ownerId);
        } catch (error: unknown) {
          console.warn("[agents] stream fan-out failed:", error instanceof Error ? error.name : "unknown_error");
        }
      } while (entry.again && !stopped);
      pumps.delete(ownerId);
    })();
    pumps.set(ownerId, entry);
  }

  return {
    async subscribe(ownerId, cursor, subscriber) {
      if (stopped) throw new Error("Agents stream is shut down");
      let states = owners.get(ownerId);
      if (!states) {
        states = new Set();
        owners.set(ownerId, states);
      }
      if (states.size >= maxSubscribers) {
        // The 65th evicts the stalest (spec: resource management).
        const stalest = [...states].sort((a, b) => a.lastTouched - b.lastTouched)[0];
        if (stalest) evict(stalest, "capacity");
      }
      const state: State = { ownerId, subscriber, cursor: 0, live: false, lastTouched: now(), closed: false, generation: 0 };
      states.add(state);
      try {
        await position(state, cursor, 0);
        if (state.closed) throw new Error("Agents stream subscriber failed");
      } catch (error: unknown) {
        evict(state, "subscribe_failed");
        throw error;
      }
      // Anything that committed during the replay reaches it now.
      notify(ownerId);
      return {
        touch() { state.lastTouched = now(); },
        resume(next) {
          state.lastTouched = now();
          state.live = false;
          state.generation += 1;
          void position(state, next, state.generation).then(() => notify(ownerId), (error: unknown) => {
            console.warn("[agents] stream resume failed:", error instanceof Error ? error.name : "unknown_error");
            evict(state, "resume_failed");
          });
        },
        close() { evict(state, "closed"); },
      };
    },
    notify,
    async settled(ownerId) {
      while (pumps.get(ownerId)) await pumps.get(ownerId)!.running;
    },
    size(ownerId) {
      if (ownerId) return owners.get(ownerId)?.size ?? 0;
      let total = 0;
      for (const states of owners.values()) total += states.size;
      return total;
    },
    async sweepEvents() {
      const cutoff = new Date(now() - EVENT_RETENTION_MS);
      let removed = (await db.deleteFrom("agent_events").where("created_at", "<", cutoff).returning("seq").execute()).length;
      const heavy = await db.selectFrom("agent_events").select(["owner_id", sql<string>`max(seq)`.as("max"), sql<string>`count(*)`.as("n")])
        .groupBy("owner_id").having(sql`count(*)`, ">", EVENT_RETENTION_ROWS).execute();
      for (const owner of heavy) {
        const floor = Number(owner.max) - EVENT_RETENTION_ROWS;
        removed += (await db.deleteFrom("agent_events").where("owner_id", "=", owner.owner_id)
          .where("seq", "<=", sql<string>`${floor}`).returning("seq").execute()).length;
      }
      return removed;
    },
    shutdown() {
      if (stopped) return;
      stopped = true;
      clearInterval(heartbeat);
      // Drain: tell every subscriber, then clear the registry before dependencies close.
      for (const states of owners.values()) {
        for (const state of [...states]) {
          deliver(state, { type: "shutdown" });
          evict(state, "shutdown");
        }
      }
      owners.clear();
    },
  };
}
