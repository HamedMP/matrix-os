import { sql, type Kysely, type Transaction } from 'kysely';

type Executor = Kysely<unknown> | Transaction<unknown>;

async function present(db: Executor, table: string): Promise<boolean> {
  const row = await sql<{ present: boolean }>`SELECT to_regclass(${table}) IS NOT NULL AS present`.execute(db);
  return Boolean(row.rows[0]?.present);
}

/**
 * Account export (WS-15 on a19f8df91a): the owner's snooze, settle and Archive state per item and their recent undo
 * events (the item as it was before each change). Empty on a database without the tables. Bounded by the store's
 * own caps (20,000 items, 2,000 events per owner).
 */
export async function exportStudioAttentionOwner(db: Executor, owner: string) {
  const items = (await present(db, 'studio_attention_items'))
    ? (await sql<Record<string, unknown>>`SELECT item_key, item, snoozed_at, snoozed_until, snooze_until_reply, settled_at,
        settle_reason, archived_at, scopes, revision, updated_at
        FROM studio_attention_items WHERE owner = ${owner} ORDER BY item_key`.execute(db)).rows
    : [];
  const events = (await present(db, 'studio_attention_events'))
    ? (await sql<Record<string, unknown>>`SELECT id, item_key, before, after_revision, created_at
        FROM studio_attention_events WHERE owner = ${owner} ORDER BY created_at, id`.execute(db)).rows
    : [];
  return { items, events };
}

/** Account deletion: both owner tables in one transaction (the caller's, or one of its own), so neither outlives a failure of the other. */
export async function eraseStudioAttentionOwner(db: Executor, owner: string): Promise<void> {
  const erase = async (x: Executor) => {
    if (await present(x, 'studio_attention_events')) await sql`DELETE FROM studio_attention_events WHERE owner = ${owner}`.execute(x);
    if (await present(x, 'studio_attention_items')) await sql`DELETE FROM studio_attention_items WHERE owner = ${owner}`.execute(x);
  };
  if (db.isTransaction) await erase(db);
  else await (db as Kysely<unknown>).transaction().execute(erase);
}
