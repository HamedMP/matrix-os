import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

export async function migrateMetalUpdates(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    ALTER TABLE user_machines
      ADD COLUMN IF NOT EXISTS metal_suspend_lease_until timestamptz,
      ADD COLUMN IF NOT EXISTS metal_update_apply_generation integer,
      ADD COLUMN IF NOT EXISTS metal_update_apply_request_id uuid,
      ADD COLUMN IF NOT EXISTS metal_update_apply_check_at timestamptz,
      ADD COLUMN IF NOT EXISTS metal_update_intent text,
      ADD COLUMN IF NOT EXISTS metal_update_allow_rollback boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS metal_update_sha256 text,
      ADD COLUMN IF NOT EXISTS metal_update_version text,
      ADD COLUMN IF NOT EXISTS metal_update_generation integer,
      ADD COLUMN IF NOT EXISTS metal_update_request_id uuid,
      ADD COLUMN IF NOT EXISTS metal_update_retry_at timestamptz,
      ADD COLUMN IF NOT EXISTS metal_update_apply_deadline_at timestamptz,
      ADD COLUMN IF NOT EXISTS metal_update_rollback_attempt_id uuid,
      ADD COLUMN IF NOT EXISTS metal_update_failure text
  `.execute(db);
  // Give existing reservations time to settle on the upgraded worker.
  await sql`
    UPDATE user_machines
    SET metal_update_apply_deadline_at = metal_update_apply_check_at + interval '2 hours'
    WHERE metal_update_apply_deadline_at IS NULL
      AND metal_update_apply_generation = generation
      AND metal_update_apply_check_at IS NOT NULL
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_user_machines_metal_update_due
    ON user_machines (metal_update_retry_at, machine_id)
    WHERE status = 'running' AND deleted_at IS NULL AND metal_update_request_id IS NOT NULL
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_user_machines_metal_update_apply
    ON user_machines (metal_host_id, metal_update_apply_check_at)
    WHERE status = 'running' AND deleted_at IS NULL AND metal_update_apply_generation = generation
  `.execute(db);
}
