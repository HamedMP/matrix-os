import { sql, type Kysely } from "kysely";

/**
 * Spec 2707: connecting a standalone self-host install to a Matrix account
 * changes the gateway owner (MATRIX_USER_ID) from `self-host-<handle>` to the
 * enrolled account id. `matrix-connect` records the old id as
 * MATRIX_PREVIOUS_USER_ID; on the next start the owner's records move to the
 * new id once, so Chat, Terminal, Files and Canvas history stay visible.
 */
export interface OwnerIdentityChange {
  previous: string;
  current: string;
}

export interface OwnerIdentityRekeyResult {
  status: "done" | "already-done";
  movedRows: number;
  /** schema.table.column entries left unchanged because moving them conflicted. */
  skippedColumns: string[];
}

// Only the installer's standalone id is repaired; moving one account's records
// to another account is a transfer, not a repair.
const STANDALONE_OWNER_ID = /^self-host-[A-Za-z0-9_-]{1,118}$/;
const ACCOUNT_OWNER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MARKER_TABLE = "matrix_owner_identity_rekeys";
// Unique, foreign-key, check and exclusion conflicts, a lock wait or a slow
// table: that column keeps the old id and the rest still move.
const SKIPPABLE_CODES = new Set(["23505", "23503", "23514", "23P01", "55P03", "57014"]);

// Columns that reference a person: owner_id, executing_owner_id, user_id,
// principal_id, actor_id, granted_by_actor_id, author_id, created_by, plus the
// bare owner/actor/author/user names app tables use. Ids from other services
// (external_user_id) and content columns never move, even when a value happens
// to equal the old id.
const IDENTITY_COLUMN = /^(?:(?:[a-z0-9]+_)*(?:owner|user|principal|actor|author)_id|(?:[a-z0-9]+_)*(?:created|updated|requested|invited|granted|approved|deleted)_by|owner|actor|author|user)$/;

export function isOwnerIdentityColumn(column: string): boolean {
  return !column.startsWith("external_") && IDENTITY_COLUMN.test(column);
}

export function readOwnerIdentityRekey(env: NodeJS.ProcessEnv): OwnerIdentityChange | null {
  const previous = env.MATRIX_PREVIOUS_USER_ID?.trim();
  const current = env.MATRIX_USER_ID?.trim();
  if (!previous || !current || previous === current) return null;
  if (!STANDALONE_OWNER_ID.test(previous) || !ACCOUNT_OWNER_ID.test(current)) return null;
  return { previous, current };
}

function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Moves every identity-column value exactly equal to the old id, in every user
 * table, in one transaction. Each column runs in a savepoint: a conflict keeps that
 * column's rows under the old id (never deleted); any other error rolls the
 * whole move back so the next start retries it.
 */
export async function rekeyOwnerIdentity(db: Kysely<any>, change: OwnerIdentityChange): Promise<OwnerIdentityRekeyResult> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix-owner-identity-rekey', 0))`.execute(trx);
    await sql`CREATE TABLE IF NOT EXISTS ${sql.table(MARKER_TABLE)} (
      previous_id TEXT NOT NULL,
      current_id TEXT NOT NULL,
      moved_rows BIGINT NOT NULL,
      skipped_columns TEXT NOT NULL,
      completed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (previous_id, current_id)
    )`.execute(trx);
    const done = await sql`SELECT 1 FROM ${sql.table(MARKER_TABLE)}
      WHERE previous_id = ${change.previous} AND current_id = ${change.current}`.execute(trx);
    if (done.rows.length > 0) return { status: "already-done", movedRows: 0, skippedColumns: [] };

    await sql`SET LOCAL lock_timeout = '5s'`.execute(trx);
    await sql`SET LOCAL statement_timeout = '60s'`.execute(trx);
    const columns = await sql<{ table_schema: string; table_name: string; column_name: string }>`
      SELECT c.table_schema, c.table_name, c.column_name
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema')
        AND c.table_schema NOT LIKE 'pg\\_%'
        AND c.data_type IN ('text', 'character varying')
        AND c.is_generated = 'NEVER'
        AND NOT (c.table_schema = 'public' AND c.table_name = ${MARKER_TABLE})
      ORDER BY c.table_schema, c.table_name, c.column_name`.execute(trx);

    let movedRows = 0;
    const skippedColumns: string[] = [];
    const identityColumns = columns.rows.filter(({ column_name: column }) => isOwnerIdentityColumn(column));
    for (const { table_schema: schema, table_name: table, column_name: column } of identityColumns) {
      await sql`SAVEPOINT matrix_owner_rekey_column`.execute(trx);
      try {
        const result = await sql<{ moved: number }>`WITH moved AS (
            UPDATE ${sql.id(schema, table)} SET ${sql.id(column)} = ${change.current}
            WHERE ${sql.id(column)} = ${change.previous} RETURNING 1
          ) SELECT count(*)::int AS moved FROM moved`.execute(trx);
        movedRows += result.rows[0]?.moved ?? 0;
        await sql`RELEASE SAVEPOINT matrix_owner_rekey_column`.execute(trx);
      } catch (err) {
        if (!SKIPPABLE_CODES.has(errorCode(err) ?? "")) throw err;
        await sql`ROLLBACK TO SAVEPOINT matrix_owner_rekey_column`.execute(trx);
        skippedColumns.push(`${schema}.${table}.${column}`);
      }
    }
    await sql`INSERT INTO ${sql.table(MARKER_TABLE)} (previous_id, current_id, moved_rows, skipped_columns)
      VALUES (${change.previous}, ${change.current}, ${movedRows}, ${skippedColumns.join(",")})`.execute(trx);
    return { status: "done", movedRows, skippedColumns };
  });
}

/**
 * Startup step: a failed move leaves the records under the old id (nothing is
 * lost) and the gateway still starts; the next start retries it.
 */
export async function applyOwnerIdentityRekey(
  db: Kysely<any>,
  env: NodeJS.ProcessEnv = process.env,
  log: Pick<Console, "info" | "warn" | "error"> = console,
): Promise<OwnerIdentityRekeyResult | null> {
  const change = readOwnerIdentityRekey(env);
  if (!change) return null;
  try {
    const result = await rekeyOwnerIdentity(db, change);
    if (result.status === "done") {
      log.info(`[owner-identity] moved ${result.movedRows} owner records to the connected account`);
      if (result.skippedColumns.length > 0) {
        log.warn(`[owner-identity] kept the old owner id in ${result.skippedColumns.length} conflicting columns: ${result.skippedColumns.slice(0, 20).join(", ")}`);
      }
    }
    return result;
  } catch (err) {
    log.error("[owner-identity] moving owner records to the connected account failed; retrying on the next start", err);
    return null;
  }
}
