import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Forward repair that converges every session schema an earlier head recorded as version 3:
 * the original one (no length limit, no release fields), the one without release fields, and
 * the one that already has the release fields, their index and the consent choices.
 * Each step is a no-op where its object exists, and no stored row is rewritten except to fill
 * a missing length limit.
 */
export async function migrateDiscoveryCohortReleaseV5(trx: DiscoveryTrx): Promise<void> {
  // A session keeps the limit its respondent accepted. Where that was never stored, the
  // interview's own limit is the closest record. The upper bound is the fallback, because a
  // limit that is too short ends a running interview and discards the late answer.
  await sql`ALTER TABLE discovery_interview_sessions ADD COLUMN IF NOT EXISTS max_minutes INTEGER CHECK (max_minutes BETWEEN 5 AND 30)`.execute(trx);
  await sql`
    UPDATE discovery_interview_sessions AS s
    SET max_minutes = LEAST(30, GREATEST(5, COALESCE(
      CASE WHEN jsonb_typeof(i.draft #> '{interviewer,maxMinutes}') = 'number'
        THEN round((i.draft #>> '{interviewer,maxMinutes}')::numeric)::integer END,
      30)))
    FROM discovery_interviews i
    WHERE i.id = s.interview_id AND s.max_minutes IS NULL
  `.execute(trx);
  await sql`ALTER TABLE discovery_interview_sessions ALTER COLUMN max_minutes SET NOT NULL`.execute(trx);

  await sql`
    ALTER TABLE discovery_interview_sessions
      DROP CONSTRAINT IF EXISTS discovery_release_fields,
      DROP CONSTRAINT IF EXISTS discovery_release_state,
      ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS released_attribution TEXT CHECK (char_length(released_attribution) BETWEEN 1 AND 160),
      ADD CONSTRAINT discovery_release_fields CHECK ((released_at IS NULL) = (released_attribution IS NULL)),
      ADD CONSTRAINT discovery_release_state CHECK (released_at IS NULL OR state = 'shared')
  `.execute(trx);
  await sql`
    CREATE INDEX IF NOT EXISTS idx_discovery_sessions_pending_release ON discovery_interview_sessions(interview_id, show_name, id)
    WHERE state = 'shared' AND released_at IS NULL
  `.execute(trx);

  // Release assignments that exist are kept as they are. A share with no release record stays
  // private: nothing stored says how, or in which group, it was shown to the organiser, so no
  // cohort is reconstructed for it here. It waits for the release policy like a new share.
  // Invitation statuses are left alone too: a completion the roster already showed by name is
  // not evidence, and hiding it again would protect nobody.

  // The consent log is append-only: columns and checks are added, rows are never touched.
  await sql`
    ALTER TABLE discovery_consents
      DROP CONSTRAINT IF EXISTS discovery_consents_decision_check,
      DROP CONSTRAINT IF EXISTS discovery_consent_name_choice,
      DROP CONSTRAINT IF EXISTS discovery_consent_audio_choice,
      ADD COLUMN IF NOT EXISTS show_name BOOLEAN,
      ADD COLUMN IF NOT EXISTS keep_audio BOOLEAN,
      ADD CONSTRAINT discovery_consents_decision_check CHECK (decision IN ('agreed', 'declined', 'withdrawn', 'shared')),
      ADD CONSTRAINT discovery_consent_name_choice CHECK ((decision = 'shared') = (show_name IS NOT NULL)),
      ADD CONSTRAINT discovery_consent_audio_choice CHECK ((decision = 'shared') = (keep_audio IS NOT NULL))
  `.execute(trx);
}
