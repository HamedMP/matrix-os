import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

/** Apps a person signed in for a month (spec 2803). Ending one deletes its row. */
export async function migrateDeviceAppGrants(db: PlatformMigrationExecutor): Promise<void> {
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS app_client TEXT`.execute(db);
  await sql`
    CREATE TABLE IF NOT EXISTS device_app_grants (
      id TEXT PRIMARY KEY,
      clerk_user_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      renewal_hash TEXT NOT NULL UNIQUE,
      previous_renewal_hash TEXT,
      created_at BIGINT NOT NULL,
      last_used_at BIGINT NOT NULL,
      expires_at BIGINT NOT NULL
    )
  `.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_device_app_grants_owner ON device_app_grants(clerk_user_id)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_device_app_grants_previous ON device_app_grants(previous_renewal_hash)`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS idx_device_app_grants_expires ON device_app_grants(expires_at)`.execute(db);
}
