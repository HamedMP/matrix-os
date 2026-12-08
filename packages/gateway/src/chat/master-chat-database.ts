import { sql, type Kysely } from "kysely";

/** Stack D expand (spec 2783 data model): one nullable column plus a unique partial index. Idempotent. */
export async function bootstrapMasterChats<Database>(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS master_scope TEXT`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_chats_master_scope
    ON chats(owner_type, owner_id, master_scope) WHERE master_scope IS NOT NULL`.execute(db);
  // Which chat id Ensure creates for an owner and scope. One insert picks the id, so concurrent ensures agree on it
  // without a client-visible create-request key. The claim goes with its chat, so a deleted master is created afresh;
  // the reference is checked at commit because the claim is written just before its chat.
  await sql`
    CREATE TABLE IF NOT EXISTS chat_master_claims (
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      master_scope TEXT NOT NULL,
      chat_id TEXT NOT NULL UNIQUE REFERENCES chats(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, master_scope)
    )
  `.execute(db);
}
