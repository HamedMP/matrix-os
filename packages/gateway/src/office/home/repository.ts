/**
 * The only writer of `office_home_items` (spec 2788 §4 Linearizability).
 * `pin`, `remove` and `restore` check the revision in their UPDATE; `touch`
 * and `import` are idempotent upserts. No network or filesystem call happens
 * inside a transaction here.
 *
 * Capacity, per (owner, app):
 * - at most `OFFICE_HOME_MAX_ROWS` live rows. Every write that can add a live
 *   row (an open or save of a new or removed file, an import, a restore) holds
 *   the owner/app advisory lock and makes room in its own transaction by
 *   deleting the oldest unpinned live rows, never the row it wrote;
 * - at most `OFFICE_HOME_MAX_PINNED` pinned rows. Pinned rows are never
 *   evicted, so a pin past the cap is refused (`limit`) under the same lock.
 *   That leaves rows to evict, so opening a file never fails for room;
 * - removed rows are outside both the count and the eviction. They are kept
 *   as the record of the removal for `OFFICE_HOME_REMOVED_TTL_MS`, at most
 *   `OFFICE_HOME_MAX_REMOVED` of them, and hold their pin only for the Undo
 *   window (`OFFICE_HOME_UNDO_TTL_MS`).
 */
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { sql, type Selectable } from "kysely";
import {
  OFFICE_HOME_MAX_PINNED, OFFICE_HOME_MAX_ROWS,
  type OfficeActor, type OfficeAnchor, type OfficeApp, type OfficeHomeItem, type OfficeHomeTouchIntent, type OfficeSource,
} from "@matrix-os/contracts/office-home";
import type { OfficeHomeDatabase, OfficeHomeDb, OfficeHomeTrx } from "./database.js";
import { OfficeHomeError } from "./errors.js";
import type { OfficeHomeKeyset } from "./cursor.js";

type Row = Selectable<OfficeHomeDatabase["office_home_items"]>;

/** A removed row keeps its pin (and its place under the pin cap) this long, for its Undo. */
export const OFFICE_HOME_UNDO_TTL_MS = 30_000;
/**
 * A removed row is kept this long as the record of its removal, then deleted
 * by the next write. It is also the reporting window of a dated edit: a
 * report older than this never creates a row (the owner's dated save never
 * does), so a report written before a removal is refused by the tombstone
 * while it exists and by its age after.
 */
export const OFFICE_HOME_REMOVED_TTL_MS = 15 * 60_000;
/** Removed rows kept per (owner, app); the oldest removals beyond it are deleted. */
export const OFFICE_HOME_MAX_REMOVED = 500;

/** Database-side bounds of every write: the wait for a lock, and each statement. */
export const OFFICE_HOME_LOCK_TIMEOUT_MS = 2_000;
export const OFFICE_HOME_STATEMENT_TIMEOUT_MS = 5_000;

/** How long the caller of a write still waits (an `OfficeDeadline`). */
export interface OfficeHomeBudget { remainingMs(): number }

/** Postgres `query_canceled` (statement timeout) and `lock_not_available` (lock timeout). */
const TIMEOUT_CODES = new Set(["57014", "55P03"]);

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
  /**
   * When the edit was written (a coalesced save report arrives later than its write). Clamped
   * to now; an edit older than the stored one never replaces its time or actor.
   */
  editedAt?: Date | undefined;
  at?: Date;
}

const OWNER_ACTOR: OfficeActor = { kind: "owner", label: "You" };

export interface OfficeHomePinState { count: number; version: string }
export interface OfficeHomePage { records: OfficeHomeRecord[]; last: OfficeHomeKeyset | null; hasMore: boolean; pins: OfficeHomePinState }

function pinStateOf(row: { n: string; hash: string } | undefined): OfficeHomePinState {
  const count = Number(row?.n ?? 0);
  return { count, version: `${count}:${row?.hash ?? "0"}` };
}

