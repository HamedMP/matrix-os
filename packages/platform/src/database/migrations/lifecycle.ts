import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';

/**
 * Studio v2 lifecycle (spec 2792), expand only. Device codes record what is
 * asking to sign in and whether the owner denied it (LC-2). Separate fields
 * record native device evidence. Nullable columns preserve older codes.
 */
export async function migrateLifecycle(db: PlatformMigrationExecutor): Promise<void> {
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS client_kind TEXT`.execute(db);
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS client_label TEXT`.execute(db);
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS client_host_label TEXT`.execute(db);
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS request_ip_prefix TEXT`.execute(db);
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS denied_at BIGINT`.execute(db);
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS trusted_native_client_id TEXT`.execute(db);
  await sql`ALTER TABLE device_codes ADD COLUMN IF NOT EXISTS approved_via_clerk BOOLEAN`.execute(db);
  await sql`
    DO $$ BEGIN
      ALTER TABLE device_codes ADD CONSTRAINT device_codes_client_kind_check
        CHECK (client_kind IS NULL OR client_kind IN ('cli', 'electron_desktop', 'native_mobile'));
    EXCEPTION WHEN duplicate_object THEN NULL; END $$
  `.execute(db);
}
