/**
 * The only writer of `office_home_items` (spec 2788 §4 Linearizability).
 * `pin` and `remove` are single revision-checked UPDATEs; `touch` and
 * `import` are idempotent upserts. Eviction runs in the same transaction as
 * the write that grew the table. No network or filesystem call happens inside
 * a transaction here.
 */
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { sql, type Selectable } from "kysely";
import {
  OFFICE_HOME_MAX_ROWS,
  type OfficeActor, type OfficeAnchor, type OfficeApp, type OfficeHomeItem, type OfficeHomeTouchIntent, type OfficeSource,
} from "@matrix-os/contracts/office-home";
import type { OfficeHomeDatabase, OfficeHomeDb, OfficeHomeTrx } from "./database.js";
import { OfficeHomeError } from "./errors.js";
import type { OfficeHomeKeyset } from "./cursor.js";

type Row = Selectable<OfficeHomeDatabase["office_home_items"]>;

/** A removed row is kept this long for its undo, then deleted by the next touch. */
export const OFFICE_HOME_REMOVED_TTL_MS = 30_000;

export const OFFICE_SOURCE_LABELS: Record<OfficeSource, string> = {
  this_computer: "This computer",
  matrix_home: "Matrix home",
  drive: "Drive",
  org_drive: "Org drive",
  shared: "Shared",
};

/** A stored row, before the per-response `state` reconciliation of the service. */
export type OfficeHomeRecord = Omit<OfficeHomeItem, "state" | "revisionCount" | "trackChanges">;

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toRecord(row: Row): OfficeHomeRecord {
  const by: OfficeActor | null = row.last_edited_by_kind
    ? { kind: row.last_edited_by_kind as OfficeActor["kind"], label: row.last_edited_by_label ?? "" }
    : null;
  return {
    id: row.id,
    app: row.app as OfficeApp,
    path: row.path,
    name: row.name,
    source: row.source as OfficeSource,
    sourceLabel: row.source_label,
    lastOpenedAt: iso(row.last_opened_at) as string,
    lastEditedAt: iso(row.last_edited_at),
    lastEditedBy: by,
    pinnedAt: iso(row.pinned_at),
    anchor: (typeof row.anchor === "string" ? JSON.parse(row.anchor) : row.anchor) as OfficeAnchor | null,
    revision: Number(row.revision),
  };
}

export interface OfficeHomeTouch {
  ownerId: string;
  app: OfficeApp;
  path: string;
  source: OfficeSource;
  anchor?: OfficeAnchor | undefined;
  /** What the touch records; `open` when omitted. See `OfficeHomeTouchIntentSchema`. */
  intent?: OfficeHomeTouchIntent | undefined;
  /** With `open`: the open also changed the file. A `save` always records an edit. */
  edited?: boolean | undefined;
  /** Who edited, for a `save` or an edited `open`; the owner when omitted. */
  by?: OfficeActor | undefined;
  at?: Date;
}

const OWNER_ACTOR: OfficeActor = { kind: "owner", label: "You" };

export interface OfficeHomePage { records: OfficeHomeRecord[]; last: OfficeHomeKeyset | null; hasMore: boolean }

export class OfficeHomeRepository {
  constructor(private readonly db: OfficeHomeDb, private readonly clock: () => Date = () => new Date()) {}

  /** Recent (newest open first) or Pinned (newest pin first), one keyset page. */
  async page(ownerId: string, app: OfficeApp, view: "recent" | "pinned", options: { after?: OfficeHomeKeyset; limit: number; source?: OfficeSource }): Promise<OfficeHomePage> {
    const sortColumn = view === "pinned" ? "pinned_at" : "last_opened_at";
    let query = this.db.selectFrom("office_home_items").selectAll()
      .where("owner_id", "=", ownerId).where("app", "=", app).where("removed_at", "is", null);
    if (view === "pinned") query = query.where("pinned_at", "is not", null);
    if (options.source) query = query.where("source", "=", options.source);
    if (options.after) {
      const after = options.after;
      query = query.where((eb) => eb.or([
        eb(sortColumn, "<", after.at),
        eb.and([eb(sortColumn, "=", after.at), eb("id", "<", after.id)]),
      ]));
    }
    const rows = await query.orderBy(sortColumn, "desc").orderBy("id", "desc").limit(options.limit + 1).execute();
    const hasMore = rows.length > options.limit;
    const records = rows.slice(0, options.limit).map(toRecord);
    const tail = records.at(-1);
    const last = hasMore && tail ? { at: (view === "pinned" ? tail.pinnedAt : tail.lastOpenedAt) as string, id: tail.id } : null;
    return { records, last, hasMore };
  }

