import { randomUUID } from "node:crypto";
import { sql, type Kysely, type Selectable, type Transaction } from "kysely";
import {
  ActivityInboxItemSchema, InboxSourceUpsertSchema, MAYBE_INPUT_KIND, inboxFilterOf, isNeedsYou,
  type ActivityInboxItem, type InboxActRequest, type InboxCounts, type InboxFilter, type InboxListQuery,
  type InboxListResponse, type InboxSourceUpsert, type InboxMarkReadRequest,
} from "@matrix-os/contracts/agents-orchestration";
import type { AgentInboxItemsTable, AgentsDatabase } from "./database.js";
import { appendAgentEvent } from "./events.js";
import { AgentsError } from "./errors.js";
import { MAYBE_INPUT_SUPPRESSION_MS, validateMaybeInput } from "./maybe-input.js";

/** Above this many open items the oldest `done`/`info` items auto-resolve (needs-you never do). */
export const INBOX_SOFT_CAP = 2_000;
/** Above this, new source items are rejected and one pinned "Too many open items" item shows. */
export const INBOX_HARD_CAP = 5_000;
const RESOLVED_RETENTION_DAYS = 30;
const OPEN_STATES = ["open", "snoozed"] as const;

type Row = Selectable<AgentInboxItemsTable>;
type InboxEventType = "inbox.item.upserted" | "inbox.item.resolved";

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function json<T>(value: unknown): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

function repingDeadline(row: Row): Date | null {
  return row.state === "open" && row.read_at === null ? row.next_reping_at : null;
}

export function inboxItemFromRow(row: Row, includeNextRepingAt = false): ActivityInboxItem {
  const deadline = includeNextRepingAt ? repingDeadline(row) : null;
  return ActivityInboxItemSchema.parse({
    id: row.id,
    source: row.source,
    sourceRef: row.source_ref,
    kind: row.kind,
    state: row.state,
    revision: row.revision,
    title: row.title,
    preview: row.preview,
    harness: row.harness,
    computerId: row.computer_id,
    target: json(row.target),
    actions: json(row.actions),
    suggestedReplies: json(row.suggested_replies),
    readAt: iso(row.read_at as Date | null),
    readDevice: row.read_device,
    snoozedUntil: iso(row.snoozed_until as Date | null),
    ...(deadline ? { nextRepingAt: iso(deadline) } : {}),
    createdAt: iso(row.created_at as Date)!,
    updatedAt: iso(row.updated_at as Date)!,
    seq: Number(row.last_seq),
  });
}

