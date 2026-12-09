import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 D1: ideas (opportunities). Status changes are revision-checked. */
export async function migrateDiscoveryIdeasV7(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_ideas (
      id TEXT PRIMARY KEY CHECK (id ~ '^did_[a-z2-7]{26}$'),
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('open', 'in_review', 'project', 'declined')),
      decline_reason TEXT CHECK (decline_reason IS NULL OR char_length(decline_reason) BETWEEN 1 AND 300),
      found_by_kind TEXT NOT NULL CHECK (found_by_kind IN ('rabbit', 'person')),
      found_by_name TEXT NOT NULL CHECK (char_length(found_by_name) BETWEEN 1 AND 60),
      input JSONB NOT NULL CHECK (jsonb_typeof(input) = 'object' AND octet_length(input::text) <= 32768),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      created_by TEXT NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 128),
      created_at TIMESTAMPTZ NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL,
      CHECK ((status = 'declined') = (decline_reason IS NOT NULL))
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_ideas_programme ON discovery_ideas(programme_id, status)`.execute(trx);
}