  async countPinned(ownerId: string, app: OfficeApp): Promise<number> {
    const row = await this.db.selectFrom("office_home_items").select(sql<string>`count(*)`.as("n"))
      .where("owner_id", "=", ownerId).where("app", "=", app)
      .where("removed_at", "is", null).where("pinned_at", "is not", null).executeTakeFirst();
    return Number(row?.n ?? 0);
  }

  /**
   * Records an open or a save of (owner, app, path); an `anchor` touch goes to
   * {@link moveAnchor}. Upserts the row, bumps its revision and clears a
   * removal, so reopening (or saving) a removed file brings it back. Only an
   * `open` moves the row in Recent: a `save` keeps `last_opened_at` and records
   * the edit and who made it. In the same transaction, rows beyond
   * {@link OFFICE_HOME_MAX_ROWS} are evicted, oldest unpinned first. The
   * touched row is never evicted.
   */
  async touch(input: OfficeHomeTouch): Promise<OfficeHomeRecord> {
    const at = input.at ?? this.clock();
    const intent = input.intent ?? "open";
    if (intent === "anchor") return this.moveAnchor(input, at);
    const name = posix.basename(input.path).slice(0, 255);
    const by = intent === "save" || input.edited === true ? (input.by ?? OWNER_ACTOR) : null;
    return this.db.transaction().execute(async (trx) => {
      await lockOwnerApp(trx, input.ownerId, input.app);
      const row = await trx.insertInto("office_home_items").values({
        owner_id: input.ownerId, id: randomUUID(), app: input.app, path: input.path, name,
        source: input.source, source_label: OFFICE_SOURCE_LABELS[input.source],
        last_opened_at: at, last_edited_at: by ? at : null,
        last_edited_by_kind: by?.kind ?? null, last_edited_by_label: by?.label ?? null,
        anchor: input.anchor ? JSON.stringify(input.anchor) : null,
        created_at: at, updated_at: at,
      }).onConflict((oc) => oc.columns(["owner_id", "app", "path"]).doUpdateSet((eb) => ({
        name, source: input.source, source_label: OFFICE_SOURCE_LABELS[input.source],
        last_opened_at: intent === "open" ? at : eb.ref("office_home_items.last_opened_at"),
        last_edited_at: by ? at : eb.ref("office_home_items.last_edited_at"),
        last_edited_by_kind: by ? by.kind : eb.ref("office_home_items.last_edited_by_kind"),
        last_edited_by_label: by ? by.label : eb.ref("office_home_items.last_edited_by_label"),
        anchor: input.anchor ? JSON.stringify(input.anchor) : eb.ref("office_home_items.anchor"),
        // A removed row comes back unpinned; a live row keeps its pin.
        pinned_at: sql`CASE WHEN office_home_items.removed_at IS NULL THEN office_home_items.pinned_at ELSE NULL END`,
        removed_at: null,
        revision: sql`office_home_items.revision + 1`,
        updated_at: at,
      }))).returningAll().executeTakeFirstOrThrow();
      await evict(trx, input.ownerId, input.app, row.id);
      // Removed rows outlive their undo window by a margin, then go.
      await trx.deleteFrom("office_home_items")
        .where("owner_id", "=", input.ownerId).where("app", "=", input.app)
        .where("removed_at", "<", new Date(at.getTime() - OFFICE_HOME_REMOVED_TTL_MS)).execute();
      return toRecord(row);
    });
  }

  /**
   * Records where the owner left a file: one UPDATE of the anchor of a live
   * row. Nothing is reordered, created or brought back from a removal, so an
   * anchor that lands after another file's open cannot move Recent. A file
   * with no live row is `not_found`.
   */
  private async moveAnchor(input: OfficeHomeTouch, at: Date): Promise<OfficeHomeRecord> {
    if (!input.anchor) throw new OfficeHomeError("invalid_request");
    const row = await this.db.updateTable("office_home_items")
      .set({ anchor: JSON.stringify(input.anchor), revision: sql`revision + 1`, updated_at: at })
      .where("owner_id", "=", input.ownerId).where("app", "=", input.app).where("path", "=", input.path)
      .where("removed_at", "is", null)
      .returningAll().executeTakeFirst();
    if (!row) throw new OfficeHomeError("not_found");
    return toRecord(row);
  }

