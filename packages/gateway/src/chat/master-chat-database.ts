import { sql, type Kysely } from "kysely";

/** Stack D expand (spec 2783 data model): one nullable column plus a unique partial index. Idempotent. */
export async function bootstrapMasterChats<Database>(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS master_scope TEXT`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_master_scope
    ON chats(owner_type, owner_id, master_scope) WHERE master_scope IS NOT NULL`.execute(db);
}
