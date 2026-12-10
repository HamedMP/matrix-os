import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/**
 * Bump generation (and the fingerprint label) whenever this DDL changes. Gen 2 keeps a reset computer's row (its
 * glyph null) so its revision keeps growing and a stale write can never land after a reset (WS-15 review). Gen 3 adds
 * the owner's name for the computer (Hamed 2026-12-10). Gen 4 adds the owner's theme for default names.
 */
export const COMPUTER_IDENTITIES_SCHEMA_REVISION = { generation: 4, fingerprint: 'computer-identities-v4-name-theme' } as const;

const GLYPH_CHECK = sql`CHECK ((color IS NULL AND emoji IS NULL AND icon IS NULL)
  OR (color IS NOT NULL AND (emoji IS NULL) <> (icon IS NULL)))`;

/**
 * Figma section 89: one row per signed-in owner and computer whose icon or color they changed. `owner` is the Clerk
 * user id the platform resolved from the session. A missing row means the deterministic default at revision 0, so
 * the first write inserts revision 1. A row is either a choice (a color and exactly one glyph) or a kept reset (all
 * three null). Statements are idempotent, so a gen-1 table upgrades in place.
 */
export async function migrateComputerIdentities(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS computer_identities (
    owner TEXT NOT NULL,
    computer_id TEXT NOT NULL CHECK (char_length(computer_id) BETWEEN 1 AND 72),
    color TEXT CHECK (char_length(color) <= 16),
    emoji TEXT CHECK (char_length(emoji) <= 16),
    icon TEXT CHECK (char_length(icon) <= 16),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL,
    name TEXT,
    PRIMARY KEY (owner, computer_id),
    CONSTRAINT computer_identities_glyph ${GLYPH_CHECK},
    CONSTRAINT computer_identities_name CHECK (char_length(name) BETWEEN 1 AND 64)
  )`.execute(db);
  // Gen 1 -> 2: color may be null, and the unnamed gen-1 glyph check gives way to the named one.
  await sql`ALTER TABLE computer_identities ALTER COLUMN color DROP NOT NULL`.execute(db);
  await sql`ALTER TABLE computer_identities DROP CONSTRAINT IF EXISTS computer_identities_check`.execute(db);
  await sql`ALTER TABLE computer_identities DROP CONSTRAINT IF EXISTS computer_identities_glyph`.execute(db);
  await sql`ALTER TABLE computer_identities ADD CONSTRAINT computer_identities_glyph ${GLYPH_CHECK}`.execute(db);
  // Gen 2 -> 3: the name column and its bound.
  await sql`ALTER TABLE computer_identities ADD COLUMN IF NOT EXISTS name TEXT`.execute(db);
  await sql`ALTER TABLE computer_identities DROP CONSTRAINT IF EXISTS computer_identities_name`.execute(db);
  await sql`ALTER TABLE computer_identities ADD CONSTRAINT computer_identities_name CHECK (char_length(name) BETWEEN 1 AND 64)`.execute(db);
  // Gen 4: one row per owner for the default-name theme (missing = plants at revision 0).
  await sql`CREATE TABLE IF NOT EXISTS computer_identity_settings (
    owner TEXT PRIMARY KEY,
    name_theme TEXT NOT NULL CHECK (name_theme IN ('plants', 'places', 'sky')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
}
