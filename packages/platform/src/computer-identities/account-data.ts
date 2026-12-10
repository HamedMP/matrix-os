import { sql, type Kysely, type Transaction } from 'kysely';

type Executor = Kysely<unknown> | Transaction<unknown>;

async function present(db: Executor): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass('computer_identities') IS NOT NULL AS present`.execute(db);
  return Boolean(row.rows[0]?.present);
}

/** Account export (spec 2795): the icons and colors the owner chose, one row per computer; empty when none. */
export async function exportComputerIdentitiesOwner(db: Executor, owner: string) {
  if (!(await present(db))) return [];
  const rows = await sql<{ computer_id: string; color: string; emoji: string | null; icon: string | null; revision: number; updated_at: Date }>`
    SELECT computer_id, color, emoji, icon, revision, updated_at FROM computer_identities WHERE owner = ${owner} ORDER BY computer_id`.execute(db);
  return rows.rows;
}

/** Account deletion. */
export async function eraseComputerIdentitiesOwner(db: Executor, owner: string): Promise<void> {
  if (!(await present(db))) return;
  await sql`DELETE FROM computer_identities WHERE owner = ${owner}`.execute(db);
}
