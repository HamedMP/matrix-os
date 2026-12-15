import {
  DISCOVERY_EVENT_PAGE_MAX,
  DiscoveryEventPayloadSchema,
  type DiscoveryEvent,
  type DiscoveryEventPage,
  type DiscoveryEventType,
} from "@matrix-os/contracts/discovery";
import { sql } from "kysely";
import type { DiscoveryDb, DiscoveryTrx } from "./database.js";

export const EVENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const EVENT_MAX_PER_PROGRAMME = 100_000;

/**
 * Appends inside the caller's transaction, so the event commits with the write it describes.
 * No lock is taken, so writers cannot deadlock on events. The row has no public position yet:
 * insert order (`seq`) and commit order can differ, so `numberDiscoveryEvents` assigns the
 * position readers page by (`cursor_seq`) after commit.
 */
export async function appendDiscoveryEvent(
  trx: DiscoveryTrx,
  programmeId: string,
  type: DiscoveryEventType,
  payload: Record<string, string | number | null>,
  at: Date,
): Promise<void> {
  const parsed = DiscoveryEventPayloadSchema.parse(payload);
  await trx.insertInto("discovery_events").values({ programme_id: programmeId, type, payload: JSON.stringify(parsed), at }).execute();
}

export type DiscoveryEventListener = (event: DiscoveryEvent) => void;

/** Rows whose writing transaction is older than every transaction still running: none of those can add another row. */
const settled = sql<boolean>`tx < pg_snapshot_xmin(pg_current_snapshot())`;

/**
 * Gives settled events their public position. One numberer per programme at a time (advisory
 * lock, taken in a transaction that holds nothing else, so it cannot join a writer deadlock).
 * Every row still unnumbered, or not yet written, belongs to a transaction at least as new as
 * the snapshot's oldest running one, so it is numbered later and above: a position, once
 * visible, never gains a lower neighbour. Numbering continues from the highest position ever
 * given, including pruned ones.
 */
async function numberDiscoveryEvents(db: DiscoveryDb, programmeId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`discovery_events:${programmeId}`}))`.execute(trx);
    await sql`
      WITH base AS (
        SELECT greatest(
          coalesce((SELECT max(cursor_seq) FROM discovery_events WHERE programme_id = ${programmeId}), 0),
          coalesce((SELECT pruned_through FROM discovery_event_watermarks WHERE programme_id = ${programmeId}), 0)
        ) AS last
      ),
      ready AS (
        SELECT seq, row_number() OVER (ORDER BY tx, seq) AS rn
        FROM discovery_events
        WHERE programme_id = ${programmeId} AND cursor_seq IS NULL AND ${settled}
      )
      UPDATE discovery_events AS e SET cursor_seq = base.last + ready.rn
      FROM ready, base
      WHERE e.seq = ready.seq AND e.cursor_seq IS NULL
    `.execute(trx);
  });
}

export async function listDiscoveryEvents(db: DiscoveryDb, programmeId: string, after: number, limit = DISCOVERY_EVENT_PAGE_MAX): Promise<DiscoveryEventPage> {
  const bounded = Math.min(Math.max(limit, 1), DISCOVERY_EVENT_PAGE_MAX);
  const pending = await db.selectFrom("discovery_events").select("seq").where("programme_id", "=", programmeId).where("cursor_seq", "is", null).where(settled).limit(1).executeTakeFirst();
  if (pending) await numberDiscoveryEvents(db, programmeId);
  // The watermark and page must share a snapshot. Keep the watermark row even
  // if retention removed the entire page.
  const watermark = db.selectNoFrom(
    db.selectFrom("discovery_event_watermarks").select("pruned_through").where("programme_id", "=", programmeId).as("pruned_through"),
  ).as("watermark");
  const page = db.selectFrom("discovery_events").select(["cursor_seq", "type", "payload", "at"])
    .where("programme_id", "=", programmeId).where("cursor_seq", ">", String(after))
    .orderBy("cursor_seq", "asc").limit(bounded).as("page");
  const rows = await db.selectFrom(watermark).leftJoin(page, (join) => join.onTrue())
    .selectAll()
    .orderBy("page.cursor_seq", "asc")
    .execute();
  const items: DiscoveryEvent[] = [];
  for (const row of rows) {
    if (row.at === null) continue;
    const type = row.type as DiscoveryEventType;
    const payload = (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as DiscoveryEvent["payload"];
    const at = new Date(row.at).toISOString();
    // Older rows can still carry session IDs. Only the interview and its UTC day
    // are public. Keep the precise event timestamp in storage for retention.
    const sessionEvent = type === "session.state" || type === "session.shared";
    items.push({
      seq: Number(row.cursor_seq),
      programmeId,
      type,
      payload: sessionEvent ? { interviewId: payload.interviewId ?? null } : payload,
      at: sessionEvent ? `${at.slice(0, 10)}T00:00:00.000Z` : at,
    });
  }
  const prunedThrough = Number(rows[0]?.pruned_through ?? 0);
  return { items, cursor: items.at(-1)?.seq ?? after, gap: after < prunedThrough };
}

/**
 * Deletes events older than 30 days, then any beyond the newest 100k per
 * programme, and records how far each programme was pruned so a reader
 * resuming from an older cursor learns about the gap instead of skipping it.
 * Events are numbered first (nobody may have read them), and only numbered
 * events are deleted, so the watermark and the cursor share one numbering.
 */
export async function pruneDiscoveryEvents(db: DiscoveryDb, now: Date): Promise<number> {
  const unnumbered = await db.selectFrom("discovery_events").select("programme_id").distinct().where("cursor_seq", "is", null).execute();
  for (const row of unnumbered) await numberDiscoveryEvents(db, row.programme_id);
  return db.transaction().execute(async (trx) => {
    const cutoff = new Date(now.getTime() - EVENT_RETENTION_MS);
    const expired = await trx.deleteFrom("discovery_events").where("at", "<", cutoff).where("cursor_seq", "is not", null).returning(["programme_id", "cursor_seq"]).execute();
    const overflow = await trx
      .deleteFrom("discovery_events")
      .where("seq", "in", (qb) =>
        qb
          .selectFrom((inner) =>
            inner
              .selectFrom("discovery_events")
              .select(["seq", (eb) => eb.fn.agg<number>("row_number").over((ob) => ob.partitionBy("programme_id").orderBy("cursor_seq", "desc")).as("rn")])
              .where("cursor_seq", "is not", null)
              .as("ranked"),
          )
          .select("ranked.seq")
          .where("ranked.rn", ">", EVENT_MAX_PER_PROGRAMME),
      )
      .returning(["programme_id", "cursor_seq"])
      .execute();
    const highest = new Map<string, number>();
    for (const row of [...expired, ...overflow]) highest.set(row.programme_id, Math.max(highest.get(row.programme_id) ?? 0, Number(row.cursor_seq)));
    for (const [programmeId, seq] of highest) {
      await trx
        .insertInto("discovery_event_watermarks")
        .values({ programme_id: programmeId, pruned_through: seq })
        .onConflict((oc) => oc.column("programme_id").doUpdateSet((eb) => ({ pruned_through: eb.fn("greatest", [eb.ref("discovery_event_watermarks.pruned_through"), eb.ref("excluded.pruned_through")]) })))
        .execute();
    }
    return expired.length + overflow.length;
  });
}
