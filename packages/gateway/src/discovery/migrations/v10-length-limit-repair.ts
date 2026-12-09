import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Forward repair for hosts that recorded the first version 5 (5ac5a282e1) over the original
 * session schema. That version added the length limit with `DEFAULT 5`, so every session
 * that existed then was given five minutes, and a running 20-minute interview stopped at seven.
 *
 * Demonstrably affected rows only:
 * - the host still carries that column default. The corrected version 5 never sets one, and
 *   where the column already existed the first version left the stored limits alone;
 * - the session was created before version 5 was recorded. No limit was stored for it, so its
 *   five minutes can only be the backfill. A later session stores the limit its respondent
 *   accepted, and a real five-minute limit is kept.
 * An affected session gets its interview's limit, like the corrected version 5 does. The
 * default is then dropped, which also means this repair cannot apply a second time.
 */
export async function migrateDiscoveryLengthLimitRepairV10(trx: DiscoveryTrx): Promise<void> {
  await sql`
    UPDATE discovery_interview_sessions AS s
    SET max_minutes = LEAST(30, GREATEST(5, COALESCE(
      CASE WHEN jsonb_typeof(i.draft #> '{interviewer,maxMinutes}') = 'number'
        THEN round((i.draft #>> '{interviewer,maxMinutes}')::numeric)::integer END,
      30)))
    FROM discovery_interviews i
    WHERE i.id = s.interview_id
      AND s.max_minutes = 5
      AND s.created_at <= (SELECT applied_at FROM discovery_schema_migrations WHERE version = 5)
      AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'discovery_interview_sessions'
          AND column_name = 'max_minutes' AND column_default = '5'
      )
  `.execute(trx);
  await sql`ALTER TABLE discovery_interview_sessions ALTER COLUMN max_minutes DROP DEFAULT`.execute(trx);
}
