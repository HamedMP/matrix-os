import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * When the latest attempt for a reminder claim was handed to its adapter. Reconciliation waits
 * the delivery deadline from this attempt, not from the first unresolved one (reminder-claims.ts).
 */
export async function migrateDiscoveryReminderAttemptsV11(trx: DiscoveryTrx): Promise<void> {
  await sql`
    ALTER TABLE discovery_invitations
      DROP CONSTRAINT IF EXISTS discovery_reminder_attempt_claim,
      ADD COLUMN IF NOT EXISTS reminder_attempted_at TIMESTAMPTZ,
      ADD CONSTRAINT discovery_reminder_attempt_claim CHECK (reminder_attempted_at IS NULL OR reminder_claim_id IS NOT NULL)
  `.execute(trx);
  // An existing claim kept only when its first attempt became unresolved. A retry may have gone
  // out at any time up to this upgrade, so the deadline for it starts now.
  await sql`UPDATE discovery_invitations SET reminder_attempted_at = now() WHERE reminder_claim_id IS NOT NULL`.execute(trx);
}
