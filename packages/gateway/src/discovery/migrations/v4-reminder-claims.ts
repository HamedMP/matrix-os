import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Preserve unresolved deliveries from the legacy timestamp-only and review UUID-only schemas. */
export async function migrateDiscoveryReminderClaimsV4(trx: DiscoveryTrx): Promise<void> {
  await sql`ALTER TABLE discovery_invitations
    ADD COLUMN IF NOT EXISTS reminder_claimed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reminder_claim_id UUID,
    ADD COLUMN IF NOT EXISTS reminder_claim_scope TEXT CHECK (char_length(reminder_claim_scope) BETWEEN 1 AND 160)`.execute(trx);

  // Neither legacy schema tied the claim to an idempotent adapter. Never replay it.
  await sql`UPDATE discovery_invitations
    SET reminder_claim_id = COALESCE(reminder_claim_id, gen_random_uuid()), reminder_claimed_at = NULL
    WHERE reminder_claimed_at IS NOT NULL AND reminder_claim_scope IS NULL`.execute(trx);
}
