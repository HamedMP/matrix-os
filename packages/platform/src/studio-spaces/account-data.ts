import { sql, type Kysely, type Transaction } from 'kysely';

type Executor = Kysely<unknown> | Transaction<unknown>;

async function present(db: Executor) {
  const result = await sql<{ present: boolean }>`SELECT to_regclass('studio_spaces') IS NOT NULL AS present`.execute(db);
  return Boolean(result.rows[0]?.present);
}

export async function exportStudioSpacesOwner(db: Executor, owner: string) {
  if (!await present(db)) return { spaces: [], memberships: [] };
  const spaces = await sql`SELECT id, settings, revision, updated_at FROM studio_spaces
    WHERE owner = ${owner} AND deleted_at IS NULL ORDER BY id`.execute(db);
  const members = await sql`SELECT space_id, item, present FROM studio_space_members
    WHERE owner = ${owner} ORDER BY space_id, item_key`.execute(db);
  return { spaces: spaces.rows, memberships: members.rows };
}

export async function eraseStudioSpacesOwner(db: Executor, owner: string) {
  if (await present(db)) await sql`DELETE FROM studio_spaces WHERE owner = ${owner}`.execute(db);
}
