import { sql, type Kysely } from "kysely";

/**
 * Stack A expand (spec 2783 data model), additive and idempotent. `rewound_by` is created right after
 * `chat_messages`, because the shared visibility predicate reads it on every transcript query.
 */
export async function bootstrapChatRewoundColumn<Database>(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS rewound_by TEXT`.execute(db);
  // The Run's latest activity sequence when this reply last changed, so a rewind to it can hide the activity after it.
  await sql`ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS run_activity_seq BIGINT`.execute(db);
}

export async function bootstrapChatBranching<Database>(db: Kysely<Database>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS chat_rewinds (
      id TEXT PRIMARY KEY CHECK (id ~ '^rwd_[A-Za-z0-9]{8,64}$'),
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      client_request_id TEXT NOT NULL,
      through_message_id TEXT NOT NULL,
      through_seq BIGINT NOT NULL,
      hidden_messages INTEGER NOT NULL CHECK (hidden_messages >= 0),
      revision_after BIGINT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('applied', 'undone')),
      files_restored BOOLEAN NOT NULL DEFAULT FALSE,
      checkpoint_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      undone_at TIMESTAMPTZ,
      UNIQUE (chat_id, client_request_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_rewinds_chat ON chat_rewinds(chat_id, created_at DESC)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_rewinds_revision ON chat_rewinds(chat_id, revision_after DESC)`.execute(db);
  // The cut inside the anchor Turn, captured under the rewind's Chat lock. While the rewind is applied, the anchor
  // Turn's attempts in (hidden_after_attempt, hidden_through_attempt] and the retained Run's activity after
  // retained_run_seq stay hidden. Rows written before these columns keep their earlier behaviour (all NULL).
  await sql`ALTER TABLE chat_rewinds ADD COLUMN IF NOT EXISTS anchor_turn_id TEXT`.execute(db);
  await sql`ALTER TABLE chat_rewinds ADD COLUMN IF NOT EXISTS hidden_after_attempt INTEGER`.execute(db);
  await sql`ALTER TABLE chat_rewinds ADD COLUMN IF NOT EXISTS hidden_through_attempt INTEGER`.execute(db);
  await sql`ALTER TABLE chat_rewinds ADD COLUMN IF NOT EXISTS retained_run_id TEXT`.execute(db);
  await sql`ALTER TABLE chat_rewinds ADD COLUMN IF NOT EXISTS retained_run_seq BIGINT`.execute(db);
  // Each activity's position in its Run's write order. An in-place rewrite keeps `run_seq` but moves this, so a
  // retained reply's `run_activity_seq` (the same order) hides activity rewritten after it. NULL means `run_seq`.
  await sql`ALTER TABLE chat_run_events ADD COLUMN IF NOT EXISTS write_seq BIGINT`.execute(db);
  // The state an activity had before an in-place rewrite, kept only when a reply of its Run was written in between,
  // so a rewind to that reply shows the activity as it was (capped per activity). Read only under an applied cut.
  await sql`
    CREATE TABLE IF NOT EXISTS chat_run_event_versions (
      event_id TEXT NOT NULL REFERENCES chat_run_events(id) ON DELETE CASCADE,
      write_seq BIGINT NOT NULL,
      event JSONB NOT NULL,
      PRIMARY KEY (event_id, write_seq)
    )
  `.execute(db);
  // One receipt per fork request: a replay returns the same fork only for the same request digest. The receipt
  // outlives its fork: deleting the fork clears fork_chat_id, and that tombstone answers a later replay as deleted.
  await sql`
    CREATE TABLE IF NOT EXISTS chat_fork_receipts (
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      client_request_id TEXT NOT NULL,
      parent_chat_id TEXT NOT NULL,
      request_digest TEXT NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
      fork_chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, client_request_id)
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_chat_fork_receipts_fork ON chat_fork_receipts(fork_chat_id)`.execute(db);
  // Receipts created with the earlier cascading reference keep their row when the fork is deleted from now on.
  await sql`
    DO $$
    DECLARE cascade_fk TEXT;
    BEGIN
      SELECT conname INTO cascade_fk FROM pg_constraint
        WHERE conrelid = 'chat_fork_receipts'::regclass AND contype = 'f' AND confdeltype = 'c' LIMIT 1;
      IF cascade_fk IS NOT NULL THEN
        EXECUTE format('ALTER TABLE chat_fork_receipts DROP CONSTRAINT %I', cascade_fk);
        ALTER TABLE chat_fork_receipts ALTER COLUMN fork_chat_id DROP NOT NULL;
        ALTER TABLE chat_fork_receipts ADD CONSTRAINT chat_fork_receipts_fork_chat_id_fkey
          FOREIGN KEY (fork_chat_id) REFERENCES chats(id) ON DELETE SET NULL;
      END IF;
    END $$
  `.execute(db);
  // What the fork copied when it was created; a replay answers with this, not the fork's current length.
  await sql`ALTER TABLE chat_fork_receipts ADD COLUMN IF NOT EXISTS copied_messages INTEGER CHECK (copied_messages >= 0)`.execute(db);
  await sql`ALTER TABLE chat_run_adapter_state ADD COLUMN IF NOT EXISTS invalidated_at TIMESTAMPTZ`.execute(db);
  await sql`ALTER TABLE chat_side_threads ADD COLUMN IF NOT EXISTS forked_from_seq BIGINT`.execute(db);
  // Each anchor keeps its own side conversation: a message belongs to the anchor it was asked under.
  await sql`ALTER TABLE chat_side_messages ADD COLUMN IF NOT EXISTS forked_from_seq BIGINT`.execute(db);
}
