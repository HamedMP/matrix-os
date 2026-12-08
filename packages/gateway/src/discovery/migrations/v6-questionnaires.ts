import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 B2: questionnaires, one response per person, answers autosaved per question. */
export async function migrateDiscoveryQuestionnairesV6(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_questionnaires (
      id TEXT PRIMARY KEY CHECK (id ~ '^dqn_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'closed')),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      draft JSONB NOT NULL CHECK (jsonb_typeof(draft) = 'object' AND octet_length(draft::text) <= 131072),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      published_at TIMESTAMPTZ
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_questionnaires_programme ON discovery_questionnaires(programme_id, created_at DESC)`.execute(trx);
  await sql.raw(`
    CREATE TABLE discovery_questionnaire_responses (
      id TEXT PRIMARY KEY CHECK (id ~ '^dqr_[a-z2-7]{26}$'),
      questionnaire_id TEXT NOT NULL REFERENCES discovery_questionnaires(id) ON DELETE CASCADE,
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      participant_id TEXT NOT NULL REFERENCES discovery_participants(id) ON DELETE CASCADE,
      submitted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (questionnaire_id, participant_id)
    )
  `).execute(trx);
  await sql.raw(`
    CREATE TABLE discovery_questionnaire_answers (
      response_id TEXT NOT NULL REFERENCES discovery_questionnaire_responses(id) ON DELETE CASCADE,
      question_id TEXT NOT NULL CHECK (question_id ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
      answer JSONB NOT NULL CHECK (jsonb_typeof(answer) = 'object' AND octet_length(answer::text) <= 9216),
      updated_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (response_id, question_id)
    )
  `).execute(trx);
}
