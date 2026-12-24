import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 A2: interviews (draft JSON bounded like the Zod schema) and invitations. */
export async function migrateDiscoveryInterviewsV2(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_interviews (
      id TEXT PRIMARY KEY CHECK (id ~ '^div_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      draft JSONB NOT NULL CHECK (jsonb_typeof(draft) = 'object' AND octet_length(draft::text) <= 98304),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      published_at TIMESTAMPTZ,
      CONSTRAINT discovery_interviews_published_at CHECK (status <> 'published' OR published_at IS NOT NULL)
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_interviews_programme ON discovery_interviews(programme_id, created_at DESC, id DESC)`.execute(trx);

  await sql.raw(`
    CREATE TABLE discovery_invitations (
      id TEXT PRIMARY KEY CHECK (id ~ '^dinv_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      interview_id TEXT NOT NULL REFERENCES discovery_interviews(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL REFERENCES discovery_participants(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('invited', 'in_progress', 'done', 'declined', 'abandoned', 'expired')),
      progress TEXT CHECK (progress IS NULL OR char_length(progress) <= 80),
      message TEXT NOT NULL DEFAULT '' CHECK (char_length(message) <= 1000),
      remind_count INTEGER NOT NULL DEFAULT 0 CHECK (remind_count BETWEEN 0 AND 2),
      last_reminded_at TIMESTAMPTZ,
      reminder_claimed_at TIMESTAMPTZ,
      invited_at TIMESTAMPTZ NOT NULL,
      due_at DATE,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (interview_id, participant_id)
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_invitations_programme ON discovery_invitations(programme_id, status)`.execute(trx);
}
