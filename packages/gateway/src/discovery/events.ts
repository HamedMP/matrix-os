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
 * Each row records its transaction id (column default); readers only return events from
 * transactions older than every transaction still running, so a cursor never passes an
 * event that commits later. No lock is taken, so writers cannot deadlock on events.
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

export async function listDiscoveryEvents(db: DiscoveryDb, programmeId: string, after: number, limit = DISCOVERY_EVENT_PAGE_MAX): Promise<DiscoveryEventPage> {
  const bounded = Math.min(Math.max(limit, 1), DISCOVERY_EVENT_PAGE_MAX);
  const [rows, watermark] = await Promise.all([
    db.selectFrom("discovery_events").selectAll().where("programme_id", "=", programmeId).where("seq", ">", String(after))
      .where(sql<boolean>`tx < pg_snapshot_xmin(pg_current_snapshot())`).orderBy("seq", "asc").limit(bounded).execute(),
    db.selectFrom("discovery_event_watermarks").select("pruned_through").where("programme_id", "=", programmeId).executeTakeFirst(),
  ]);
  const items: DiscoveryEvent[] = rows.map((row) => ({
    seq: Number(row.seq),
    programmeId: row.programme_id,
    type: row.type as DiscoveryEventType,
    payload: (typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload) as DiscoveryEvent["payload"],
    at: new Date(row.at).toISOString(),
  }));
  const prunedThrough = watermark ? Number(watermark.pruned_through) : 0;
  return { items, cursor: items.at(-1)?.seq ?? after, gap: after < prunedThrough };
}

/**
 * Deletes events older than 30 days, then any beyond the newest 100k per
 * programme, and records how far each programme was pruned so a reader
 * resuming from an older cursor learns about the gap instead of skipping it.
 */
export async function pruneDiscoveryEvents(db: DiscoveryDb, now: Date): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const cutoff = new Date(now.getTime() - EVENT_RETENTION_MS);
    const expired = await trx.deleteFrom("discovery_events").where("at", "<", cutoff).returning(["programme_id", "seq"]).execute();
    const overflow = await trx
      .deleteFrom("discovery_events")
      .where("seq", "in", (qb) =>
        qb
          .selectFrom((inner) =>
            inner
              .selectFrom("discovery_events")
              .select(["seq", (eb) => eb.fn.agg<number>("row_number").over((ob) => ob.partitionBy("programme_id").orderBy("seq", "desc")).as("rn")])
              .as("ranked"),
          )
          .select("ranked.seq")
          .where("ranked.rn", ">", EVENT_MAX_PER_PROGRAMME),
      )
      .returning(["programme_id", "seq"])
      .execute();
    const highest = new Map<string, number>();
    for (const row of [...expired, ...overflow]) highest.set(row.programme_id, Math.max(highest.get(row.programme_id) ?? 0, Number(row.seq)));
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
