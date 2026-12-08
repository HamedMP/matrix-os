import { ATTRIBUTION_K } from "@matrix-os/contracts/discovery";
import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Forward repair for hosts which already installed the original session schema. */
export async function migrateDiscoveryCohortReleaseV5(trx: DiscoveryTrx): Promise<void> {
  await sql`
    ALTER TABLE discovery_interview_sessions
      ADD COLUMN IF NOT EXISTS max_minutes INTEGER NOT NULL DEFAULT 5 CHECK (max_minutes BETWEEN 5 AND 30),
      ADD COLUMN released_at TIMESTAMPTZ,
      ADD COLUMN released_attribution TEXT CHECK (char_length(released_attribution) BETWEEN 1 AND 160),
      ADD CONSTRAINT discovery_release_fields CHECK ((released_at IS NULL) = (released_attribution IS NULL)),
      ADD CONSTRAINT discovery_release_state CHECK (released_at IS NULL OR state = 'shared')
  `.execute(trx);
  await sql`
    CREATE INDEX idx_discovery_sessions_pending_release ON discovery_interview_sessions(interview_id, show_name, id)
    WHERE state = 'shared' AND released_at IS NULL
  `.execute(trx);

  // Rebuild the public view of historic shares without writing a retroactive consent decision.
  // A full group gets a common date and a generic label. A partial group stays private.
  await sql`
    WITH ranked AS (
      SELECT s.id, s.interview_id, s.shared_at, s.show_name, p.display_name,
        count(*) OVER (PARTITION BY s.interview_id) AS total,
        count(*) OVER (PARTITION BY s.interview_id, s.show_name) AS same_visibility,
        (row_number() OVER (PARTITION BY s.interview_id, s.show_name ORDER BY s.shared_at, s.id) - 1) AS position
      FROM discovery_interview_sessions s
      JOIN discovery_participants p ON p.id = s.participant_id
      WHERE s.state = 'shared'
    ), eligible AS (
      SELECT *,
        max(shared_at) OVER (PARTITION BY interview_id, show_name, position / ${ATTRIBUTION_K}) AS group_date
      FROM ranked
      WHERE total >= ${ATTRIBUTION_K}
        AND (show_name OR position < same_visibility - same_visibility % ${ATTRIBUTION_K})
    )
    UPDATE discovery_interview_sessions AS s SET
      released_at = CASE WHEN e.show_name THEN e.shared_at ELSE e.group_date END,
      released_attribution = CASE WHEN e.show_name THEN coalesce(nullif(trim(e.display_name), ''), 'a participant') ELSE 'a participant' END
    FROM eligible e WHERE s.id = e.id
  `.execute(trx);
  await sql`
    UPDATE discovery_invitations AS i SET status = 'in_progress', progress = 'Finished · reviewing'
    FROM discovery_interview_sessions s
    WHERE i.id = s.invitation_id AND i.status = 'done' AND s.state = 'shared' AND s.released_at IS NULL
  `.execute(trx);

  await sql`
    ALTER TABLE discovery_consents
      DROP CONSTRAINT IF EXISTS discovery_consents_decision_check,
      ADD COLUMN show_name BOOLEAN,
      ADD COLUMN keep_audio BOOLEAN,
      ADD CONSTRAINT discovery_consents_decision_check CHECK (decision IN ('agreed', 'declined', 'withdrawn', 'shared')),
      ADD CONSTRAINT discovery_consent_name_choice CHECK ((decision = 'shared') = (show_name IS NOT NULL)),
      ADD CONSTRAINT discovery_consent_audio_choice CHECK ((decision = 'shared') = (keep_audio IS NOT NULL))
  `.execute(trx);
}