export class OfficeHomeRepository {
  constructor(private readonly db: OfficeHomeDb, private readonly clock: () => Date = () => new Date()) {}

  /**
   * Runs one write transaction under database timeouts, so a stalled write
   * ends in the database and not only for its caller. With a `budget`, no
   * statement outlives it, the write is not started once it is spent, and a
   * write that finishes after it is rolled back instead of committing behind
   * a caller that was told it failed. A timeout is `unavailable`.
   */
  private async write<T>(budget: OfficeHomeBudget | undefined, work: (trx: OfficeHomeTrx) => Promise<T>): Promise<T> {
    const left = () => budget?.remainingMs() ?? OFFICE_HOME_STATEMENT_TIMEOUT_MS;
    if (left() <= 0) throw new OfficeHomeError("unavailable");
    try {
      return await this.db.transaction().execute(async (trx) => {
        // The wait for a connection is charged too: a budget spent in it sends no statement.
        const remaining = left();
        if (remaining <= 0) throw new OfficeHomeError("unavailable");
        const statementMs = Math.max(1, Math.ceil(Math.min(OFFICE_HOME_STATEMENT_TIMEOUT_MS, remaining)));
        await sql`SELECT set_config('lock_timeout', ${sql.lit(String(Math.min(OFFICE_HOME_LOCK_TIMEOUT_MS, statementMs)))}, true),
          set_config('statement_timeout', ${sql.lit(String(statementMs))}, true)`.execute(trx);
        const result = await work(trx);
        // Throwing rolls the write back.
        if (left() <= 0) throw new OfficeHomeError("unavailable");
        return result;
      });
    } catch (error: unknown) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code !== "string" || !TIMEOUT_CODES.has(code)) throw error;
      console.warn("[office-home] write timed out", code);
      throw new OfficeHomeError("unavailable");
    }
  }

  /**
   * Recent (newest open first) or Pinned (newest pin first), one keyset page,
   * with the pin state of the same instant: one statement reads both, so a
   * page never carries the version of a pinned list it was not read from.
   */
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
    // The pin state is one row, so an empty page still answers it (with null item columns).
    const joined = await this.db.selectFrom(this.pinsQuery(ownerId, app).as("pins"))
      .leftJoin(query.orderBy(sortColumn, "desc").orderBy("id", "desc").limit(options.limit + 1).as("item"), (join) => join.onTrue())
      .selectAll("item").select(["pins.n", "pins.hash"])
      .orderBy(`item.${sortColumn}`, "desc").orderBy("item.id", "desc").execute();
    const rows = joined.filter((row) => row.id !== null) as unknown as Row[];
    const hasMore = rows.length > options.limit;
    const records = rows.slice(0, options.limit).map(toRecord);
    const tail = records.at(-1);
    const last = hasMore && tail ? { at: (view === "pinned" ? tail.pinnedAt : tail.lastOpenedAt) as string, id: tail.id } : null;
    return { records, last, hasMore, pins: pinStateOf(joined[0]) };
  }

  private pinsQuery(ownerId: string, app: OfficeApp) {
    return this.db.selectFrom("office_home_items").select([
      sql<string>`count(*)`.as("n"),
      sql<string>`hashtextextended(coalesce(string_agg(id::text || '@' || extract(epoch from pinned_at)::text, ',' ORDER BY id), ''), 0)::text`.as("hash"),
    ]).where("owner_id", "=", ownerId).where("app", "=", app)
      .where("removed_at", "is", null).where("pinned_at", "is not", null);
  }

  async countPinned(ownerId: string, app: OfficeApp): Promise<number> {
    return (await this.pinState(ownerId, app)).count;
  }

  /**
   * The live pinned rows of (owner, app): how many, and a version of the list.
   * The version is the count and a 64-bit hash of every pinned row's id and
   * pin time, so it changes when a row joins, leaves or moves in Pinned (a
   * pin, an unpin, a removal, its Undo, a re-pin) and with nothing else: not
   * with an open, a save or an anchor, and not with the clock. The same list
   * always has the same version.
   */
  async pinState(ownerId: string, app: OfficeApp): Promise<OfficeHomePinState> {
    return pinStateOf(await this.pinsQuery(ownerId, app).executeTakeFirst());
  }

  /**
   * Records an open or a save of (owner, app, path); an `anchor` touch goes to
   * {@link moveAnchor}. Upserts the row, bumps its revision and clears a
   * removal, so reopening (or saving) a removed file brings it back. An edit
   * report whose `editedAt` is not after the removal describes a write from
   * before it and is refused (`not_found`), leaving the tombstone and its
   * revision for the Undo. Only an `open` moves the row in Recent: a `save` keeps `last_opened_at` and records
   * the edit and who made it. In the same transaction, rows beyond
   * {@link OFFICE_HOME_MAX_ROWS} are evicted, oldest unpinned first. The
   * touched row is never evicted.
   */
  async touch(input: OfficeHomeTouch, budget?: OfficeHomeBudget): Promise<OfficeHomeRecord> {
    const at = input.at ?? this.clock();
    const intent = input.intent ?? "open";
    if (intent === "anchor") return this.moveAnchor(input, at, budget);
    const name = posix.basename(input.path).slice(0, 255);
    const by = intent === "save" || input.edited === true ? (input.by ?? OWNER_ACTOR) : null;
    const editedAt = input.editedAt && input.editedAt.getTime() < at.getTime() ? input.editedAt : at;
    // Edit metadata moves only forward in time: a late report of an older write keeps the newer one.
    const newerEdit = sql<boolean>`(office_home_items.last_edited_at IS NULL OR office_home_items.last_edited_at <= ${editedAt})`;
    // Only a dated edit report can be stale; a plain open happens now and always brings the row back.
    const afterRemoval = by && input.editedAt
      ? sql<boolean>`(office_home_items.removed_at IS NULL OR office_home_items.removed_at < ${editedAt})`
      : sql<boolean>`true`;
    // A dated report may describe a write from before a removal whose tombstone is already gone
    // (purged, or evicted at the cap). The owner's dated save is of a file they had open, so it
    // updates the row that is there and never creates one; neither does any report past the retention.
    const updateOnly = Boolean(by && input.editedAt)
      && ((intent === "save" && by?.kind === "owner") || editedAt.getTime() < at.getTime() - OFFICE_HOME_REMOVED_TTL_MS);
    return this.write(budget, async (trx) => {
      // The lock keeps the row checked here in place until the upsert: every insert and delete holds it.
      await lockOwnerApp(trx, input.ownerId, input.app);
      if (updateOnly) {
        const known = await trx.selectFrom("office_home_items").select("id")
          .where("owner_id", "=", input.ownerId).where("app", "=", input.app).where("path", "=", input.path).executeTakeFirst();
        if (!known) throw new OfficeHomeError("not_found");
      }
      const row = await trx.insertInto("office_home_items").values({
        owner_id: input.ownerId, id: randomUUID(), app: input.app, path: input.path, name,
        source: input.source, source_label: OFFICE_SOURCE_LABELS[input.source],
        last_opened_at: at, last_edited_at: by ? editedAt : null,
        last_edited_by_kind: by?.kind ?? null, last_edited_by_label: by?.label ?? null,
        anchor: input.anchor ? JSON.stringify(input.anchor) : null,
        created_at: at, updated_at: at,
      }).onConflict((oc) => oc.columns(["owner_id", "app", "path"]).doUpdateSet((eb) => ({
        name, source: input.source, source_label: OFFICE_SOURCE_LABELS[input.source],
        last_opened_at: intent === "open" ? at : eb.ref("office_home_items.last_opened_at"),
        last_edited_at: by ? sql`CASE WHEN ${newerEdit} THEN ${editedAt} ELSE office_home_items.last_edited_at END` : eb.ref("office_home_items.last_edited_at"),
        last_edited_by_kind: by ? sql`CASE WHEN ${newerEdit} THEN ${by.kind} ELSE office_home_items.last_edited_by_kind END` : eb.ref("office_home_items.last_edited_by_kind"),
        last_edited_by_label: by ? sql`CASE WHEN ${newerEdit} THEN ${by.label} ELSE office_home_items.last_edited_by_label END` : eb.ref("office_home_items.last_edited_by_label"),
        anchor: input.anchor ? JSON.stringify(input.anchor) : eb.ref("office_home_items.anchor"),
        // A removed row comes back unpinned; a live row keeps its pin.
        pinned_at: sql`CASE WHEN office_home_items.removed_at IS NULL THEN office_home_items.pinned_at ELSE NULL END`,
        removed_at: null,
        revision: sql`office_home_items.revision + 1`,
        updated_at: at,
      })).where(afterRemoval)).returningAll().executeTakeFirst();
      if (!row) throw new OfficeHomeError("not_found");
      await makeRoom(trx, input.ownerId, input.app, row.id);
      await purgeRemoved(trx, input.ownerId, input.app, at);
      return toRecord(row);
    });
  }

  /**
   * Records where the owner left a file: one UPDATE of the anchor of a live
   * row. Nothing is reordered, created or brought back from a removal, so an
   * anchor that lands after another file's open cannot move Recent. A file
   * with no live row is `not_found`.
   */
  private async moveAnchor(input: OfficeHomeTouch, at: Date, budget?: OfficeHomeBudget): Promise<OfficeHomeRecord> {
    if (!input.anchor) throw new OfficeHomeError("invalid_request");
    const anchor = JSON.stringify(input.anchor);
    const row = await this.write(budget, (trx) => trx.updateTable("office_home_items")
      .set({ anchor, revision: sql`revision + 1`, updated_at: at })
      .where("owner_id", "=", input.ownerId).where("app", "=", input.app).where("path", "=", input.path)
      .where("removed_at", "is", null)
      .returningAll().executeTakeFirst());
    if (!row) throw new OfficeHomeError("not_found");
    return toRecord(row);
  }

  /**
   * Pins or unpins one live row, only at `baseRevision` (checked in the
   * UPDATE). A pin holds the owner/app lock and is refused with `limit` when
   * it would leave more than {@link OFFICE_HOME_MAX_PINNED} pinned rows.
   * Removed rows that keep their pin for an Undo count too, so the Undo never
   * brings back one pin too many; removals past their Undo window give up
   * their pin first, so they hold one no longer than that. A missing or stale row
   * keeps its own answer (`not_found`, `conflict`) at the cap.
   */
  async pin(ownerId: string, app: OfficeApp, id: string, pinned: boolean, baseRevision: number, budget?: OfficeHomeBudget): Promise<OfficeHomeRecord> {
    const at = this.clock();
    return this.write(budget, async (trx) => {
      if (pinned) {
        await lockOwnerApp(trx, ownerId, app);
        await purgeRemoved(trx, ownerId, app, at);
      }
      const row = await trx.updateTable("office_home_items")
        .set({ pinned_at: pinned ? at : null, revision: sql`revision + 1`, updated_at: at })
        .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id)
        .where("revision", "=", baseRevision).where("removed_at", "is", null)
        .returningAll().executeTakeFirst();
      if (!row) throw new OfficeHomeError(await missOrConflict(trx, ownerId, app, id));
      if (pinned) {
        const pins = await trx.selectFrom("office_home_items").select(sql<string>`count(*)`.as("n"))
          .where("owner_id", "=", ownerId).where("app", "=", app).where("pinned_at", "is not", null).executeTakeFirst();
        // Throwing rolls the pin back.
        if (Number(pins?.n ?? 0) > OFFICE_HOME_MAX_PINNED) throw new OfficeHomeError("limit");
      }
      return toRecord(row);
    });
  }

  /**
   * Removes one live row from Recent, only at `baseRevision`; the removed row
   * is at exactly `baseRevision + 1`, which is what its Undo sends. A repeated
   * remove never refreshes the tombstone. Under the owner/app lock, so the
   * removals it deletes (past retention, or beyond `OFFICE_HOME_MAX_REMOVED`)
   * cannot vanish between a touch's check and its write.
   *
   * `opId` names the caller's operation and is kept on the removed row, for
   * as long as the row stays removed. A caller told `unavailable` cannot know
   * whether its removal committed; asking again with the same `opId` answers
   * the committed revision (changing nothing) or makes the removal now.
   */
  async remove(ownerId: string, app: OfficeApp, id: string, baseRevision: number, budget?: OfficeHomeBudget, opId?: string): Promise<number> {
    const at = this.clock();
    const row = await this.write(budget, async (trx) => {
      // The lock also holds a repeat until the first attempt has committed or rolled back.
      await lockOwnerApp(trx, ownerId, app);
      const removed = await trx.updateTable("office_home_items")
        .set({ removed_at: at, removal_op: opId ?? null, revision: sql`revision + 1`, updated_at: at })
        .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id)
        .where("revision", "=", baseRevision).where("removed_at", "is", null)
        .returning("revision").executeTakeFirst();
      if (removed) await purgeRemoved(trx, ownerId, app, at);
      if (removed || !opId) return removed;
      return trx.selectFrom("office_home_items").select("revision")
        .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id)
        .where("removal_op", "=", opId).where("removed_at", "is not", null).executeTakeFirst();
    });
    if (row) return Number(row.revision);
    throw new OfficeHomeError(await missOrConflict(this.db, ownerId, app, id));
  }

  /**
   * Undoes a remove (the 5 s undo of spec 2788 §4), only at `baseRevision`
   * (checked in the UPDATE): the row comes back with its pin and its place in
   * Recent (same opened time). It adds a live row, so it holds the owner/app
   * lock and makes room like every other growth path: if other files took the
   * list to the cap meanwhile, the oldest unpinned row goes, never the
   * restored one.
   */
  async restore(ownerId: string, app: OfficeApp, id: string, baseRevision: number, budget?: OfficeHomeBudget): Promise<OfficeHomeRecord> {
    const at = this.clock();
    return this.write(budget, async (trx) => {
      await lockOwnerApp(trx, ownerId, app);
      const row = await trx.updateTable("office_home_items")
        .set({ removed_at: null, revision: sql`revision + 1`, updated_at: at })
        .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id)
        .where("revision", "=", baseRevision).where("removed_at", "is not", null)
        .returningAll().executeTakeFirst();
      if (!row) {
        const current = await trx.selectFrom("office_home_items").select(["removed_at"])
          .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id).executeTakeFirst();
        throw new OfficeHomeError(!current ? "not_found" : "conflict");
      }
      await makeRoom(trx, ownerId, app, row.id);
      return toRecord(row);
    });
  }

  /**
   * The one-time migration of an app's JSON recents slot. One INSERT … ON
   * CONFLICT DO NOTHING, so two windows importing at once insert each row
   * once and an existing row is never overwritten.
   */
  async import(ownerId: string, app: OfficeApp, entries: readonly { path: string; openedAt: string; source?: OfficeSource | undefined }[], budget?: OfficeHomeBudget): Promise<number> {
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
    return this.write(budget, async (trx) => {
      await lockOwnerApp(trx, ownerId, app);
      const inserted = await trx.insertInto("office_home_items").values(values)
        .onConflict((oc) => oc.columns(["owner_id", "app", "path"]).doNothing())
        .returning("id").execute();
      await makeRoom(trx, ownerId, app, null);
      return inserted.length;
    });
  }
}

