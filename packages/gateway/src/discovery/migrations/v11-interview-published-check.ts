import { sql } from "kysely";
import type { DiscoveryTrx } from "../database.js";

/**
 * Review fix for #4170: an archived draft keeps a null published_at. v2 now creates the named
 * constraint directly; databases that ran the earlier v2 (dev builds) get the old unnamed
 * check replaced here. Idempotent on databases that already have the new constraint.
 */
export async function migrateDiscoveryInterviewPublishedCheckV11(trx: DiscoveryTrx): Promise<void> {
  await sql`ALTER TABLE discovery_interviews DROP CONSTRAINT IF EXISTS discovery_interviews_check`.execute(trx);
  await sql.raw(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'discovery_interviews_published_at' AND conrelid = 'discovery_interviews'::regclass) THEN
        ALTER TABLE discovery_interviews ADD CONSTRAINT discovery_interviews_published_at CHECK (status <> 'published' OR published_at IS NOT NULL);
      END IF;
    END
    $$
  `).execute(trx);
}
