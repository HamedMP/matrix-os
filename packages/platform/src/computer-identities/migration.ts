import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/** Bump generation (and the fingerprint label) whenever this DDL changes. */
export const COMPUTER_IDENTITIES_SCHEMA_REVISION = { generation: 1, fingerprint: 'computer-identities-v1' } as const;

/**
 * Figma section 89: one row per signed-in owner and computer whose icon or color they changed. `owner` is the Clerk
 * user id the platform resolved from the session. A missing row means the deterministic default at revision 0, so
 * the first write inserts revision 1. Exactly one glyph: an emoji or an icon.
 */
export async function migrateComputerIdentities(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS computer_identities (
    owner TEXT NOT NULL,
    computer_id TEXT NOT NULL CHECK (char_length(computer_id) BETWEEN 1 AND 72),
    color TEXT NOT NULL CHECK (char_length(color) <= 16),
    emoji TEXT CHECK (char_length(emoji) <= 16),
    icon TEXT CHECK (char_length(icon) <= 16),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (owner, computer_id),
    CHECK ((emoji IS NULL) <> (icon IS NULL))
  )`.execute(db);
}
