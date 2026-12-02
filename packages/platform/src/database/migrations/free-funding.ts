import { FREE_MANAGED_MODEL_ID } from '@matrix-os/contracts';
import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../migration-types.js';
import { RETIRED_FREE_MODEL_POLICIES } from '../../free-tier/funded-policy.js';

/**
 * Spec 2691 (ENG-520 Task P7): free Matrix AI funding. Every free funded
 * admission sums today's free reservations under one global advisory lock
 * (`readDailyFundedSpend`); this index bounds that read to today's rows
 * instead of the whole reservation table. `free_funded` records, when the
 * reservation is created, that the free plan funded it, so an owner who
 * upgrades later the same day still has their free spending counted.
 *
 * Free default policies written while the free model was one Cloudflare has
 * since stopped serving hold only that model, so Matrix AI never becomes ready
 * on those runtimes. Move exactly those system defaults (the stored text the
 * starter initializer wrote) to the current free model; operator-set and paid
 * policies have `uses_free_model_default = false` and are never touched. The
 * update matches nothing once applied, so rerunning it each boot is a no-op.
 */
export async function migrateFreeFunding(db: PlatformMigrationExecutor): Promise<void> {
  await sql`
    ALTER TABLE ai_funded_usage_reservations
    ADD COLUMN IF NOT EXISTS free_funded BOOLEAN NOT NULL DEFAULT false
  `.execute(db);
  await sql`
    ALTER TABLE ai_funded_runtime_policies
    ADD COLUMN IF NOT EXISTS uses_free_model_default BOOLEAN NOT NULL DEFAULT false
  `.execute(db);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_ai_funded_usage_reservations_created
    ON ai_funded_usage_reservations (created_at)
  `.execute(db);
  await sql`
    UPDATE ai_funded_runtime_policies
    SET allowed_model_ids = ${JSON.stringify([FREE_MANAGED_MODEL_ID])},
      revision = revision + 1,
      updated_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    WHERE uses_free_model_default = true
      AND allowed_model_ids IN (${sql.join(RETIRED_FREE_MODEL_POLICIES)})
  `.execute(db);
}