  /** Pins or unpins one live row, only at `baseRevision`. */
  async pin(ownerId: string, app: OfficeApp, id: string, pinned: boolean, baseRevision: number): Promise<OfficeHomeRecord> {
    const at = this.clock();
    const row = await this.db.updateTable("office_home_items")
      .set({ pinned_at: pinned ? at : null, revision: sql`revision + 1`, updated_at: at })
      .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id)
      .where("revision", "=", baseRevision).where("removed_at", "is", null)
      .returningAll().executeTakeFirst();
    if (row) return toRecord(row);
    throw new OfficeHomeError(await this.missOrConflict(ownerId, app, id));
  }

  /** Removes one live row from Recent, only at `baseRevision`. A repeated remove never refreshes the tombstone. */
  async remove(ownerId: string, app: OfficeApp, id: string, baseRevision: number): Promise<number> {
    const at = this.clock();
    const row = await this.db.updateTable("office_home_items")
      .set({ removed_at: at, revision: sql`revision + 1`, updated_at: at })
      .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id)
      .where("revision", "=", baseRevision).where("removed_at", "is", null)
      .returning("revision").executeTakeFirst();
    if (row) return Number(row.revision);
    throw new OfficeHomeError(await this.missOrConflict(ownerId, app, id));
  }

  /**
   * Undoes a remove (the 5 s undo of spec 2788 §4), only at `baseRevision`:
   * the row comes back with its pin and its place in Recent (same opened time).
   */
  async restore(ownerId: string, app: OfficeApp, id: string, baseRevision: number): Promise<OfficeHomeRecord> {
    const at = this.clock();
    const row = await this.db.updateTable("office_home_items")
      .set({ removed_at: null, revision: sql`revision + 1`, updated_at: at })
      .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id)
      .where("revision", "=", baseRevision).where("removed_at", "is not", null)
      .returningAll().executeTakeFirst();
    if (row) return toRecord(row);
    const current = await this.db.selectFrom("office_home_items").select(["removed_at"])
      .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id).executeTakeFirst();
    throw new OfficeHomeError(!current ? "not_found" : "conflict");
  }

  /**
   * The one-time migration of an app's JSON recents slot. One INSERT … ON
   * CONFLICT DO NOTHING, so two windows importing at once insert each row
   * once and an existing row is never overwritten.
   */
  async import(ownerId: string, app: OfficeApp, entries: readonly { path: string; openedAt: string; source?: OfficeSource | undefined }[]): Promise<number> {
    if (entries.length === 0) return 0;
    const now = this.clock();
    const seen = new Set<string>();
    const values = entries.filter((entry) => !seen.has(entry.path) && seen.add(entry.path)).map((entry) => {
      const source = entry.source ?? "matrix_home";
      return {
        owner_id: ownerId, id: randomUUID(), app, path: entry.path, name: posix.basename(entry.path).slice(0, 255),
        source, source_label: OFFICE_SOURCE_LABELS[source],
        // Stored at millisecond precision like every other write, so keyset cursors (built from
        // JavaScript dates) never skip rows that share a sub-millisecond timestamp.
        last_opened_at: new Date(entry.openedAt), created_at: now, updated_at: now,
      };
    });
    return this.db.transaction().execute(async (trx) => {
      await lockOwnerApp(trx, ownerId, app);
      const inserted = await trx.insertInto("office_home_items").values(values)
        .onConflict((oc) => oc.columns(["owner_id", "app", "path"]).doNothing())
        .returning("id").execute();
      await evict(trx, ownerId, app, null);
      return inserted.length;
    });
  }

  private async missOrConflict(ownerId: string, app: OfficeApp, id: string): Promise<"not_found" | "conflict"> {
    const current = await this.db.selectFrom("office_home_items").select(["removed_at"])
      .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id).executeTakeFirst();
    return !current || current.removed_at !== null ? "not_found" : "conflict";
  }
}

/**
 * Serializes the writes that can grow one owner's app list (touch, import), so
 * two concurrent inserts near the cap cannot both see room and leave it over.
 * Held until the transaction ends; taken before any row is written.
 */
async function lockOwnerApp(trx: OfficeHomeTrx, ownerId: string, app: OfficeApp): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-office-home:${ownerId}:${app}`}, 0))`.execute(trx);
}

/**
 * Keeps at most {@link OFFICE_HOME_MAX_ROWS} live rows per (owner, app) by
 * deleting the oldest unpinned live rows. Removed rows are not counted and
 * never evicted here: they stay for their Undo window and are cleaned by the
 * 30 s tombstone rule in `touch`. The touched row is never evicted.
 */
async function evict(trx: OfficeHomeTrx, ownerId: string, app: OfficeApp, keepId: string | null): Promise<void> {
  const keep = keepId ?? "00000000-0000-0000-0000-000000000000";
  await sql`
    DELETE FROM office_home_items WHERE id IN (
      SELECT id FROM office_home_items
      WHERE owner_id = ${ownerId} AND app = ${app} AND pinned_at IS NULL AND removed_at IS NULL AND id <> ${keep}::uuid
      ORDER BY last_opened_at ASC, id ASC
      LIMIT GREATEST(0, (SELECT count(*) FROM office_home_items WHERE owner_id = ${ownerId} AND app = ${app} AND removed_at IS NULL) - ${OFFICE_HOME_MAX_ROWS})
    )
  `.execute(trx);
}
