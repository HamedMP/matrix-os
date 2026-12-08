import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/** Spec 2790 D2: one adoption project per idea, moved through the five stages with revision checks. */
export async function migrateDiscoveryProjectsV8(trx: DiscoveryTrx): Promise<void> {
  await sql.raw(`
    CREATE TABLE discovery_projects (
      idea_id TEXT PRIMARY KEY REFERENCES discovery_ideas(id) ON DELETE CASCADE,
      programme_id TEXT NOT NULL REFERENCES discovery_programmes(id) ON DELETE CASCADE,
      stage TEXT NOT NULL CHECK (stage IN ('discovery', 'evaluation', 'pilot', 'deployment', 'monitoring')),
      revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
      updated_at TIMESTAMPTZ NOT NULL
    )
  `).execute(trx);
  await sql`CREATE INDEX idx_discovery_projects_programme ON discovery_projects(programme_id, stage)`.execute(trx);
}
