import { sql, type Kysely } from "kysely";
import { bootstrapChatMemoryLearning } from "./chat-learning-database.js";

/**
 * Stack C expand (spec 2783 data model). Postgres only, idempotent, additive: the previous host bundle never
 * reads these tables. `content_tsv` is generated so search never parses content in the request path.
 */
export async function bootstrapMemory<Database>(db: Kysely<Database>): Promise<void> {
  await bootstrapChatMemoryLearning(db);
  await sql`
    CREATE TABLE IF NOT EXISTS memory_items (
      id TEXT PRIMARY KEY CHECK (id ~ '^umem_[A-Za-z0-9_-]{8,64}$'),
      owner_type TEXT NOT NULL CHECK (owner_type IN ('personal', 'organization')),
      owner_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('preference', 'fact', 'instruction', 'episode')),
      content TEXT NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4096),
      content_tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED,
      content_hash TEXT NOT NULL,
      scope TEXT NOT NULL CHECK (scope IN ('everywhere', 'project', 'private')),
      scope_ref TEXT,
      source JSONB NOT NULL CHECK (octet_length(source::text) <= 6144),
      state TEXT NOT NULL CHECK (state IN ('active', 'suggested', 'forgotten')),
      pinned BOOLEAN NOT NULL DEFAULT FALSE,
      revision BIGINT NOT NULL DEFAULT 0,
      legacy_id TEXT,
      use_count BIGINT NOT NULL DEFAULT 0,
      last_used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      forgotten_at TIMESTAMPTZ
    )
  `.execute(db);
  // When an edit last moved the memory out of Private. A run that started before then may hold its private text.
  await sql`ALTER TABLE memory_items ADD COLUMN IF NOT EXISTS left_private_at TIMESTAMPTZ`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_items_live_hash
    ON memory_items(owner_type, owner_id, content_hash) WHERE state <> 'forgotten'`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_memory_items_live
    ON memory_items(owner_type, owner_id, state, pinned DESC, updated_at DESC, id DESC) WHERE state <> 'forgotten'`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_memory_items_tsv ON memory_items USING GIN (content_tsv)`.execute(db);
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_memory_items_legacy
    ON memory_items(owner_type, owner_id, legacy_id) WHERE legacy_id IS NOT NULL`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS memory_suppressions (
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, content_hash)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS memory_usages (
      memory_id TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
      consumer_kind TEXT NOT NULL CHECK (consumer_kind IN ('chat', 'rabbit', 'kernel')),
      consumer_id TEXT NOT NULL,
      label TEXT,
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (memory_id, consumer_kind, consumer_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS memory_settings (
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      paused BOOLEAN NOT NULL DEFAULT FALSE,
      legacy_import_at TIMESTAMPTZ,
      revision BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id)
    )
  `.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS memory_forget_requests (
      owner_type TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      client_request_id TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (owner_type, owner_id, client_request_id)
    )
  `.execute(db);
}
