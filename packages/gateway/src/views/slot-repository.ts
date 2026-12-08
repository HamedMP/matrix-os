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
  }

  async get(ownerId: string, viewId: string): Promise<ViewState> {
    const row = await this.db.selectFrom("os_view_slots").selectAll()
      .where("owner_id", "=", ownerId).where("view_id", "=", viewId).executeTakeFirst();
    if (!row) return { view: viewId, revision: 0, document: {}, updatedAt: null };
    return { view: viewId, revision: row.revision, document: parseDocument(row.document), updatedAt: iso(row.updated_at) };
  }

  /** Disabled view ids of an owner (bounded by the slot cap). */
  async disabled(ownerId: string): Promise<Set<string>> {
    const rows = await this.db.selectFrom("os_view_slots").select("view_id")
      .where("owner_id", "=", ownerId).where("enabled", "=", false).limit(MAX_VIEW_SLOTS_PER_OWNER).execute();
    return new Set(rows.map((row) => row.view_id));
  }

  /**
   * Writes the document if the stored revision is `baseRevision` (0 = no slot
   * yet). Throws `ViewSlotConflictError` with the latest revision otherwise.
   */
  async patch(ownerId: string, viewId: string, baseRevision: number, document: Record<string, unknown>): Promise<number> {
    const bytes = viewStateBytes(document);
    if (bytes > MAX_VIEW_STATE_BYTES) throw new ViewSlotTooLargeError();
    const text = JSON.stringify(document);
    return await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`os_view_slots:${ownerId}`}))`.execute(trx);
      if (baseRevision === 0) {
        const inserted = await sql<{ revision: number }>`
          INSERT INTO os_view_slots (owner_id, view_id, revision, document, bytes)
          SELECT ${ownerId}, ${viewId}, 1, ${text}::jsonb, ${bytes}
          WHERE (SELECT count(*) FROM os_view_slots WHERE owner_id = ${ownerId}) < ${MAX_VIEW_SLOTS_PER_OWNER}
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
  async setEnabled(ownerId: string, viewId: string, enabled: boolean): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`os_view_slots:${ownerId}`}))`.execute(trx);
      const result = await sql<{ view_id: string }>`
        INSERT INTO os_view_slots (owner_id, view_id, enabled)
        SELECT ${ownerId}, ${viewId}, ${enabled}
        WHERE EXISTS (SELECT 1 FROM os_view_slots WHERE owner_id = ${ownerId} AND view_id = ${viewId})
           OR (SELECT count(*) FROM os_view_slots WHERE owner_id = ${ownerId}) < ${MAX_VIEW_SLOTS_PER_OWNER}
        ON CONFLICT (owner_id, view_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()
        RETURNING view_id
      `.execute(trx);
      if (result.rows.length === 0) throw new ViewSlotLimitError();
    });
  }
}
