import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 D3: readiness answers (revision-checked), maturity snapshots and playbook progress. */
export async function migrateDiscoveryAdoptionV9(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_assessments (
      programme_id TEXT PRIMARY KEY REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      answers JSONB NOT NULL CHECK (jsonb_typeof(answers) = 'object' AND octet_length(answers::text) <= 16384),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      finished_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL
    )
  `).execute(trx);
  await sql.raw(`
    CREATE TABLE discovery_maturity_snapshots (
      id BIGSERIAL PRIMARY KEY,
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      scores JSONB NOT NULL CHECK (jsonb_typeof(scores) = 'object' AND octet_length(scores::text) <= 2048),
      overall NUMERIC(3, 1) NOT NULL CHECK (overall BETWEEN 0 AND 5),
      level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 5),
      at TIMESTAMPTZ NOT NULL
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_maturity_programme ON discovery_maturity_snapshots(programme_id, at)`.execute(trx);
  await sql.raw(`
    CREATE TABLE discovery_playbook_progress (
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      playbook_id TEXT NOT NULL CHECK (playbook_id ~ '^[a-z0-9-]{1,60}$'),
      item_key TEXT NOT NULL CHECK (item_key ~ '^[0-9]{1,2}:[0-9]{1,2}$'),
      done_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (programme_id, playbook_id, item_key)
    )
  `).execute(trx);
}
