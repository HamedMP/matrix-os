import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Marks a hidden-name completion as part of the totals the organiser is shown. It is set for a
 * whole group at once and never changes the named roster (see SessionService.discloseCompletions).
 * Rows an earlier head already showed as done by name are left as they are.
 */
export async function migrateDiscoveryCountedCompletionsV12(trx: DiscoveryTrx): Promise<void> {
  await sql`
    ALTER TABLE discovery_invitations
      DROP CONSTRAINT IF EXISTS discovery_completion_counted,
      ADD COLUMN IF NOT EXISTS completion_counted_at TIMESTAMPTZ,
      ADD CONSTRAINT discovery_completion_counted CHECK (completion_counted_at IS NULL OR completed_at IS NOT NULL)
  `.execute(trx);
  await sql`DROP INDEX IF EXISTS idx_discovery_invitations_undisclosed`.execute(trx);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_discovery_invitations_uncounted ON discovery_invitations(programme_id, interview_id, completed_at)
    WHERE completed_at IS NOT NULL AND status <> 'done' AND completion_counted_at IS NULL
  `.execute(trx);
}
