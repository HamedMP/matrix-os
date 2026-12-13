import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

export const STUDIO_SPACES_SCHEMA_REVISION = { generation: 1, fingerprint: 'studio-spaces-v1' } as const;

export async function migrateStudioSpaces(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS studio_spaces (
    owner TEXT NOT NULL,
    id UUID NOT NULL,
    source_key TEXT NOT NULL,
    settings JSONB NOT NULL CHECK (octet_length(settings::text) <= 8192),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL,
    deleted_at TIMESTAMPTZ,
    PRIMARY KEY (owner, id),
    UNIQUE (owner, source_key)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS studio_space_members (
    owner TEXT NOT NULL,
    space_id UUID NOT NULL,
    item_key TEXT NOT NULL CHECK (char_length(item_key) <= 600),
    item JSONB NOT NULL CHECK (octet_length(item::text) <= 2048),
    present BOOLEAN NOT NULL,
    PRIMARY KEY (owner, space_id, item_key),
    FOREIGN KEY (owner, space_id) REFERENCES studio_spaces(owner, id) ON DELETE CASCADE
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS studio_spaces_member_lookup ON studio_space_members (owner, item_key)`.execute(db);
}
