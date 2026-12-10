import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/** Bump generation (and the fingerprint label) whenever this DDL changes. */
export const STUDIO_UI_SCHEMA_REVISION = { generation: 1, fingerprint: 'studio-ui-config-v1' } as const;

/**
 * Composable UI (Hamed 14:0x): one owner-global config per surface (sidebar, tabs, status bar;
 * the rail stays in `studio_rail_preferences`, D66) and its last versions for undo. `owner` is
 * the Clerk user id the platform resolved from the session. A missing row is the default at
 * revision 0.
 */
export async function migrateStudioUi(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS studio_ui_config (
    owner TEXT NOT NULL,
    surface TEXT NOT NULL CHECK (surface IN ('sidebar', 'tabs', 'statusbar')),
    config JSONB NOT NULL CHECK (octet_length(config::text) <= 65536),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (owner, surface)
  )`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS studio_ui_config_history (
    owner TEXT NOT NULL,
    surface TEXT NOT NULL CHECK (surface IN ('sidebar', 'rail', 'tabs', 'statusbar')),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    config JSONB NOT NULL CHECK (octet_length(config::text) <= 65536),
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (owner, surface, revision)
  )`.execute(db);
}
