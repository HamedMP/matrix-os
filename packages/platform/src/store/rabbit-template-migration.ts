import { sql, type Transaction } from 'kysely';
import type { PlatformDatabase } from '../db.js';

export const RABBIT_TEMPLATE_SCHEMA_SCOPE = 'matrix-store-rabbit-templates';

export async function migrateStoreRabbitTemplates(db: Transaction<PlatformDatabase>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS store_rabbit_template_links (
      slug TEXT PRIMARY KEY,
      creator_id TEXT NOT NULL REFERENCES users(clerk_id) ON DELETE CASCADE,
      source_machine_id TEXT NOT NULL,
      source_slot TEXT NOT NULL,
      client_request_id TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      version_sha256 TEXT NOT NULL,
      template_json TEXT NOT NULL,
      title TEXT NOT NULL,
      team_id TEXT,
      require_sign_in BOOLEAN NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      CONSTRAINT store_rabbit_template_publish_request UNIQUE
        (creator_id, source_machine_id, source_slot, client_request_id),
      CONSTRAINT store_rabbit_template_max_bytes CHECK (octet_length(template_json) <= 65536),
      CONSTRAINT store_rabbit_template_team_sign_in CHECK (team_id IS NULL OR require_sign_in)
    )
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_store_rabbit_template_creator_slug
    ON store_rabbit_template_links (creator_id, slug) WHERE revoked_at IS NULL
  `.execute(db);
}
