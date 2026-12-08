import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** A durable "outcome not known" status for a reminder claim (see reminder-claims.ts). */
export async function migrateDiscoveryUnresolvedRemindersV7(trx: DiscoveryTrx): Promise<void> {
  await sql`
    ALTER TABLE discovery_invitations
      DROP CONSTRAINT IF EXISTS discovery_reminder_unresolved_claim,
      ADD COLUMN IF NOT EXISTS reminder_unresolved_at TIMESTAMPTZ,
      ADD CONSTRAINT discovery_reminder_unresolved_claim CHECK (reminder_unresolved_at IS NULL OR reminder_claim_id IS NOT NULL)
  `.execute(trx);
  // A claim without a lease is one whose attempt ended without a recorded outcome, or a
  // legacy claim. When it happened was not kept, so it is unresolved as of this upgrade.
  await sql`
    UPDATE discovery_invitations SET reminder_unresolved_at = now()
    WHERE reminder_claim_id IS NOT NULL AND reminder_claimed_at IS NULL AND reminder_unresolved_at IS NULL
  `.execute(trx);
}
