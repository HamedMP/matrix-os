import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Completion is recorded when a respondent shares, apart from whether their transcript has
 * been released. `status = 'done'` remains what the organiser is shown (see
 * SessionService.discloseCompletions).
 */
export async function migrateDiscoveryCompletionRecordV8(trx: DiscoveryTrx): Promise<void> {
  await sql`ALTER TABLE discovery_invitations ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`.execute(trx);
  await sql`
    UPDATE discovery_invitations AS i SET completed_at = s.shared_at
    FROM discovery_interview_sessions s
    WHERE s.invitation_id = i.id AND s.state = 'shared' AND i.completed_at IS NULL
  `.execute(trx);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_discovery_invitations_undisclosed ON discovery_invitations(programme_id, completed_at)
    WHERE completed_at IS NOT NULL AND status <> 'done'
  `.execute(trx);
}
