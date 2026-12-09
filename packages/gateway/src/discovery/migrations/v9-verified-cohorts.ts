import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Records which anonymous cohort a hidden-name transcript was released in. Only a release made
 * under the verified policy (session-publication.ts) carries one.
 *
 * Nothing is backfilled. A release from an earlier head keeps its date, label and consent rows,
 * but no stored row says who was counted for it: the round-four head counted organisers and
 * named its authors done in the same step. Such a transcript has no cohort, so it is never
 * served one by one and its interview answers with aggregate evidence.
 */
export async function migrateDiscoveryVerifiedCohortsV9(trx: DiscoveryTrx): Promise<void> {
  await sql`
    ALTER TABLE discovery_interview_sessions
      DROP CONSTRAINT IF EXISTS discovery_release_cohort_fields,
      ADD COLUMN IF NOT EXISTS release_cohort TEXT CHECK (char_length(release_cohort) BETWEEN 1 AND 64),
      ADD CONSTRAINT discovery_release_cohort_fields CHECK (release_cohort IS NULL OR (released_at IS NOT NULL AND NOT show_name))
  `.execute(trx);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_discovery_sessions_release_cohort ON discovery_interview_sessions(interview_id, release_cohort)
    WHERE release_cohort IS NOT NULL
  `.execute(trx);
}
