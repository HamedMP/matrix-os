/**
 * Owner Postgres schema of the office homes (spec 2788 §5). Versioned
 * migrations run once each, in order, inside a transaction that holds the
 * `matrix-office-home-schema` advisory lock, so concurrent gateways apply a
 * version exactly once. CHECK constraints mirror the contract's Zod bounds.
 */
import { sql, type ColumnType, type Kysely, type Transaction } from "kysely";
import { OFFICE_HOME_MAX_ROWS } from "@matrix-os/contracts/office-home";

type Timestamp = ColumnType<Date | string, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<Date | string | null, Date | string | null | undefined, Date | string | null>;
type Revision = ColumnType<number | string, number | undefined, number>;
type Json<T> = ColumnType<T, string | null | undefined, string | null>;

export interface OfficeHomeDatabase {
  office_home_schema_migrations: { version: number; name: string; applied_at: ColumnType<Date | string, never, never> };
  office_home_items: {
    owner_id: string;
    id: string;
    app: string;
    path: string;
    name: string;
    source: string;
    source_label: string;
    last_opened_at: Timestamp;
    last_edited_at: NullableTimestamp;
    last_edited_by_kind: ColumnType<string | null, string | null | undefined, string | null>;
    last_edited_by_label: ColumnType<string | null, string | null | undefined, string | null>;
    pinned_at: NullableTimestamp;
    anchor: Json<unknown | null>;
    revision: Revision;
    removed_at: NullableTimestamp;
    /** The caller's operation id of the removal, while the row stays removed. */
    removal_op: ColumnType<string | null, string | null | undefined, string | null>;
    created_at: Timestamp;
    updated_at: Timestamp;
  };
}

export type OfficeHomeDb = Kysely<OfficeHomeDatabase>;
export type OfficeHomeTrx = Transaction<OfficeHomeDatabase>;

async function migrateOfficeHomeV1(trx: OfficeHomeTrx): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS office_home_items (
      owner_id TEXT NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 256),
      id UUID PRIMARY KEY,
      app TEXT NOT NULL CHECK (app IN ('docs', 'sheets')),
      path TEXT NOT NULL CHECK (length(path) BETWEEN 1 AND 4096),
      name TEXT NOT NULL CHECK (length(name) <= 255),
      source TEXT NOT NULL CHECK (source IN ('this_computer', 'matrix_home', 'drive', 'org_drive', 'shared')),
      source_label TEXT NOT NULL CHECK (length(source_label) <= 80),
      last_opened_at TIMESTAMPTZ NOT NULL,
      last_edited_at TIMESTAMPTZ,
      last_edited_by_kind TEXT CHECK (last_edited_by_kind IS NULL OR last_edited_by_kind IN ('owner', 'agent', 'member')),
      last_edited_by_label TEXT CHECK (last_edited_by_label IS NULL OR length(last_edited_by_label) <= 80),
      pinned_at TIMESTAMPTZ,
      anchor JSONB,
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision >= 1),
      removed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (owner_id, app, path)
    )`,
    `CREATE INDEX IF NOT EXISTS office_home_items_recent
      ON office_home_items (owner_id, app, removed_at, last_opened_at DESC, id)`,
    `CREATE INDEX IF NOT EXISTS office_home_items_pinned
      ON office_home_items (owner_id, app, pinned_at DESC, id) WHERE pinned_at IS NOT NULL AND removed_at IS NULL`,
  ];
  for (const statement of statements) await sql.raw(statement).execute(trx);
}

export interface OfficeHomeMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (trx: OfficeHomeTrx) => Promise<void>;
}

/** Applied in order; never edit a released version, add a new one. */
export const OFFICE_HOME_MIGRATIONS: readonly OfficeHomeMigration[] = [
  { version: 1, name: "office_home_items", up: migrateOfficeHomeV1 },
  { version: 2, name: "office_home_removal_op", up: async (trx) => { await sql`ALTER TABLE office_home_items ADD COLUMN IF NOT EXISTS removal_op UUID`.execute(trx); } },
];

export class OfficeHomeSchemaError extends Error {
  constructor(readonly code: "newer_schema" | "unordered_migrations") {
    super(code);
    this.name = "OfficeHomeSchemaError";
  }
}

function lock(trx: OfficeHomeTrx) {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-office-home-schema', 0))`.execute(trx);
}

/** Brings the owner database up to the newest office home schema this gateway knows. */
export async function bootstrapOfficeHomeDatabase(
  db: OfficeHomeDb,
  migrations: readonly OfficeHomeMigration[] = OFFICE_HOME_MIGRATIONS,
): Promise<{ applied: number[] }> {
  if (migrations.some((migration, index) => migration.version !== index + 1)) throw new OfficeHomeSchemaError("unordered_migrations");
  await db.transaction().execute(async (trx) => {
    await lock(trx);
    await sql`
      CREATE TABLE IF NOT EXISTS office_home_schema_migrations (
        version INTEGER PRIMARY KEY CHECK (version > 0),
        name TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{0,63}$'),
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `.execute(trx);
  });
  const applied: number[] = [];
  for (const migration of migrations) {
    const ran = await db.transaction().execute(async (trx) => {
      await lock(trx);
      const newest = await trx.selectFrom("office_home_schema_migrations").select(sql<number>`max(version)`.as("version")).executeTakeFirst();
      if (Number(newest?.version ?? 0) > migrations.length) throw new OfficeHomeSchemaError("newer_schema");
      const existing = await trx.selectFrom("office_home_schema_migrations").select("version")
        .where("version", "=", migration.version).executeTakeFirst();
      if (existing) return false;
      await migration.up(trx);
      await trx.insertInto("office_home_schema_migrations").values({ version: migration.version, name: migration.name }).execute();
      return true;
    });
    if (ran) applied.push(migration.version);
  }
  return { applied };
}

export { OFFICE_HOME_MAX_ROWS };
