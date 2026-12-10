import { sql, type Kysely, type Transaction } from 'kysely';

type Executor = Kysely<unknown> | Transaction<unknown>;

async function present(db: Executor, table: string): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass(${table}) IS NOT NULL AS present`.execute(db);
  return Boolean(row.rows[0]?.present);
}

/**
 * Account export: the owner's Studio layout config per surface and its kept versions (at most 50 per surface; the
 * rail's own record is exported by studio-rail). Empty on a database without the tables.
 */
export async function exportStudioUiOwner(db: Executor, owner: string) {
  const configs = (await present(db, 'studio_ui_config'))
    ? (await sql<{ surface: string; config: unknown; revision: number; updated_at: Date }>`
        SELECT surface, config, revision, updated_at FROM studio_ui_config WHERE owner = ${owner} ORDER BY surface`.execute(db)).rows
    : [];
  const history = (await present(db, 'studio_ui_config_history'))
    ? (await sql<{ surface: string; revision: number; config: unknown; created_at: Date }>`
        SELECT surface, revision, config, created_at FROM studio_ui_config_history WHERE owner = ${owner}
        ORDER BY surface, revision`.execute(db)).rows
    : [];
  return { configs, history };
}

/** Account deletion: both owner tables in one transaction (the caller's, or one of its own). */
export async function eraseStudioUiOwner(db: Executor, owner: string): Promise<void> {
  const erase = async (x: Executor) => {
    if (await present(x, 'studio_ui_config_history')) await sql`DELETE FROM studio_ui_config_history WHERE owner = ${owner}`.execute(x);
    if (await present(x, 'studio_ui_config')) await sql`DELETE FROM studio_ui_config WHERE owner = ${owner}`.execute(x);
  };
  if (db.isTransaction) await erase(db);
  else await (db as Kysely<unknown>).transaction().execute(erase);
}
