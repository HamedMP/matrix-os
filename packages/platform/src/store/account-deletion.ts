import { sql, type RawBuilder } from 'kysely';
import type { PlatformDB } from '../db.js';

/**
 * Spec 2786 account deletion for the Store tables, run inside the caller's cleanup transaction:
 * the user's ratings (with their aggregate share) and installs are deleted; their publisher is
 * anonymized and keeps live public listings; private, org and link listings are removed.
 */
export async function cleanupStoreAccountData(trx: PlatformDB, owner: string, ids: RawBuilder<string>): Promise<void> {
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
  // Pending versions of the owner's listings are withdrawn, so a later approval cannot publish them.
  await sql`UPDATE store_listing_versions SET state = 'withdrawn', revision = revision + 1
    WHERE state IN ('checks', 'in_review') AND listing_id IN (SELECT l.id FROM store_listings l JOIN store_publishers p ON p.id = l.publisher_id WHERE p.owner_clerk_id = ${owner})`.execute(trx.executor);
  await sql`UPDATE store_publishers SET owner_clerk_id = NULL, display_name = 'Former Matrix user' WHERE owner_clerk_id = ${owner}`.execute(trx.executor);
}
