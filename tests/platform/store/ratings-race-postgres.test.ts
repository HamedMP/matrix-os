import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppGalleryCatalogSchema } from '../../../packages/contracts/src/app-gallery.js';
import { recordStoreInstall, setStoreRating } from '../../../packages/platform/src/store/ratings-repository.js';
import { seedFirstPartyListings } from '../../../packages/platform/src/store/seed-first-party.js';
import catalogJson from '../../../home/system/app-gallery.json' with { type: 'json' };
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';

/**
 * Store ratings on real PostgreSQL with independent connections (Greptile #4108). Fault detected:
 * without the listing row lock, two first ratings by one user both read "no previous rating" and
 * both add to rating_sum and rating_count, so the totals drift for good.
 */
const USERS = 16;

describe.skipIf(!freeTierPostgresUrl)('store ratings across real connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => {
    scoped = await createScopedPlatformDbs('store_ratings', 2);
    await seedFirstPartyListings(scoped.pools[0]!, AppGalleryCatalogSchema.parse(catalogJson).apps.slice(0, 1));
  }, 60_000);
  afterAll(async () => { await scoped?.close(); });

  it('concurrent first ratings from one user count once', async () => {
    const [a, b] = scoped.pools as [typeof scoped.pools[0], typeof scoped.pools[0]];
    const listingId = 'matrix:folio';
    for (let i = 0; i < USERS; i += 1) await recordStoreInstall(a, { listingId, ownerId: `user_race_${i}`, machineId: 'm', source: 'other' });
    for (let i = 0; i < USERS; i += 1) {
      const userId = `user_race_${i}`;
      await Promise.all([
        setStoreRating(a, { listingId, userId, rating: 5, review: null }),
        setStoreRating(b, { listingId, userId, rating: 1, review: null }),
      ]);
    }
    const row = await a.executor.selectFrom('store_listings').select(['rating_count', 'rating_sum']).where('id', '=', listingId).executeTakeFirstOrThrow();
    const ratings = await a.executor.selectFrom('store_ratings').select(['rating']).where('listing_id', '=', listingId).execute();
    expect(ratings).toHaveLength(USERS);
    expect(row.rating_count).toBe(USERS);
    expect(row.rating_sum).toBe(ratings.reduce((sum, r) => sum + r.rating, 0));
  }, 60_000);
});
