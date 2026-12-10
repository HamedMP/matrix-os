import { sql, type Kysely, type Transaction } from 'kysely';

type Executor = Kysely<unknown> | Transaction<unknown>;

async function present(db: Executor, table = 'computer_identities'): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass(${table}) IS NOT NULL AS present`.execute(db);
  return Boolean(row.rows[0]?.present);
}

/** Account export: the owner's theme for default computer names, or null when they never picked one. */
export async function exportComputerNameThemeOwner(db: Executor, owner: string) {
  if (!(await present(db, 'computer_identity_settings'))) return null;
  const rows = await sql<{ name_theme: string; revision: number; updated_at: Date }>`
    SELECT name_theme, revision, updated_at FROM computer_identity_settings WHERE owner = ${owner}`.execute(db);
  return rows.rows[0] ?? null;
}

/** Account export (spec 2795): the icons, colors and names the owner chose, one row per computer; empty when none. */
export async function exportComputerIdentitiesOwner(db: Executor, owner: string) {
  if (!(await present(db))) return [];
  const rows = await sql<{ computer_id: string; color: string | null; emoji: string | null; icon: string | null; name: string | null; revision: number; updated_at: Date }>`
    SELECT computer_id, color, emoji, icon, name, revision, updated_at FROM computer_identities WHERE owner = ${owner} ORDER BY computer_id`.execute(db);
  return rows.rows;
}

/**
 * Account deletion: the owner's identities and name theme, in one transaction (the caller's, or one of its own), so a
 * failure on one table never leaves the other erased (WS-15).
 */
export async function eraseComputerIdentitiesOwner(db: Executor, owner: string): Promise<void> {
  const erase = async (x: Executor) => {
    if (await present(x)) await sql`DELETE FROM computer_identities WHERE owner = ${owner}`.execute(x);
    if (await present(x, 'computer_identity_settings')) await sql`DELETE FROM computer_identity_settings WHERE owner = ${owner}`.execute(x);
  };
  if (db.isTransaction) await erase(db);
  else await (db as Kysely<unknown>).transaction().execute(erase);
}
