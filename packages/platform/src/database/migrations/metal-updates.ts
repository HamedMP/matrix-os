import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

export async function migrateMetalUpdates(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    ALTER TABLE user_machines
      ADD COLUMN IF NOT EXISTS metal_update_version text,
      ADD COLUMN IF NOT EXISTS metal_update_generation integer,
      ADD COLUMN IF NOT EXISTS metal_update_request_id uuid,
      ADD COLUMN IF NOT EXISTS metal_update_retry_at timestamptz
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_user_machines_metal_update_due
    ON user_machines (metal_update_retry_at, machine_id)
    WHERE status = 'running' AND deleted_at IS NULL AND metal_update_request_id IS NOT NULL
  `.execute(db);
}
