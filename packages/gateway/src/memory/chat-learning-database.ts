import { sql, type Kysely } from "kysely";

/** Stack C expand: the per-chat "Remember this chat" switch (R16). Additive and idempotent. */
export async function bootstrapChatMemoryLearning<Database>(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS memory_learning TEXT NOT NULL DEFAULT 'on'`.execute(db);
  await sql`DO $$ BEGIN
      ALTER TABLE chats ADD CONSTRAINT chats_memory_learning_check CHECK (memory_learning IN ('on', 'off'));
    EXCEPTION WHEN duplicate_object THEN NULL; END $$`.execute(db);
  // The switch's own revision: a write based on a superseded state is refused in the UPDATE.
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS memory_learning_revision BIGINT NOT NULL DEFAULT 0`.execute(db);
}
