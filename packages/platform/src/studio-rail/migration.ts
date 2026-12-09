import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';

/** Bump generation (and the fingerprint label) whenever this DDL changes. */
export const STUDIO_RAIL_SCHEMA_REVISION = { generation: 1, fingerprint: 'studio-rail-preferences-v1' } as const;

/**
 * D66: one row per signed-in owner. `owner` is the Clerk user id the platform resolved from the
 * session. A missing row means the defaults at revision 0, so the first write inserts revision 1.
 */
export async function migrateStudioRail(db: PlatformMigrationExecutor): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS studio_rail_preferences (
    owner TEXT PRIMARY KEY,
    version SMALLINT NOT NULL DEFAULT 1 CHECK (version = 1),
    rail_order TEXT[] NOT NULL CHECK (cardinality(rail_order) <= 32),
    hidden TEXT[] NOT NULL CHECK (cardinality(hidden) <= 32),
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TIMESTAMPTZ NOT NULL
  )`.execute(db);
}
