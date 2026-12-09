import { sql, type Kysely } from "kysely";

/** Stack C expand: the per-chat "Remember this chat" switch (R16) and the run's private-memory marker. Additive and idempotent. */
export async function bootstrapChatMemoryLearning<Database>(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS memory_learning TEXT NOT NULL DEFAULT 'on'`.execute(db);
  await sql`DO $$ BEGIN
      ALTER TABLE chats ADD CONSTRAINT chats_memory_learning_check CHECK (memory_learning IN ('on', 'off'));
    EXCEPTION WHEN duplicate_object THEN NULL; END $$`.execute(db);
  // The switch's own revision: a write based on a superseded state is refused in the UPDATE.
  await sql`ALTER TABLE chats ADD COLUMN IF NOT EXISTS memory_learning_revision BIGINT NOT NULL DEFAULT 0`.execute(db);
  // Whether the run was given any of the owner's private memories (prompt or recall). Never the text itself: a live
  // run with this set keeps its private chat from being shared.
  await sql`ALTER TABLE chat_runs ADD COLUMN IF NOT EXISTS received_private_memory BOOLEAN NOT NULL DEFAULT false`.execute(db);
}
