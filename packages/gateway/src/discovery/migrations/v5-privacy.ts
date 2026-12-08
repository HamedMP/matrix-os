import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 B1: name-reveal requests (R12). Settings already exist (v1); consents are append-only (v3). */
export async function migrateDiscoveryPrivacyV5(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_name_reveals (
      id TEXT PRIMARY KEY CHECK (id ~ '^dnr_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      finding_key TEXT NOT NULL CHECK (char_length(finding_key) BETWEEN 1 AND 400),
      interview_id TEXT NOT NULL REFERENCES discovery_interviews(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL REFERENCES discovery_participants(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
      status TEXT NOT NULL CHECK (status IN ('asked', 'revealed', 'declined')),
      asked_by TEXT NOT NULL CHECK (char_length(asked_by) BETWEEN 1 AND 128),
      asked_at TIMESTAMPTZ NOT NULL,
      decided_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ NOT NULL,
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      UNIQUE (interview_id, finding_key, participant_id),
      CHECK ((status = 'asked') = (decided_at IS NULL))
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_name_reveals_participant ON discovery_name_reveals(participant_id, status)`.execute(trx);
}
