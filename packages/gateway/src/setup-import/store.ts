/**
 * Bring your setup ledger in the owner's Postgres (spec 2798 §5.1). A run is one JSON document guarded
 * by its revision in every UPDATE; each imported file is one ledger row, unique per (owner, source,
 * content hash) so a re-run skips what is already here, and undo knows exactly which files to remove.
 */
import { sql, type ColumnType, type Kysely } from "kysely";
import { ImportRunSchema, type ImportRun } from "@matrix-os/contracts/setup-import";

type Timestamp = ColumnType<Date, Date | string, Date | string>;

export interface SetupImportRunsTable {
  id: string;
  owner_id: string;
  status: string;
  doc: ColumnType<unknown, string, string>;
  opencode_session_ids: ColumnType<string[] | null, string | null, never>;
  revision: number;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface SetupImportFilesTable {
  owner_id: string;
  run_id: string;
  item_id: string;
  source: string;
  content_sha256: string;
  target_path: string;
  bytes: ColumnType<string, number, number>;
  created_at: Timestamp;
  undone_at: Timestamp | null;
}

export interface SetupImportDatabase {
  setup_import_runs: SetupImportRunsTable;
  setup_import_files: SetupImportFilesTable;
}

export class SetupImportStoreError extends Error {
  constructor(readonly code: "not_found" | "conflict") {
    super(`Setup import ${code}`);
    this.name = "SetupImportStoreError";
  }
}

export async function bootstrapSetupImportDatabase(db: Kysely<SetupImportDatabase>): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(279800002)`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS setup_import_runs (
        id UUID PRIMARY KEY,
        owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
        status TEXT NOT NULL CHECK (status IN ('preview', 'running', 'paused', 'completed', 'partial', 'cancelled', 'failed')),
        doc JSONB NOT NULL,
        revision INTEGER NOT NULL CHECK (revision >= 0),
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      )
    `.execute(trx);
    await sql`ALTER TABLE setup_import_runs ADD COLUMN IF NOT EXISTS opencode_session_ids JSONB`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS setup_import_runs_owner ON setup_import_runs (owner_id, created_at DESC)`.execute(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS setup_import_files (
        owner_id TEXT NOT NULL CHECK (char_length(owner_id) BETWEEN 1 AND 256),
        run_id UUID NOT NULL,
        item_id TEXT NOT NULL CHECK (char_length(item_id) <= 128),
        source TEXT NOT NULL CHECK (char_length(source) <= 32),
        content_sha256 TEXT NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
        target_path TEXT NOT NULL CHECK (char_length(target_path) <= 512),
        bytes BIGINT NOT NULL CHECK (bytes >= 0),
        created_at TIMESTAMPTZ NOT NULL,
        undone_at TIMESTAMPTZ
      )
    `.execute(trx);
    await sql`CREATE UNIQUE INDEX IF NOT EXISTS setup_import_files_live ON setup_import_files (owner_id, source, content_sha256) WHERE undone_at IS NULL`.execute(trx);
    await sql`CREATE INDEX IF NOT EXISTS setup_import_files_item ON setup_import_files (owner_id, run_id, item_id)`.execute(trx);
  });
}

export class SetupImportStore {
  constructor(private readonly db: Kysely<SetupImportDatabase>, private readonly now: () => Date = () => new Date()) {}

  async insertRun(ownerId: string, run: ImportRun, openCodeSessions: readonly string[] | null = null): Promise<ImportRun> {
    const at = this.now();
    await this.db.insertInto("setup_import_runs").values({
      id: run.id, owner_id: ownerId, status: run.status, doc: JSON.stringify(run),
      opencode_session_ids: openCodeSessions === null ? null : JSON.stringify(openCodeSessions),
      revision: run.revision, created_at: at, updated_at: at,
    }).execute();
    return run;
  }

  async getOpenCodeSessionIds(ownerId: string, runId: string): Promise<string[]> {
    const row = await this.db.selectFrom("setup_import_runs").select("opencode_session_ids")
      .where("id", "=", runId).where("owner_id", "=", ownerId).executeTakeFirst();
    if (!row) throw new SetupImportStoreError("not_found");
    return row.opencode_session_ids ?? [];
  }

  async getRun(ownerId: string, runId: string): Promise<ImportRun> {
    const row = await this.db.selectFrom("setup_import_runs").select("doc").where("id", "=", runId).where("owner_id", "=", ownerId).executeTakeFirst();
    if (!row) throw new SetupImportStoreError("not_found");
    return ImportRunSchema.parse(row.doc);
  }

  /** Writes `next` only if the stored run is still at `baseRevision`; returns the stored document. */
  async saveRun(ownerId: string, baseRevision: number, next: ImportRun): Promise<ImportRun> {
    const stored = { ...next, revision: baseRevision + 1 };
    const row = await this.db.updateTable("setup_import_runs")
      .set({ doc: JSON.stringify(stored), status: stored.status, revision: stored.revision, updated_at: this.now() })
      .where("id", "=", next.id).where("owner_id", "=", ownerId).where("revision", "=", baseRevision)
      .returning("id").executeTakeFirst();
    if (!row) {
      const exists = await this.db.selectFrom("setup_import_runs").select("id").where("id", "=", next.id).where("owner_id", "=", ownerId).executeTakeFirst();
      throw new SetupImportStoreError(exists ? "conflict" : "not_found");
    }
    return stored;
  }

  /** Records one imported file; false when this content is already imported (a re-run skips it). */
  async recordFile(ownerId: string, file: { runId: string; itemId: string; source: string; sha256: string; targetPath: string; bytes: number }): Promise<boolean> {
    const row = await this.db.insertInto("setup_import_files").values({
      owner_id: ownerId, run_id: file.runId, item_id: file.itemId, source: file.source, content_sha256: file.sha256, target_path: file.targetPath,
      bytes: file.bytes, created_at: this.now(), undone_at: null,
    }).onConflict((oc) => oc.columns(["owner_id", "source", "content_sha256"]).where("undone_at", "is", null).doNothing())
      .returning("content_sha256").executeTakeFirst();
    return row !== undefined;
  }

  async isImported(ownerId: string, source: string, sha256: string): Promise<boolean> {
    const row = await this.db.selectFrom("setup_import_files").select("content_sha256")
      .where("owner_id", "=", ownerId).where("source", "=", source).where("content_sha256", "=", sha256).where("undone_at", "is", null).executeTakeFirst();
    return row !== undefined;
  }

  /** Marks an item's files undone and returns their paths for removal (outside the statement). */
  async undoFiles(ownerId: string, runId: string, itemId: string): Promise<string[]> {
    const rows = await this.db.updateTable("setup_import_files").set({ undone_at: this.now() })
      .where("owner_id", "=", ownerId).where("run_id", "=", runId).where("item_id", "=", itemId).where("undone_at", "is", null)
      .returning("target_path").execute();
    return rows.map((row) => row.target_path);
  }

  /** Live imported sessions per source, for the Welcome Report. */
  async importedBySource(ownerId: string): Promise<Array<{ source: string; files: number }>> {
    const rows = await this.db.selectFrom("setup_import_files").select(["source", sql<string>`count(*)`.as("files")])
      .where("owner_id", "=", ownerId).where("undone_at", "is", null).groupBy("source").execute();
    return rows.map((row) => ({ source: row.source, files: Number(row.files) }));
  }
}
