import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Spec 2790 B3 (R16): who was asked to answer a questionnaire, with the reminder
 * counters the UPDATE enforces, and the person's own "show my name" choice.
 */
export async function migrateDiscoveryQuestionnairePeopleV13(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_questionnaire_invitations (
      id TEXT PRIMARY KEY CHECK (id ~ '^dqi_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      questionnaire_id TEXT NOT NULL REFERENCES discovery_questionnaires(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL REFERENCES discovery_participants(id) ON DELETE CASCADE,
      message TEXT NOT NULL DEFAULT '' CHECK (char_length(message) <= 1000),
      remind_count INTEGER NOT NULL DEFAULT 0 CHECK (remind_count BETWEEN 0 AND 2),
      last_reminded_at TIMESTAMPTZ,
      invited_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (questionnaire_id, participant_id)
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_questionnaire_invitations_programme ON discovery_questionnaire_invitations(programme_id)`.execute(trx);
  await sql`ALTER TABLE discovery_questionnaire_responses ADD COLUMN show_name BOOLEAN NOT NULL DEFAULT false`.execute(trx);
}
