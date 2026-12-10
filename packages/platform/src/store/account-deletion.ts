import { sql, type RawBuilder } from 'kysely';
import type { PlatformDB } from '../db.js';

/**
 * Spec 2786 account deletion for the Store tables, run inside the caller's cleanup transaction:
 * the user's ratings (with their aggregate share) and installs are deleted; their publisher is
 * anonymized and keeps live public listings; private, org and link listings are removed.
 */
export async function cleanupStoreAccountData(trx: PlatformDB, owner: string, ids: RawBuilder<string>): Promise<void> {
  // Older experimental versions could have links with no platform user row.
  const templateLinks = await sql<{ present: boolean }>`SELECT to_regclass('store_rabbit_template_links') IS NOT NULL AS present`.execute(trx.executor);
  if (templateLinks.rows[0]?.present) {
    await sql`DELETE FROM store_rabbit_template_links WHERE creator_id = ${owner}`.execute(trx.executor);
  }
  const present = await sql<{ present: boolean }>`SELECT to_regclass('store_listings') IS NOT NULL AS present`.execute(trx.executor);
  if (present.rows[0]?.present !== true) return;
  await sql`UPDATE store_listings l SET rating_sum = GREATEST(0, l.rating_sum - r.total), rating_count = GREATEST(0, l.rating_count - r.n),
      revision = l.revision + 1
    FROM (SELECT listing_id, sum(rating)::integer AS total, count(*)::integer AS n FROM store_ratings WHERE user_id IN (${ids}) GROUP BY listing_id) r
    WHERE l.id = r.listing_id`.execute(trx.executor);
  await sql`DELETE FROM store_ratings WHERE user_id IN (${ids})`.execute(trx.executor);
  await sql`DELETE FROM store_installs WHERE owner_clerk_id IN (${ids})`.execute(trx.executor);
  await sql`DELETE FROM org_store_requests WHERE requester_clerk_id IN (${ids})`.execute(trx.executor);
  await sql`UPDATE store_listings SET status = 'removed', revision = revision + 1
    WHERE visibility <> 'public' AND publisher_id IN (SELECT id FROM store_publishers WHERE owner_clerk_id = ${owner})`.execute(trx.executor);
  // A published listing can have a private update, so examine each version's visibility too.
  // Clearing references here lets the orphan sweep retain bytes still used by another publisher.
  const pending = sql`v.state IN ('checks', 'in_review')`;
  const privateArtifact = sql`(l.visibility <> 'public' OR v.manifest->>'visibility' IN ('link', 'org')
    OR v.state IN ('checks', 'in_review', 'rejected'))`;
  await sql`UPDATE store_listing_versions v
    SET state = CASE WHEN ${pending} THEN 'withdrawn' ELSE v.state END,
      revision = v.revision + 1,
      artifact_sha256 = CASE WHEN ${privateArtifact} THEN NULL ELSE v.artifact_sha256 END,
      artifact_bytes = CASE WHEN ${privateArtifact} THEN NULL ELSE v.artifact_bytes END,
      signature = CASE WHEN ${privateArtifact} THEN NULL ELSE v.signature END,
      signing_key_id = CASE WHEN ${privateArtifact} THEN NULL ELSE v.signing_key_id END
    FROM store_listings l JOIN store_publishers p ON p.id = l.publisher_id
    WHERE v.listing_id = l.id AND p.owner_clerk_id = ${owner}
      AND (${pending} OR (v.artifact_sha256 IS NOT NULL AND ${privateArtifact}))`.execute(trx.executor);
  await sql`UPDATE store_publishers SET owner_clerk_id = NULL, display_name = 'Former Matrix user' WHERE owner_clerk_id = ${owner}`.execute(trx.executor);
}
