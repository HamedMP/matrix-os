import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** The hourly reconciliation sweep pages over open reminder claims in programme order. */
export async function migrateDiscoveryReminderClaimIndexV13(trx: DiscoveryTrx): Promise<void> {
  await sql`
    CREATE INDEX IF NOT EXISTS idx_discovery_invitations_reminder_claims ON discovery_invitations(programme_id)
    WHERE reminder_claim_id IS NOT NULL
  `.execute(trx);
}
