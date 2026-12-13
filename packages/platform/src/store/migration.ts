import { sql } from 'kysely';
import type { PlatformMigrationExecutor } from '../database/migration-types.js';
import { migrateMatrixStore } from '../database/migrations/matrix-store.js';

export async function migrateStoreSchema(db: PlatformMigrationExecutor): Promise<void> {
  const { rows } = await sql<{ installed: boolean }>`
    SELECT to_regclass('org_store_listing_approvals') IS NOT NULL AS installed
  `.execute(db);
  // A composed preview may have a newer core marker without the Store bootstrap.
  if (!rows[0]?.installed) await migrateMatrixStore(db);

  await sql`CREATE INDEX IF NOT EXISTS idx_store_versions_artifact ON store_listing_versions(artifact_sha256)`.execute(db);

  // An approval is for the release an admin reviewed: that release and the access it declared.
  // A request remembers the release it was made for. Rows from before this have no release and an
  // empty scope set, so they approve nothing that declares access.
  await sql`ALTER TABLE org_store_requests ADD COLUMN IF NOT EXISTS version_id TEXT`.execute(db);
  await sql`ALTER TABLE org_store_listing_approvals ADD COLUMN IF NOT EXISTS version_id TEXT`.execute(db);
  await sql`ALTER TABLE org_store_listing_approvals ADD COLUMN IF NOT EXISTS scopes JSONB NOT NULL DEFAULT '[]'::jsonb`.execute(db);
  // Only an approval an admin gave by deciding a request counts (org-store.ts, reviewedApproval).
  // `reviewed_version_id` is written by that decision alone and equals `version_id` while the row
  // is what was decided. Rows from before it are unreviewed until proven: one is kept only when
  // the org approved a request for the row's release and every scope the row holds was shown on
  // an approved request for that listing. Any other row (the old toggle wrote the live release's
  // scopes with no request) stays unreviewed and lets nobody in; a new request replaces it.
  await sql`ALTER TABLE org_store_listing_approvals ADD COLUMN IF NOT EXISTS reviewed_version_id TEXT`.execute(db);
  await sql`
    UPDATE org_store_listing_approvals a SET reviewed_version_id = a.version_id
    WHERE a.reviewed_version_id IS NULL AND a.version_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM org_store_requests r
        WHERE r.org_id = a.org_id AND r.listing_id = a.listing_id AND r.version_id = a.version_id AND r.status = 'approved'
      )
      AND a.scopes <@ (
        SELECT coalesce(jsonb_agg(shown.scope), '[]'::jsonb)
        FROM org_store_requests r
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.scopes) = 'array' THEN r.scopes ELSE '[]'::jsonb END) AS shown(scope)
        WHERE r.org_id = a.org_id AND r.listing_id = a.listing_id AND r.status = 'approved'
      )
  `.execute(db);
}
