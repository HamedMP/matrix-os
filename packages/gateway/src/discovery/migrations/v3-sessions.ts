import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 A4a/A5: interview sessions (single writer + revision), transcript segments and the append-only consent record. */
export async function migrateDiscoverySessionsV3(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_interview_sessions (
      id TEXT PRIMARY KEY CHECK (id ~ '^dss_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      interview_id TEXT NOT NULL REFERENCES discovery_interviews(id) ON DELETE CASCADE,
      invitation_id TEXT NOT NULL REFERENCES discovery_invitations(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL REFERENCES discovery_participants(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK (state IN ('pending', 'consented', 'active', 'paused', 'ended', 'shared', 'declined', 'abandoned', 'failed', 'deleted')),
      mode TEXT NOT NULL CHECK (mode IN ('text', 'voice')),
      max_minutes INTEGER NOT NULL CHECK (max_minutes BETWEEN 5 AND 30),
      question_index INTEGER NOT NULL DEFAULT 0 CHECK (question_index BETWEEN 0 AND 200),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      show_name BOOLEAN NOT NULL DEFAULT false,
      keep_audio BOOLEAN NOT NULL DEFAULT false,
      started_at TIMESTAMPTZ,
      last_active_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      shared_at TIMESTAMPTZ,
      released_at TIMESTAMPTZ,
      released_attribution TEXT CHECK (char_length(released_attribution) BETWEEN 1 AND 160),
      resume_expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      CHECK ((state = 'shared') = (shared_at IS NOT NULL)),
      CHECK ((released_at IS NULL) = (released_attribution IS NULL)),
      CHECK (released_at IS NULL OR state = 'shared')
    )
  `).execute(trx);
  // One live session per invitation; deleted sessions do not block starting over.
  await sql`CREATE UNIQUE INDEX idx_discovery_sessions_live ON discovery_interview_sessions(invitation_id) WHERE state <> 'deleted'`.execute(trx);
  await sql`CREATE INDEX idx_discovery_sessions_interview ON discovery_interview_sessions(interview_id, state, id)`.execute(trx);
  await sql`CREATE INDEX idx_discovery_sessions_pending_release ON discovery_interview_sessions(interview_id, show_name, id) WHERE state = 'shared' AND released_at IS NULL`.execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_transcript_segments (
      session_id TEXT NOT NULL REFERENCES discovery_interview_sessions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 2000),
      speaker TEXT NOT NULL CHECK (speaker IN ('interviewer', 'respondent')),
      text TEXT NOT NULL CHECK (char_length(text) <= 4096),
      topic_id TEXT CHECK (topic_id IS NULL OR topic_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
      edited BOOLEAN NOT NULL DEFAULT false,
      at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (session_id, seq)
    )
  `).execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_consents (
      id BIGSERIAL PRIMARY KEY,
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL REFERENCES discovery_participants(id) ON DELETE CASCADE,
      subject TEXT NOT NULL CHECK (subject ~ '^[a-z]{2,5}_[a-z2-7]{26}$'),
      decision TEXT NOT NULL CHECK (decision IN ('agreed', 'declined', 'withdrawn', 'shared')),
      policy_version TEXT NOT NULL CHECK (char_length(policy_version) BETWEEN 1 AND 32),
      text_sha256 TEXT NOT NULL CHECK (text_sha256 ~ '^[a-f0-9]{64}$'),
      channel TEXT NOT NULL CHECK (channel IN ('matrix', 'public_link', 'email')),
      at TIMESTAMPTZ NOT NULL,
      show_name BOOLEAN,
      keep_audio BOOLEAN,
      CHECK ((decision = 'shared') = (show_name IS NOT NULL)),
      CHECK ((decision = 'shared') = (keep_audio IS NOT NULL))
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_consents_participant ON discovery_consents(participant_id, at)`.execute(trx);
  // Append-only: the consent record is evidence, so rows are never rewritten.
  await sql`
    CREATE FUNCTION discovery_consents_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'discovery_consents is append-only' USING ERRCODE = 'restrict_violation';
    END;
    $$
  `.execute(trx);
  await sql`CREATE TRIGGER discovery_consents_no_update BEFORE UPDATE ON discovery_consents FOR EACH ROW EXECUTE FUNCTION discovery_consents_append_only()`.execute(trx);
}
