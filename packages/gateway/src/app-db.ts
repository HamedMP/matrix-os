import { createHash } from "node:crypto";
import { APP_DB_BUILTIN_COLUMNS } from "@matrix-os/contracts/app-data";
import { observePostgresPoolErrors } from "@matrix-os/observability/postgres";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import { parseAppSlug, isSafeName, type AppSlug } from "./app-db-types.js";

export type { AppSlug };

export interface AppDb {
  bootstrap(): Promise<void>;
  createAppSchema(slug: string): Promise<void>;
  dropAppSchema(slug: string): Promise<void>;
  createTable(
    schema: string,
    table: string,
    columns: Record<string, string>,
    indexes?: string[],
    uniqueIndexes?: string[],
  ): Promise<void>;
  raw(query: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  transaction<T>(work: (transaction: Transaction<unknown>) => Promise<T>): Promise<T>;
  destroy(): Promise<void>;
}

const TYPE_MAP: Record<string, string> = {
  text: "text",
  string: "text",
  boolean: "boolean",
  bool: "boolean",
  integer: "integer",
  int: "integer",
  float: "double precision",
  number: "double precision",
  date: "date",
  timestamptz: "timestamptz",
  timestamp: "timestamptz",
  json: "jsonb",
  jsonb: "jsonb",
  uuid: "uuid",
};

function pgType(t: string): string {
  return TYPE_MAP[t.toLowerCase()] ?? "text";
}

export interface AppDbWithKysely {
  db: AppDb;
  kysely: Kysely<any>;
}

/** On `executor`: pass a transaction to make the statement part of it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a Kysely<any> or a Transaction<any>; the statements are raw SQL.
export async function createAppSchemaOn(executor: Kysely<any>, slug: string): Promise<void> {
  parseAppSlug(slug);
  await sql.raw(`CREATE SCHEMA IF NOT EXISTS "${slug}"`).execute(executor);
}

/**
 * The commit markers of app registrations: one row per app, the token of the last registration
 * that asked for one (app-db-registry: `commitToken`, `hasAppCommit`).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see createAppSchemaOn.
export async function createAppCommitMarkersOn(executor: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS public._app_commits (
      slug         text PRIMARY KEY,
      token        text NOT NULL,
      committed_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(executor);
}

/**
 * Creates the table, adds newly declared columns and creates the declared indexes, on `executor`.
 * `strict` is for a transaction: a column that cannot be added fails the call (a failed statement
 * has already aborted the transaction). Without it, such a column is logged and skipped.
 */
export async function createAppTableOn(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see createAppSchemaOn.
  executor: Kysely<any>,
  schema: string,
  table: string,
  columns: Record<string, string>,
  indexes?: string[],
  uniqueIndexes?: string[],
  options: { strict?: boolean } = {},
): Promise<void> {
  parseAppSlug(schema);
  if (!isSafeName(table)) throw new Error(`Invalid table name: ${table}`);

  const colDefs = Object.entries(columns)
    .filter(([name]) => !APP_DB_BUILTIN_COLUMNS.includes(name))
    .map(([name, type]) => {
      if (!isSafeName(name)) throw new Error(`Invalid column name: ${name}`);
      return `"${name}" ${pgType(type)}`;
    })
    .join(", ");
  const extraColumnsSql = colDefs ? `${colDefs},` : "";

  const fullTable = `"${schema}"."${table}"`;
  await sql
    .raw(
      `CREATE TABLE IF NOT EXISTS ${fullTable} (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        ${extraColumnsSql}
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now()
      )`,
    )
    .execute(executor);

  // Migrate existing tables: add any newly-declared columns. CREATE TABLE
  // IF NOT EXISTS is a no-op when the table already exists, so without this
  // an app that adds/renames a storage column would 500 on insert/find
  // ("column X does not exist"). ADD COLUMN IF NOT EXISTS is idempotent.
  for (const [name, type] of Object.entries(columns)) {
    if (APP_DB_BUILTIN_COLUMNS.includes(name) || !isSafeName(name)) continue;
    try {
      await sql
        .raw(`ALTER TABLE ${fullTable} ADD COLUMN IF NOT EXISTS "${name}" ${pgType(type)}`)
        .execute(executor);
    } catch (err) {
      console.error(
        `[app-db] Failed to migrate column "${schema}.${table}.${name}":`,
        err instanceof Error ? err.message : String(err),
      );
      if (options.strict) throw err;
    }
  }

  if (indexes) {
    for (const col of indexes) {
      if (!isSafeName(col)) throw new Error(`Invalid index column name: ${col}`);
      await ensureColumnIndex(executor, schema, table, col, false);
    }
  }

  if (uniqueIndexes) {
    for (const col of uniqueIndexes) {
      if (!isSafeName(col)) throw new Error(`Invalid unique index column name: ${col}`);
      await ensureColumnIndex(executor, schema, table, col, true);
    }
  }
}

/** PostgreSQL cuts a longer identifier to this many bytes, without an error. */
const MAX_IDENTIFIER_BYTES = 63;

/**
 * Whether the table has the declared index: a valid plain B-tree index on exactly this column,
 * unique or not as declared, whatever it is called.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see createAppSchemaOn.
async function hasColumnIndex(executor: Kysely<any>, schema: string, table: string, column: string, unique: boolean): Promise<boolean> {
  const found = await sql<{ present: boolean }>`
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_catalog.pg_am am ON am.oid = idx.relam
      JOIN pg_catalog.pg_class tbl ON tbl.oid = i.indrelid
      JOIN pg_catalog.pg_namespace ns ON ns.oid = tbl.relnamespace
      JOIN pg_catalog.pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = i.indkey[0]
      WHERE ns.nspname = ${schema} AND tbl.relname = ${table} AND att.attname = ${column}
        AND i.indisunique = ${unique} AND i.indisvalid AND i.indnatts = 1
        AND i.indpred IS NULL AND i.indexprs IS NULL AND am.amname = 'btree'
    ) AS present
  `.execute(executor);
  return found.rows[0]?.present === true;
}

/**
 * Creates the declared index on one column unless the table already has it.
 *
 * The name was always `<prefix>_<schema>_<table>_<column>`. That is not one name per index: past
 * 63 bytes PostgreSQL cuts it, and "b_c" + "d" joins to the same text as "b" + "c_d". With
 * `IF NOT EXISTS`, the second index of such a pair was skipped and its rule never enforced. So:
 * - An index with the declared definition is kept under whatever name it has (installs from
 *   before keep theirs; nothing is renamed or dropped).
 * - A new index takes the old name only when it fits and is free. Otherwise its name is cut to
 *   fit and ends in a hash of the schema, table and column.
 * - The definition is checked again after the create. A name that is still taken by something
 *   else fails the call: a declared rule is never reported as created when it was not.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see createAppSchemaOn.
async function ensureColumnIndex(executor: Kysely<any>, schema: string, table: string, column: string, unique: boolean): Promise<void> {
  if (await hasColumnIndex(executor, schema, table, column, unique)) return;
  const prefix = unique ? "uidx" : "idx";
  const legacy = `${prefix}_${schema}_${table}_${column}`.replace(/-/g, "_");
  let name = legacy;
  const taken = Buffer.byteLength(legacy) > MAX_IDENTIFIER_BYTES || (await sql<{ taken: boolean }>`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname = ${schema} AND c.relname = ${legacy}
    ) AS taken
  `.execute(executor)).rows[0]?.taken !== false;
  if (taken) {
    // Safe names are ASCII, so characters are bytes: 4 + 1 + 20 + 1 + 20 + 1 + 16 = 63 at most.
    const hash = createHash("sha256").update(`${prefix}\0${schema}\0${table}\0${column}`).digest("hex").slice(0, 16);
    name = `${prefix}_${table.slice(0, 20)}_${column.slice(0, 20)}_${hash}`.replace(/-/g, "_");
  }
  await sql
    .raw(`CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS "${name}" ON "${schema}"."${table}" ("${column}")`)
    .execute(executor);
  if (!await hasColumnIndex(executor, schema, table, column, unique)) {
    throw new Error(`Declared index could not be created: ${schema}.${table}.${column}`);
  }
}

export function createAppDb(opts: string | { dialect: any }, options: { connectionTimeoutMillis?: 2000 } = {}): AppDbWithKysely {
  // Explicit owner-host pilot composition only. Ordinary callers retain the deployed pool defaults.
  if (options.connectionTimeoutMillis !== undefined && (options.connectionTimeoutMillis !== 2000 || typeof opts !== 'string')) {
    throw new Error('Owner database configuration unavailable');
  }
  let kysely: Kysely<any>;
  let pool: pg.Pool | null = null;
  let destroyPromise: Promise<void> | undefined;

  if (typeof opts === "string") {
    pool = new pg.Pool({ connectionString: opts, max: 10, connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5000 });
    observePostgresPoolErrors(pool, (err) => {
      console.error("[app-db] Postgres connection error:", err.message);
    });
    kysely = new Kysely<any>({ dialect: new PostgresDialect({ pool }) });
  } else {
    kysely = new Kysely<any>({ dialect: opts.dialect });
  }

  const db: AppDb = {
    async bootstrap(): Promise<void> {
      await sql`
        CREATE TABLE IF NOT EXISTS public._apps (
          slug        text PRIMARY KEY,
          name        text NOT NULL,
          description text,
          version     text DEFAULT '1.0.0',
          installed_version text,
          author      text,
          category    text,
          tables      jsonb NOT NULL DEFAULT '{}',
          created_at  timestamptz DEFAULT now(),
          updated_at  timestamptz DEFAULT now()
        )
      `.execute(kysely);

      // Existing installations predate immutable install-version tracking.
      // Their NULL value is intentional: apps use it to distinguish legacy
      // user state from a genuinely fresh installation.
      await sql`
        ALTER TABLE public._apps
        ADD COLUMN IF NOT EXISTS installed_version text
      `.execute(kysely);

      await sql`
        CREATE TABLE IF NOT EXISTS public._kv (
          app         text NOT NULL,
          key         text NOT NULL,
          value       text,
          updated_at  timestamptz DEFAULT now(),
          PRIMARY KEY (app, key)
        )
      `.execute(kysely);

      await createAppCommitMarkersOn(kysely);

      await sql`
        CREATE TABLE IF NOT EXISTS public.users (
          id          text PRIMARY KEY,
          handle      text UNIQUE,
          created_at  timestamptz DEFAULT now()
        )
      `.execute(kysely);
    },

    async createAppSchema(slug: string): Promise<void> {
      await createAppSchemaOn(kysely, slug);
    },

    async dropAppSchema(slug: string): Promise<void> {
      parseAppSlug(slug);
      await sql.raw(`DROP SCHEMA IF EXISTS "${slug}" CASCADE`).execute(kysely);
    },

    async createTable(
      schema: string,
      table: string,
      columns: Record<string, string>,
      indexes?: string[],
      uniqueIndexes?: string[],
    ): Promise<void> {
      await createAppTableOn(kysely, schema, table, columns, indexes, uniqueIndexes);
    },

    async raw(
      query: string,
      params?: unknown[],
    ): Promise<{ rows: Record<string, unknown>[] }> {
      if (pool) {
        const result = await pool.query(query, params);
        return { rows: result.rows };
      }
      // For pglite/non-pg-pool: build a parameterized sql tagged template
      if (params && params.length > 0) {
        const parts = query.split(/\$\d+/);
        // Kysely's sql() expects TemplateStringsArray which has a .raw property
        const strings = Object.assign([...parts], { raw: [...parts] }) as unknown as TemplateStringsArray;
        const compiled = sql(strings, ...params);
        const result = await compiled.execute(kysely);
        return { rows: (result.rows ?? []) as Record<string, unknown>[] };
      }
      const result = await sql.raw(query).execute(kysely);
      return { rows: (result.rows ?? []) as Record<string, unknown>[] };
    },

    transaction: (work) => kysely.transaction().execute(work),

    destroy(): Promise<void> {
      destroyPromise ??= (async () => {
        await kysely.destroy();
        // raw() can use the pool before Kysely initializes its lazy driver.
        // In that case Kysely never owns a live driver to close this pool.
        if (pool && !pool.ending) await pool.end();
      })();
      return destroyPromise;
    },
  };

  return { db, kysely };
}

export { parseAppSlug } from "./app-db-types.js";
