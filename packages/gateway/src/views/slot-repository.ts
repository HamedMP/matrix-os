import { sql, type ColumnType, type Kysely } from "kysely";
import {
  MAX_VIEW_SLOTS_PER_OWNER, MAX_VIEW_STATE_BYTES, viewStateBytes, type ViewState,
} from "@matrix-os/contracts/view-registry";

interface OsViewSlotsTable {
  owner_id: string;
  view_id: string;
  revision: number;
  document: ColumnType<unknown, string, string>;
  bytes: number;
  enabled: boolean;
  crash_times: Date[] | string[];
  crashed_at: Date | string | null;
  updated_at: ColumnType<Date | string, Date | string | undefined, Date | string>;
}
interface ViewSlotDatabase { os_view_slots: OsViewSlotsTable }

export class ViewSlotConflictError extends Error {
  constructor(readonly latestRevision: number) {
    super("View state conflict");
    this.name = "ViewSlotConflictError";
  }
}
export class ViewSlotTooLargeError extends Error {
  constructor() {
    super("View state too large");
    this.name = "ViewSlotTooLargeError";
  }
}
export class ViewSlotLimitError extends Error {
  constructor() {
    super("Too many view slots");
    this.name = "ViewSlotLimitError";
  }
}

// Old writers truncated slugs at 32 characters. Keep new short IDs distinct
// from raw legacy rows so reads cannot bypass migration or quarantine.
const LEGACY_ID = /^view:([a-z0-9][a-z0-9-]{0,31})\.([a-z0-9-]{1,48})$/;
const CANONICAL_PREFIX = "canonical:";
const QUARANTINE_PREFIX = "legacy:";
const storedViewId = (id: string) => LEGACY_ID.test(id) ? CANONICAL_PREFIX + id : id;
const visibleViewId = (id: string) => id.startsWith(CANONICAL_PREFIX) ? id.slice(CANONICAL_PREFIX.length) : id;
const legacyRow = sql<boolean>`view_id ~ ${LEGACY_ID.source}`;
const visibleRow = sql<boolean>`view_id NOT LIKE ${QUARANTINE_PREFIX + "%"} AND NOT (${legacyRow})`;

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
function parseDocument(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

/**
 * One state slot per (owner, view) (spec 2773 V4), single writer per row:
 * every write is one statement that checks the revision, and the 64-slot cap
 * is enforced in the insert itself under a per-owner advisory lock.
 * The repository never closes the pool it was given.
 */
/** Spec 2773 B5: 3 crashes in 10 minutes mark a view crashed. */
export const VIEW_CRASH_LIMIT = 3;

export class ViewSlotRepository {
  private readonly db: Kysely<ViewSlotDatabase>;
  constructor(kysely: Kysely<any>) {
    this.db = kysely as Kysely<ViewSlotDatabase>;
  }

  async bootstrap(): Promise<void> {
    await sql`
      CREATE TABLE IF NOT EXISTS os_view_slots (
        owner_id TEXT NOT NULL,
        view_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        document JSONB NOT NULL DEFAULT '{}',
        bytes INTEGER NOT NULL DEFAULT 2 CHECK (bytes <= ${sql.lit(MAX_VIEW_STATE_BYTES)}),
        enabled BOOLEAN NOT NULL DEFAULT true,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (owner_id, view_id)
      )
    `.execute(this.db);
    // B5 watchdog (expand step): recent crashes and when the view was marked crashed.
    await sql`ALTER TABLE os_view_slots ADD COLUMN IF NOT EXISTS crash_times TIMESTAMPTZ[] NOT NULL DEFAULT '{}'`.execute(this.db);
    await sql`ALTER TABLE os_view_slots ADD COLUMN IF NOT EXISTS crashed_at TIMESTAMPTZ`.execute(this.db);
  }

  /** Move each old row once. Unclaimed or ambiguous documents stay stored under an unreachable key. */
  async migrateLegacyIds(ownerId: string, loadOwnership: () => Promise<(slug: string, contribution: string) => boolean>): Promise<void> {
    const legacyRows = (db: Kysely<ViewSlotDatabase>) =>
      db.selectFrom("os_view_slots").select("view_id").where("owner_id", "=", ownerId).where(legacyRow);
    if (!await legacyRows(this.db).limit(1).executeTakeFirst()) return;
    const owns = await loadOwnership();
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`os_view_slots:${ownerId}`}))`.execute(trx);
      const rows = await legacyRows(trx).limit(MAX_VIEW_SLOTS_PER_OWNER).execute();
      for (const { view_id: id } of rows) {
        const [, slug, contribution] = LEGACY_ID.exec(id)!;
        const key = slug!.length < 32 && owns(slug!, contribution!) ? storedViewId(id) : QUARANTINE_PREFIX + id;
        const updated = await sql`
          UPDATE os_view_slots SET view_id = ${key}
          WHERE owner_id = ${ownerId} AND view_id = ${id}
            AND NOT EXISTS (SELECT 1 FROM os_view_slots WHERE owner_id = ${ownerId} AND view_id = ${key})
        `.execute(trx);
        if (!updated.numAffectedRows) {
          await trx.updateTable("os_view_slots").set({ view_id: QUARANTINE_PREFIX + id })
            .where("owner_id", "=", ownerId).where("view_id", "=", id).execute();
        }
      }
    });
  }

  /** Views of an owner marked crashed (3 crashes in 10 minutes), until the owner turns them on again. */
  async crashed(ownerId: string): Promise<Set<string>> {
    const rows = await this.db.selectFrom("os_view_slots").select("view_id")
      .where("owner_id", "=", ownerId).where(visibleRow).where("crashed_at", "is not", null).limit(MAX_VIEW_SLOTS_PER_OWNER).execute();
    return new Set(rows.map((row) => visibleViewId(row.view_id)));
  }

  /**
   * Records a crash in one statement: keeps the crashes of the last 10 minutes
   * (at most 3) and marks the view crashed at the third. Returns whether it is now crashed.
   */
  async recordCrash(ownerId: string, view: string, at: Date = new Date()): Promise<boolean> {
    const viewId = storedViewId(view);
    return await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`os_view_slots:${ownerId}`}))`.execute(trx);
      const result = await sql<{ crashed: boolean }>`
        INSERT INTO os_view_slots (owner_id, view_id, crash_times)
        SELECT ${ownerId}, ${viewId}, ARRAY[${at.toISOString()}::timestamptz]
        WHERE EXISTS (SELECT 1 FROM os_view_slots WHERE owner_id = ${ownerId} AND view_id = ${viewId})
           OR (SELECT count(*) FROM os_view_slots WHERE owner_id = ${ownerId} AND view_id NOT LIKE ${QUARANTINE_PREFIX + "%"}) < ${MAX_VIEW_SLOTS_PER_OWNER}
        ON CONFLICT (owner_id, view_id) DO UPDATE SET
          crash_times = (
            SELECT COALESCE(array_agg(t ORDER BY t), '{}') FROM (
              SELECT t FROM unnest(os_view_slots.crash_times || EXCLUDED.crash_times) AS t
              WHERE t > ${at.toISOString()}::timestamptz - interval '10 minutes'
              ORDER BY t DESC LIMIT ${VIEW_CRASH_LIMIT}
            ) recent
          ),
          updated_at = now()
        RETURNING crash_times
      `.execute(trx);
      const row = result.rows[0] as unknown as { crash_times: unknown[] } | undefined;
      if (!row) throw new ViewSlotLimitError();
      const crashed = (row.crash_times?.length ?? 0) >= VIEW_CRASH_LIMIT;
      if (crashed) {
        await sql`UPDATE os_view_slots SET crashed_at = COALESCE(crashed_at, ${at.toISOString()}::timestamptz)
          WHERE owner_id = ${ownerId} AND view_id = ${viewId}`.execute(trx);
      }
      return crashed;
    });
  }

  async get(ownerId: string, viewId: string): Promise<ViewState> {
    const row = await this.db.selectFrom("os_view_slots").selectAll()
      .where("owner_id", "=", ownerId).where("view_id", "=", storedViewId(viewId)).executeTakeFirst();
    if (!row) return { view: viewId, revision: 0, document: {}, updatedAt: null };
    return { view: viewId, revision: row.revision, document: parseDocument(row.document), updatedAt: iso(row.updated_at) };
  }

  /** Disabled view ids of an owner (bounded by the slot cap). */
  async disabled(ownerId: string): Promise<Set<string>> {
    const rows = await this.db.selectFrom("os_view_slots").select("view_id")
      .where("owner_id", "=", ownerId).where(visibleRow).where("enabled", "=", false).limit(MAX_VIEW_SLOTS_PER_OWNER).execute();
    return new Set(rows.map((row) => visibleViewId(row.view_id)));
  }

  /**
   * Writes the document if the stored revision is `baseRevision` (0 = no slot
   * yet). Throws `ViewSlotConflictError` with the latest revision otherwise.
   */
  async patch(ownerId: string, view: string, baseRevision: number, document: Record<string, unknown>): Promise<number> {
    const viewId = storedViewId(view);
    const bytes = viewStateBytes(document);
    if (bytes > MAX_VIEW_STATE_BYTES) throw new ViewSlotTooLargeError();
    const text = JSON.stringify(document);
    return await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`os_view_slots:${ownerId}`}))`.execute(trx);
      if (baseRevision === 0) {
        const inserted = await sql<{ revision: number }>`
          INSERT INTO os_view_slots (owner_id, view_id, revision, document, bytes)
          SELECT ${ownerId}, ${viewId}, 1, ${text}::jsonb, ${bytes}
          WHERE (SELECT count(*) FROM os_view_slots WHERE owner_id = ${ownerId} AND view_id NOT LIKE ${QUARANTINE_PREFIX + "%"}) < ${MAX_VIEW_SLOTS_PER_OWNER}
          ON CONFLICT (owner_id, view_id) DO NOTHING
          RETURNING revision
        `.execute(trx);
        if (inserted.rows[0]) return inserted.rows[0].revision;
        const existing = await trx.selectFrom("os_view_slots").select("revision")
          .where("owner_id", "=", ownerId).where("view_id", "=", viewId).executeTakeFirst();
        if (!existing) throw new ViewSlotLimitError();
        throw new ViewSlotConflictError(existing.revision);
      }
      const updated = await sql<{ revision: number }>`
        UPDATE os_view_slots SET document = ${text}::jsonb, bytes = ${bytes}, revision = revision + 1, updated_at = now()
        WHERE owner_id = ${ownerId} AND view_id = ${viewId} AND revision = ${baseRevision}
        RETURNING revision
      `.execute(trx);
      if (updated.rows[0]) return updated.rows[0].revision;
      const latest = await trx.selectFrom("os_view_slots").select("revision")
        .where("owner_id", "=", ownerId).where("view_id", "=", viewId).executeTakeFirst();
      throw new ViewSlotConflictError(latest?.revision ?? 0);
    });
  }

  /** Sets enabled; creates the slot when needed (counts toward the cap). Idempotent. */
  async setEnabled(ownerId: string, view: string, enabled: boolean): Promise<void> {
    const viewId = storedViewId(view);
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`os_view_slots:${ownerId}`}))`.execute(trx);
      const result = await sql<{ view_id: string }>`
        INSERT INTO os_view_slots (owner_id, view_id, enabled)
        SELECT ${ownerId}, ${viewId}, ${enabled}
        WHERE EXISTS (SELECT 1 FROM os_view_slots WHERE owner_id = ${ownerId} AND view_id = ${viewId})
           OR (SELECT count(*) FROM os_view_slots WHERE owner_id = ${ownerId} AND view_id NOT LIKE ${QUARANTINE_PREFIX + "%"}) < ${MAX_VIEW_SLOTS_PER_OWNER}
        ON CONFLICT (owner_id, view_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now(),
          -- Turning a view on again is the owner's retry after a crash.
          crash_times = CASE WHEN EXCLUDED.enabled THEN '{}' ELSE os_view_slots.crash_times END,
          crashed_at = CASE WHEN EXCLUDED.enabled THEN NULL ELSE os_view_slots.crashed_at END
        RETURNING view_id
      `.execute(trx);
      if (result.rows.length === 0) throw new ViewSlotLimitError();
    });
  }
}
