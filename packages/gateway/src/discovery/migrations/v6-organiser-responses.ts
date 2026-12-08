import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Marks responses given by someone who administers the programme. An organiser knows which
 * transcript is their own, so it can never count as one of the plausible authors of another.
 */
export async function migrateDiscoveryOrganiserResponsesV6(trx: DiscoveryTrx): Promise<void> {
  await sql`ALTER TABLE discovery_interview_sessions ADD COLUMN IF NOT EXISTS organiser BOOLEAN NOT NULL DEFAULT false`.execute(trx);
  // The admin role was not recorded on earlier sessions. The programme owner, its creator and
  // the interview's author are the organisers that can be established from stored rows.
  await sql`
    UPDATE discovery_interview_sessions AS s SET organiser = true
    FROM discovery_participants p, discovery_programmes g, discovery_interviews i
    WHERE p.id = s.participant_id AND g.id = s.programme_id AND i.id = s.interview_id
      AND p.actor_id IS NOT NULL AND p.actor_id IN (g.owner_id, g.created_by, i.created_by)
  `.execute(trx);
}
