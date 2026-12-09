import { sql, type Kysely, type Transaction } from 'kysely';

type Executor = Kysely<unknown> | Transaction<unknown>;

async function present(db: Executor): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass('studio_rail_preferences') IS NOT NULL AS present`.execute(db);
  return Boolean(row.rows[0]?.present);
}

/** Account export (D66): the owner's rail row, or null when they never customized it. */
export async function exportStudioRailOwner(db: Executor, owner: string) {
  if (!(await present(db))) return null;
  const rows = await sql<{ rail_order: string[]; hidden: string[]; revision: number; updated_at: Date }>`
    SELECT rail_order, hidden, revision, updated_at FROM studio_rail_preferences WHERE owner = ${owner}`.execute(db);
  return rows.rows[0] ?? null;
}

/** Account deletion (D66). */
export async function eraseStudioRailOwner(db: Executor, owner: string): Promise<void> {
  if (!(await present(db))) return;
  await sql`DELETE FROM studio_rail_preferences WHERE owner = ${owner}`.execute(db);
}