/** Why a revision-checked UPDATE of a live row matched nothing. Reads on the caller's connection. */
async function missOrConflict(db: OfficeHomeDb, ownerId: string, app: OfficeApp, id: string): Promise<"not_found" | "conflict"> {
  const current = await db.selectFrom("office_home_items").select(["removed_at"])
    .where("owner_id", "=", ownerId).where("app", "=", app).where("id", "=", id).executeTakeFirst();
  return !current || current.removed_at !== null ? "not_found" : "conflict";
}

/**
 * Serializes the writes that can grow one owner's app list (an open or save,
 * an import, a restore) and the pins, so two of them near a cap cannot both
 * see room and leave it over. Held until the transaction ends; taken before
 * any row is written.
 */
async function lockOwnerApp(trx: OfficeHomeTrx, ownerId: string, app: OfficeApp): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`matrix-office-home:${ownerId}:${app}`}, 0))`.execute(trx);
}

/**
 * The retention of removed rows, run under the owner/app lock: deletes those
 * past {@link OFFICE_HOME_REMOVED_TTL_MS} and the oldest beyond
 * {@link OFFICE_HOME_MAX_REMOVED}, and frees the pin of those past their Undo
 * window. The revision is not touched, so a late Undo still finds its row.
 */
async function purgeRemoved(trx: OfficeHomeTrx, ownerId: string, app: OfficeApp, at: Date): Promise<void> {
  await sql`
    DELETE FROM office_home_items
    WHERE owner_id = ${ownerId} AND app = ${app} AND removed_at IS NOT NULL AND (
      removed_at < ${new Date(at.getTime() - OFFICE_HOME_REMOVED_TTL_MS)}
      OR id IN (
        SELECT id FROM office_home_items WHERE owner_id = ${ownerId} AND app = ${app} AND removed_at IS NOT NULL
        ORDER BY removed_at DESC, id DESC OFFSET ${OFFICE_HOME_MAX_REMOVED}
      )
    )
  `.execute(trx);
  await trx.updateTable("office_home_items").set({ pinned_at: null })
    .where("owner_id", "=", ownerId).where("app", "=", app).where("pinned_at", "is not", null)
    .where("removed_at", "<", new Date(at.getTime() - OFFICE_HOME_UNDO_TTL_MS)).execute();
}

/**
 * The capacity rule of every growth path (open, save, import, restore), run
 * under the owner/app lock in the transaction that added the rows: at most
 * {@link OFFICE_HOME_MAX_ROWS} live rows per (owner, app). The oldest unpinned
 * live rows beyond the cap are deleted; `keepId` (the row just written) is
 * never one of them. Removed rows are not counted and never evicted here: they
 * stay for their Undo and go by the retention rule ({@link purgeRemoved}).
 *
 * Pinned rows are never evicted. The pin cap ({@link OFFICE_HOME_MAX_PINNED})
 * keeps enough rows evictable, so this always finds room; if it cannot (rows
 * pinned by another writer of the table), the write is refused with `limit`
 * and rolled back instead of growing the list.
 */
async function makeRoom(trx: OfficeHomeTrx, ownerId: string, app: OfficeApp, keepId: string | null): Promise<void> {
  const keep = keepId ?? "00000000-0000-0000-0000-000000000000";
  const result = await sql<{ live: string | number }>`
    WITH live AS (
      SELECT count(*) AS n FROM office_home_items WHERE owner_id = ${ownerId} AND app = ${app} AND removed_at IS NULL
    ), evicted AS (
      DELETE FROM office_home_items WHERE id IN (
        SELECT id FROM office_home_items
        WHERE owner_id = ${ownerId} AND app = ${app} AND pinned_at IS NULL AND removed_at IS NULL AND id <> ${keep}::uuid
        ORDER BY last_opened_at ASC, id ASC
        LIMIT GREATEST(0, (SELECT n FROM live) - ${OFFICE_HOME_MAX_ROWS})
      ) RETURNING id
    )
    SELECT (SELECT n FROM live) - (SELECT count(*) FROM evicted) AS live
  `.execute(trx);
  if (Number(result.rows[0]?.live ?? 0) > OFFICE_HOME_MAX_ROWS) throw new OfficeHomeError("limit");
}
