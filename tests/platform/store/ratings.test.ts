import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { StoreReviewPageSchema } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { listStoreReviews, recordStoreInstall, setStoreRating } from '../../../packages/platform/src/store/ratings-repository.js';
import { createStoreMachineRoutes, createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const NOW = '2026-12-07T00:00:00.000Z';

beforeAll(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  await db.executor.insertInto('store_publishers').values({ id: 'p', owner_clerk_id: null, display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).execute();
  for (const id of ['a', 'b']) {
    await db.executor.insertInto('store_listings').values({ id, publisher_id: 'p', slug: id, name: id, tagline: 't', description: 'd', category: 'work', icon: '{"type":"system","slug":"folio"}', accent: null, works_with: '[]', highlights: '[]', visibility: 'public', status: 'live', live_version_id: `${id}@1`, org_id: null, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW }).execute();
    await db.executor.insertInto('store_listing_versions').values({ id: `${id}@1`, listing_id: id, version: '1.0.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
  }
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('platform store installs and ratings (R-DT-5)', () => {
  it('records an install once per owner and computer; the count moves only for a new row', async () => {
    expect(await recordStoreInstall(db, { listingId: 'a', ownerId: 'user_1', machineId: 'm1', source: 'search' })).toBe(true);
    expect(await recordStoreInstall(db, { listingId: 'a', ownerId: 'user_1', machineId: 'm1', source: 'search' })).toBe(false);
    expect(await recordStoreInstall(db, { listingId: 'a', ownerId: 'user_1', machineId: 'm2', source: 'category' })).toBe(true);
    const row = await db.executor.selectFrom('store_listings').select('install_count').where('id', '=', 'a').executeTakeFirstOrThrow();
    expect(row.install_count).toBe(2);
    const events = await db.executor.selectFrom('store_install_events').selectAll().where('listing_id', '=', 'a').execute();
    expect(events).toHaveLength(2);
    expect(Object.keys(events[0]!)).not.toContain('owner_clerk_id');
  });

  it('only someone who installed the app can rate it', async () => {
    await expect(setStoreRating(db, { listingId: 'b', userId: 'user_1', rating: 5, review: null })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('a second rating from the same person updates the first, and the aggregate follows', async () => {
    await recordStoreInstall(db, { listingId: 'b', ownerId: 'user_2', machineId: 'm9', source: 'other' });
    await recordStoreInstall(db, { listingId: 'b', ownerId: 'user_3', machineId: 'm8', source: 'other' });
    expect(await setStoreRating(db, { listingId: 'b', userId: 'user_2', rating: 5, review: 'Great' })).toEqual({ average: 5, count: 1 });
    expect(await setStoreRating(db, { listingId: 'b', userId: 'user_3', rating: 3, review: null })).toEqual({ average: 4, count: 2 });
    expect(await setStoreRating(db, { listingId: 'b', userId: 'user_2', rating: 1, review: 'Changed my mind' })).toEqual({ average: 2, count: 2 });
    const rows = await db.executor.selectFrom('store_ratings').selectAll().where('listing_id', '=', 'b').execute();
    expect(rows).toHaveLength(2);
    const page = StoreReviewPageSchema.parse(await listStoreReviews(db, 'b', undefined));
    expect(page.items).toEqual([expect.objectContaining({ rating: 1, review: 'Changed my mind' })]);
    expect(JSON.stringify(page)).not.toContain('user_2');
  });

  it('fault injection: when the aggregate update fails, no rating row is left behind', async () => {
    await recordStoreInstall(db, { listingId: 'a', ownerId: 'user_4', machineId: 'm4', source: 'other' });
    await sql`ALTER TABLE store_listings ADD CONSTRAINT store_test_rating_cap CHECK (rating_sum < 3) NOT VALID`.execute(db.executor);
    try {
      await expect(setStoreRating(db, { listingId: 'a', userId: 'user_4', rating: 5, review: null })).rejects.toBeTruthy();
    } finally {
      await sql`ALTER TABLE store_listings DROP CONSTRAINT store_test_rating_cap`.execute(db.executor);
    }
    expect(await db.executor.selectFrom('store_ratings').selectAll().where('user_id', '=', 'user_4').execute()).toEqual([]);
  });

  it('public reviews route pages and validates; machine routes refuse without a valid machine bearer', async () => {
    const app = new Hono();
    app.route('/api/store/v2', createStoreRoutes({ db, sourceKey: () => 't' }));
    app.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret: 'x'.repeat(40) }));
    expect((await app.request('/api/store/v2/listings/b/reviews')).status).toBe(200);
    expect((await app.request('/api/store/v2/listings/b/reviews?cursor=zz')).status).toBe(400);
    const put = (handle: string, token?: string) => app.request(`/internal/containers/${handle}/store/listings/b/rating`, { method: 'PUT', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ type: 'rate', rating: 5, review: null }) });
    expect((await put('maya')).status).toBe(403);
    expect((await put('maya', 'forged')).status).toBe(403);
    const noSecret = new Hono();
    noSecret.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret: undefined }));
    expect((await noSecret.request('/internal/containers/maya/store/installs', { method: 'POST', body: '{}' })).status).toBe(503);
  });
});