function encodeCursor(row: { updatedAt: string; id: string }): string {
  return Buffer.from(`${row.updatedAt}|${row.id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { updatedAt: Date; id: string } {
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const updatedAt = new Date(at ?? "");
  if (!id || !/^[0-9a-f-]{36}$/.test(id) || Number.isNaN(updatedAt.getTime())) throw new AgentsError("invalid_request");
  return { updatedAt, id };
}

export interface InboxChange {
  ownerId: string;
  seq: number;
}

/** One inbox write of a transaction: a source reports a condition, or reports it cleared. */
export type InboxWrite =
  | { type: "upsert"; input: InboxSourceUpsert; nextRepingAt?: Date }
  | { type: "resolve"; source: string; sourceRef: string };

/** Inbox rows already written in a transaction, their events not yet appended. */
export interface StagedInboxWrites {
  /**
   * Appends the events (this takes the event-sequence lock, the last lock of LIV-6): call it
   * after every other row write of the transaction. One entry per write, in the order given;
   * null where nothing changed.
   */
  publish(): Promise<Array<ActivityInboxItem | null>>;
}

export interface InboxService {
  /** A source reports a condition. Idempotent on `(source, sourceRef)`; returns null when nothing changed. */
  upsert(ownerId: string, input: InboxSourceUpsert): Promise<ActivityInboxItem | null>;
  /**
   * The inbox writes of a caller's transaction, rows only: every affected row is locked and
   * changed here, in `(source, sourceRef)` order, and no event is appended until `publish`.
   * A transaction with several inbox writes passes them all in one call.
   */
  stageIn(trx: Transaction<AgentsDatabase>, ownerId: string, writes: readonly InboxWrite[]): Promise<StagedInboxWrites>;
  /**
   * One upsert inside a caller's transaction, row and event together; the caller notifies after
   * commit. Only for a transaction's single inbox write, after its other row writes (else `stageIn`).
   */
  upsertIn(trx: Transaction<AgentsDatabase>, ownerId: string, input: InboxSourceUpsert, nextRepingAt?: Date): Promise<ActivityInboxItem | null>;
  /** One resolve inside a caller's transaction; the same rule as `upsertIn`. */
  resolveIn(trx: Transaction<AgentsDatabase>, ownerId: string, source: string, sourceRef: string): Promise<ActivityInboxItem | null>;
  /** A source reports the condition cleared. Returns null when there was no open item. */
  resolveBySource(ownerId: string, source: string, sourceRef: string): Promise<ActivityInboxItem | null>;
  /** Source refs of a source's open items (at most 1,000), for reconciling after a restart. */
  openSourceRefs(ownerId: string, source: string): Promise<string[]>;
  list(ownerId: string, query: InboxListQuery, includeNextRepingAt?: boolean): Promise<InboxListResponse>;
  counts(ownerId: string): Promise<InboxCounts>;
  get(ownerId: string, itemId: string): Promise<ActivityInboxItem>;
  act(ownerId: string, itemId: string, request: InboxActRequest): Promise<ActivityInboxItem>;
  markRead(ownerId: string, request: InboxMarkReadRequest): Promise<{ itemIds: string[] }>;
  /** Retention: resolved rows older than 30 days. */
  sweep(): Promise<number>;
}

export function createInboxService(options: {
  db: Kysely<AgentsDatabase>;
  now?: () => Date;
  /** Called after each committed change, outside the transaction. */
  onChange?: (change: InboxChange) => void;
  softCap?: number;
  hardCap?: number;
}): InboxService {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const softCap = options.softCap ?? INBOX_SOFT_CAP;
  const hardCap = options.hardCap ?? INBOX_HARD_CAP;
  const changed = (ownerId: string, seq: number) => {
    try {
      options.onChange?.({ ownerId, seq });
    } catch (error: unknown) {
      console.warn("[agents] inbox change listener failed:", error instanceof Error ? error.name : "unknown_error");
    }
  };

  async function openCount(trx: Transaction<AgentsDatabase> | Kysely<AgentsDatabase>, ownerId: string): Promise<number> {
    const row = await trx.selectFrom("agent_inbox_items").select(sql<string>`count(*)`.as("n"))
      .where("owner_id", "=", ownerId).where("state", "in", OPEN_STATES).executeTakeFirstOrThrow();
    return Number(row.n);
  }

  /**
   * Appends one item event. Lock order (LIV-6): the transaction already holds `row` and every
   * other inbox row it changes; nothing here or after it may lock a row it does not hold yet.
   */
  async function writeEvent(trx: Transaction<AgentsDatabase>, ownerId: string, row: Row, type: InboxEventType): Promise<ActivityInboxItem> {
    const seq = await appendAgentEvent(trx, {
      ownerId, type, subjectKind: "inbox_item", subjectId: row.id, revision: row.revision, at: now(),
      payload: { item: inboxItemFromRow({ ...row, last_seq: "0" }) },
      inboxNextRepingAt: repingDeadline(row),
    });
    // The published item carries its own position (the contract's `seq`), so a client that
    // got it from the stream can send it back as `upToSeq`. Same transaction, same lock.
    await sql`UPDATE agent_events SET payload = jsonb_set(payload, '{item,seq}', to_jsonb(${seq}::bigint)) WHERE seq = ${seq}`.execute(trx);
    // The row records its latest seq so "mark all read" can send `upToSeq`. Event first,
    // then this one-column write, both inside the transaction holding the sequence lock.
    const updated = await trx.updateTable("agent_inbox_items").set({ last_seq: seq }).where("id", "=", row.id)
      .returningAll().executeTakeFirstOrThrow();
    return inboxItemFromRow(updated);
  }

  /**
   * Above the soft cap the oldest `done`/`info` items resolve (rows only; the caller appends
   * their events). A victim another transaction holds is skipped, never waited for: the cap is
   * soft, and a writer waiting on a row here could deadlock with that row's own writer.
   */
  async function resolveSoftCapVictims(trx: Transaction<AgentsDatabase>, ownerId: string): Promise<Row[]> {
    const open = await openCount(trx, ownerId);
    if (open <= softCap) return [];
    const victims = await trx.selectFrom("agent_inbox_items").select("id")
      .where("owner_id", "=", ownerId).where("state", "in", OPEN_STATES).where("kind", "in", ["done", "info"])
      .orderBy("updated_at", "asc").orderBy("id", "asc").limit(open - softCap).forUpdate().skipLocked().execute();
    if (victims.length === 0) return [];
    const rows = await trx.updateTable("agent_inbox_items")
      .set({ state: "resolved", resolved_at: now(), updated_at: now(), revision: sql<number>`revision + 1` })
      .where("id", "in", victims.map((victim) => victim.id)).returningAll().execute();
    const position = new Map(victims.map((victim, index) => [victim.id, index]));
    return rows.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
  }

  /** The row write of an upsert. `reopening`: the write added an open item, so the caps apply. */
  async function upsertRow(trx: Transaction<AgentsDatabase>, ownerId: string, input: InboxSourceUpsert, nextRepingAt?: Date): Promise<{ row: Row | undefined; reopening: boolean }> {
      const at = now();
      validateMaybeInput(input);
      const existing = await trx.selectFrom("agent_inbox_items").select(["id", "state", "snoozed_until"])
        .where("owner_id", "=", ownerId).where("source", "=", input.source).where("source_ref", "=", input.sourceRef)
        .executeTakeFirst();
      const guess = input.kind === MAYBE_INPUT_KIND;
      if (guess && existing?.state === "dismissed" && existing.snoozed_until && new Date(existing.snoozed_until) > at) {
        return { row: undefined, reopening: false };
      }
      const reopening = !existing || !(OPEN_STATES as readonly string[]).includes(existing.state);
      if (reopening && (await openCount(trx, ownerId)) >= hardCap) {
        console.warn("[agents] inbox hard cap reached; source item rejected", input.source);
        throw new AgentsError("rate_limited");
      }
      const target = JSON.stringify(input.target);
      const actions = JSON.stringify(input.actions ?? (guess
        ? [{ type: "open", label: "Open pane" }, { type: "not_blocked", label: "Not blocked" }]
        : [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }]));
      const replies = JSON.stringify(input.suggestedReplies ?? []);
      // A watchdog updating the age of an open stall is still reporting the same episode.
      const timedDismissal = sql<boolean>`EXCLUDED.kind = ${MAYBE_INPUT_KIND} AND agent_inbox_items.state = 'dismissed'
        AND agent_inbox_items.snoozed_until IS NOT NULL`;
      const sameAttention = sql`NOT (${timedDismissal}) AND agent_inbox_items.kind = EXCLUDED.kind AND (
        CASE WHEN EXCLUDED.source = 'watchdog' AND EXCLUDED.kind = 'stalled'
          THEN agent_inbox_items.state NOT IN ('resolved','expired')
          ELSE agent_inbox_items.preview IS NOT DISTINCT FROM EXCLUDED.preview END)`;
      // INSERT … ON CONFLICT, never check-then-insert. The WHERE skips no-op updates, so a
      // source that re-reports the same condition writes nothing and emits no event. A
      // dismissed or snoozed item stays so while the source repeats the same condition.
      const row = await trx.insertInto("agent_inbox_items").values({
        id: randomUUID(), owner_id: ownerId, source: input.source, source_ref: input.sourceRef,
        kind: input.kind, state: "open", revision: 1, title: input.title, preview: input.preview ?? null,
        harness: input.harness ?? null, computer_id: input.computerId ?? null, target, actions, suggested_replies: replies,
        next_reping_at: input.source === "watchdog" && input.kind === "stalled" ? nextRepingAt ?? null : null,
        read_at: null, read_device: null, snoozed_until: null, last_seq: 0, created_at: at, updated_at: at, resolved_at: null,
      }).onConflict((conflict) => conflict.columns(["owner_id", "source", "source_ref"]).doUpdateSet({
        kind: sql`EXCLUDED.kind`, title: sql`EXCLUDED.title`, preview: sql`EXCLUDED.preview`,
        harness: sql`EXCLUDED.harness`, computer_id: sql`EXCLUDED.computer_id`, target: sql`EXCLUDED.target`,
        actions: sql`EXCLUDED.actions`, suggested_replies: sql`EXCLUDED.suggested_replies`,
        snoozed_until: sql`CASE WHEN ${timedDismissal} THEN NULL ELSE agent_inbox_items.snoozed_until END`,
        state: sql`CASE WHEN agent_inbox_items.state IN ('dismissed','snoozed')
          AND ${sameAttention}
          THEN agent_inbox_items.state ELSE 'open' END`,
        next_reping_at: sql`CASE WHEN NOT (${sameAttention}) THEN EXCLUDED.next_reping_at
          WHEN agent_inbox_items.read_at IS NOT NULL THEN NULL
          ELSE COALESCE(agent_inbox_items.next_reping_at, EXCLUDED.next_reping_at) END`,
        read_at: sql`CASE WHEN ${sameAttention}
          THEN agent_inbox_items.read_at ELSE NULL END`,
        resolved_at: sql`CASE WHEN agent_inbox_items.state IN ('dismissed','snoozed')
          AND ${sameAttention}
          THEN agent_inbox_items.resolved_at ELSE NULL END`,
        revision: sql`agent_inbox_items.revision + 1`,
        updated_at: sql`EXCLUDED.updated_at`,
      }).where(sql<boolean>`(NOT (${timedDismissal}) OR agent_inbox_items.snoozed_until <= EXCLUDED.updated_at)
        AND ((agent_inbox_items.kind, agent_inbox_items.title, agent_inbox_items.preview, agent_inbox_items.harness,
          agent_inbox_items.computer_id, agent_inbox_items.target, agent_inbox_items.actions, agent_inbox_items.suggested_replies)
        IS DISTINCT FROM (EXCLUDED.kind, EXCLUDED.title, EXCLUDED.preview, EXCLUDED.harness, EXCLUDED.computer_id,
          EXCLUDED.target, EXCLUDED.actions, EXCLUDED.suggested_replies)
        OR (agent_inbox_items.state = 'open' AND agent_inbox_items.read_at IS NULL
          AND agent_inbox_items.next_reping_at IS NULL AND EXCLUDED.next_reping_at IS NOT NULL)
        OR agent_inbox_items.state IN ('resolved','expired') OR (${timedDismissal}))`))
        .returningAll().executeTakeFirst();
      return { row, reopening };
  }

  async function resolveRow(trx: Transaction<AgentsDatabase>, ownerId: string, source: string, sourceRef: string): Promise<Row | undefined> {
    return trx.updateTable("agent_inbox_items")
      .set({ state: "resolved", resolved_at: now(), updated_at: now(), revision: sql<number>`revision + 1` })
      .where("owner_id", "=", ownerId).where("source", "=", source).where("source_ref", "=", sourceRef)
      .where("state", "in", OPEN_STATES).returningAll().executeTakeFirst();
  }

  async function stageIn(trx: Transaction<AgentsDatabase>, ownerId: string, rawWrites: readonly InboxWrite[]): Promise<StagedInboxWrites> {
    const writes = rawWrites.map((write) => (write.type === "upsert" ? { ...write, input: InboxSourceUpsertSchema.parse(write.input) } : write));
    const keys = writes.map((write) => (write.type === "upsert" ? [write.input.source, write.input.sourceRef] : [write.source, write.sourceRef]) as [string, string]);
    // One row order for every writer (LIV-6): two transactions that touch the same items
    // lock them in the same sequence, whatever order their callers listed them in.
    const order = writes.map((_, index) => index).sort((a, b) => {
      const [left, right] = [keys[a]!, keys[b]!];
      if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
      if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
      return a - b;
    });
    // `write` is the caller's index; -1 for a soft-cap victim.
    const pending: Array<{ row: Row; type: InboxEventType; write: number }> = [];
    let grew = false;
    for (const index of order) {
      const write = writes[index]!;
      if (write.type === "upsert") {
        const { row, reopening } = await upsertRow(trx, ownerId, write.input, write.nextRepingAt);
        if (!row) continue;
        pending.push({ row, type: "inbox.item.upserted", write: index });
        grew ||= reopening;
      } else {
        const row = await resolveRow(trx, ownerId, write.source, write.sourceRef);
        if (row) pending.push({ row, type: "inbox.item.resolved", write: index });
      }
    }
    pending.sort((a, b) => a.write - b.write);
    // The cap may resolve an item written above; its events then follow in that order.
    if (grew) for (const row of await resolveSoftCapVictims(trx, ownerId)) pending.push({ row, type: "inbox.item.resolved", write: -1 });
    let published: Promise<Array<ActivityInboxItem | null>> | null = null;
    return {
      publish: () => (published ??= (async () => {
        const rowOf: Array<string | null> = writes.map(() => null);
        const latest = new Map<string, ActivityInboxItem>();
        for (const event of pending) {
          if (event.write >= 0) rowOf[event.write] = event.row.id;
          // Each write answers with its item's final state (the cap may have resolved it).
          latest.set(event.row.id, await writeEvent(trx, ownerId, event.row, event.type));
        }
        return rowOf.map((id) => (id === null ? null : latest.get(id) ?? null));
      })()),
    };
  }

  async function upsertIn(trx: Transaction<AgentsDatabase>, ownerId: string, input: InboxSourceUpsert, nextRepingAt?: Date): Promise<ActivityInboxItem | null> {
    const [item] = await (await stageIn(trx, ownerId, [{ type: "upsert", input, nextRepingAt }])).publish();
    return item ?? null;
  }

  async function resolveIn(trx: Transaction<AgentsDatabase>, ownerId: string, source: string, sourceRef: string): Promise<ActivityInboxItem | null> {
    const [item] = await (await stageIn(trx, ownerId, [{ type: "resolve", source, sourceRef }])).publish();
    return item ?? null;
  }

  return {
    async upsert(ownerId, rawInput) {
      const result = await db.transaction().execute((trx) => upsertIn(trx, ownerId, rawInput));
      if (result) changed(ownerId, result.seq);
      return result;
    },
    stageIn,
    upsertIn,
    resolveIn,

    async resolveBySource(ownerId, source, sourceRef) {
      const result = await db.transaction().execute((trx) => resolveIn(trx, ownerId, source, sourceRef));
      if (result) changed(ownerId, result.seq);
      return result;
    },

    async openSourceRefs(ownerId, source) {
      const rows = await db.selectFrom("agent_inbox_items").select("source_ref").where("owner_id", "=", ownerId)
        .where("source", "=", source).where("state", "in", OPEN_STATES).limit(1_000).execute();
      return rows.map((row) => row.source_ref);
    },

    async list(ownerId, query, includeNextRepingAt) {
      const at = now();
      // The head is read before the rows, so a client resuming the stream from it
      // can only see an event twice (deduped by revision), never miss one.
      const head = await db.selectFrom("agent_events").select(sql<string | null>`max(seq)`.as("seq"))
        .where("owner_id", "=", ownerId).executeTakeFirst();
      let builder = db.selectFrom("agent_inbox_items").selectAll().where("owner_id", "=", ownerId)
        .where((eb) => eb.or([
          eb("state", "=", "open"),
          eb.and([eb("state", "=", "snoozed"), eb("snoozed_until", "<=", at)]),
        ]));
      if (query.filter !== "all") {
        const sources = query.filter === "rabbits" ? ["rabbit"] : query.filter === "computers" ? ["computer"] : null;
        builder = sources ? builder.where("source", "in", sources) : builder.where("source", "not in", ["rabbit", "computer"]);
      }
      if (query.cursor) {
        const cursor = decodeCursor(query.cursor);
        builder = builder.where((eb) => eb.or([
          eb("updated_at", "<", cursor.updatedAt),
          eb.and([eb("updated_at", "=", cursor.updatedAt), eb("id", "<", cursor.id)]),
        ]));
      }
      const rows = await builder.orderBy("updated_at", "desc").orderBy("id", "desc").limit(query.limit + 1).execute();
      const items = rows.slice(0, query.limit).map((row) => inboxItemFromRow(row, includeNextRepingAt));
      const last = items.at(-1);
      return {
        items,
        nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
        counts: { ...(await this.counts(ownerId)), seq: Number(head?.seq ?? 0) },
      };
    },

    async counts(ownerId) {
      const at = now();
      // Head first (as list does): counts newer than the seq only replay an event; the reverse loses one.
      const head = await db.selectFrom("agent_events").select(sql<string | null>`max(seq)`.as("seq"))
        .where("owner_id", "=", ownerId).executeTakeFirst();
      const rows = await db.selectFrom("agent_inbox_items").select(["source", "kind", sql<string>`count(*)`.as("n")])
        .where("owner_id", "=", ownerId)
        .where((eb) => eb.or([eb("state", "=", "open"), eb.and([eb("state", "=", "snoozed"), eb("snoozed_until", "<=", at)])]))
        .groupBy(["source", "kind"]).execute();
      const byFilter: Record<InboxFilter, number> = { all: 0, agents: 0, rabbits: 0, computers: 0 };
      let needsYou = 0;
      for (const row of rows) {
        const n = Number(row.n);
        byFilter.all += n;
        byFilter[inboxFilterOf(row.source)] += n;
        if (isNeedsYou(row.kind)) needsYou += n;
      }
      return { needsYou, open: byFilter.all, byFilter, seq: Number(head?.seq ?? 0) };
    },

    async get(ownerId, itemId) {
      const row = await db.selectFrom("agent_inbox_items").selectAll().where("owner_id", "=", ownerId).where("id", "=", itemId).executeTakeFirst();
      if (!row) throw new AgentsError("not_found");
      return inboxItemFromRow(row);
    },

    async act(ownerId, itemId, request) {
      const at = now();
      const result = await db.transaction().execute(async (trx) => {
        const base = trx.updateTable("agent_inbox_items").where("owner_id", "=", ownerId).where("id", "=", itemId)
          // Revision-checked in the write itself (READ COMMITTED safe).
          .where("revision", "=", request.baseRevision);
        let row: Row | undefined;
        switch (request.type) {
          case "not_blocked":
            row = await base.set({ state: "dismissed", resolved_at: at, updated_at: at,
              snoozed_until: new Date(at.getTime() + MAYBE_INPUT_SUPPRESSION_MS), revision: sql<number>`revision + 1` })
              .where("source", "=", "watchdog").where("kind", "=", MAYBE_INPUT_KIND)
              .where(eb => eb.or([eb("state", "=", "open"), eb.and([eb("state", "=", "snoozed"), eb("snoozed_until", "<=", at)])]))
              .returningAll().executeTakeFirst();
            break;
          case "dismiss":
            row = await base.set({ state: "dismissed", snoozed_until: null, resolved_at: at, updated_at: at, revision: sql<number>`revision + 1` })
              .where("state", "in", OPEN_STATES).returningAll().executeTakeFirst();
            break;
          case "snooze":
            row = await base.set({ state: "snoozed", snoozed_until: new Date(at.getTime() + request.hours * 3_600_000), updated_at: at, revision: sql<number>`revision + 1` })
              .where("state", "in", OPEN_STATES).returningAll().executeTakeFirst();
            break;
          case "reopen":
            row = await base.where(sql<boolean>`NOT (kind = ${MAYBE_INPUT_KIND} AND state = 'dismissed'
                AND snoozed_until IS NOT NULL AND snoozed_until > ${at})`)
              .set({ state: "open", snoozed_until: null, resolved_at: null, updated_at: at, revision: sql<number>`revision + 1` })
              .where("state", "in", ["dismissed", "snoozed"]).returningAll().executeTakeFirst();
            break;
          case "resolve":
            row = await base.set({ state: "resolved", resolved_at: at, updated_at: at, revision: sql<number>`revision + 1` })
              .where("state", "in", OPEN_STATES).returningAll().executeTakeFirst();
            break;
          case "nudge":
          case "interrupt":
            // Terminal verbs, not inbox writes: the route runs them (routes/inbox.ts).
            throw new AgentsError("invalid_request");
          default: {
            const exhaustive: never = request;
            throw new AgentsError("invalid_request", exhaustive);
          }
        }
        if (!row) {
          const exists = await trx.selectFrom("agent_inbox_items").select(["revision", "source", "kind"]).where("owner_id", "=", ownerId).where("id", "=", itemId).executeTakeFirst();
          if (exists && request.type === "not_blocked" && (exists.source !== "watchdog" || exists.kind !== MAYBE_INPUT_KIND)) {
            throw new AgentsError("invalid_request");
          }
          throw new AgentsError(exists ? "stale_revision" : "not_found");
        }
        const type = row.state === "open" || row.state === "snoozed" ? "inbox.item.upserted" : "inbox.item.resolved";
        return writeEvent(trx, ownerId, row, type);
      });
      changed(ownerId, result.seq);
      return result;
    },

    async markRead(ownerId, request) {
      const at = now();
      const result = await db.transaction().execute(async (trx) => {
        // Locked in the row order every multi-row writer uses (see `stageIn`), then changed.
        let due = trx.selectFrom("agent_inbox_items").select("id")
          .where("owner_id", "=", ownerId).where("read_at", "is", null).where("state", "in", OPEN_STATES);
        if (request.itemIds) due = due.where("id", "in", request.itemIds.length ? request.itemIds : ["00000000-0000-0000-0000-000000000000"]);
        if (request.upToSeq !== undefined) due = due.where("last_seq", "<=", String(request.upToSeq));
        const locked = (await due.orderBy("source").orderBy("source_ref").forUpdate().execute()).map((row) => row.id);
        if (locked.length === 0) return { itemIds: locked, seq: null };
        // `read_at IS NULL` again: a row read by someone else while this waited for its lock stays theirs.
        const rows = await trx.updateTable("agent_inbox_items").set({ read_at: at, read_device: request.device, next_reping_at: null })
          .where("id", "in", locked).where("read_at", "is", null).returning("id").execute();
        const itemIds = rows.map((row) => row.id);
        if (itemIds.length === 0) return { itemIds, seq: null };
        // Every changed item reaches the other devices: bounded batches of 200 (payload cap).
        let seq = 0;
        for (let start = 0; start < itemIds.length; start += 200) {
          seq = await appendAgentEvent(trx, {
            ownerId, type: "inbox.read", subjectKind: "owner", subjectId: ownerId, revision: 0, at,
            payload: { itemIds: itemIds.slice(start, start + 200), readAt: at.toISOString(), device: request.device },
          });
        }
        return { itemIds: itemIds.slice(0, 2_000), seq };
      });
      if (result.seq !== null) changed(ownerId, result.seq);
      return { itemIds: result.itemIds };
    },

    async sweep() {
      const cutoff = new Date(now().getTime() - RESOLVED_RETENTION_DAYS * 86_400_000);
      const deleted = await db.deleteFrom("agent_inbox_items").where("state", "in", ["resolved", "dismissed", "expired"])
        .where("resolved_at", "<", cutoff).returning("id").execute();
      return deleted.length;
    },
  };
}
