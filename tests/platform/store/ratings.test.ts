import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { StoreReviewPageSchema } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { memoryArtifacts } from '../../../packages/platform/src/store/artifact-store.js';
import { listStoreReviews, recordStoreDelivery, recordStoreInstall, recordStoreUninstall, setStoreRating } from '../../../packages/platform/src/store/ratings-repository.js';
import { createStoreMachineRoutes, createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { resolveStoreSigner } from '../../../packages/platform/src/store/signing.js';
import { signedArtifactFor } from '../../../packages/platform/src/store/submissions.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const NOW = '2026-12-07T00:00:00.000Z';
const artifacts = memoryArtifacts();
const bytes = Buffer.from(JSON.stringify({ format: 'matrix-store-artifact/1', files: [{ path: 'index.html', base64: Buffer.from('<html>app</html>').toString('base64') }] }));
const sha = createHash('sha256').update(bytes).digest('hex');

/** The artifact was served to this owner's computer: what a community install starts with. */
const deliver = (listingId: string, ownerId: string, machineId: string) => recordStoreDelivery(db, { listingId, versionId: `${listingId}@1`, ownerId, machineId });
async function install(listingId: string, ownerId: string, machineId: string, source: 'search' | 'category' | 'other' = 'other') {
  await deliver(listingId, ownerId, machineId);
  return recordStoreInstall(db, { listingId, ownerId, machineId, source });
}
const installCount = async (id: string) => (await db.executor.selectFrom('store_listings').select('install_count').where('id', '=', id).executeTakeFirstOrThrow()).install_count;

beforeAll(async () => {
  ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  await artifacts.put(sha, bytes);
  await db.executor.insertInto('store_publishers').values({ id: 'p', owner_clerk_id: null, display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).execute();
  for (const id of ['a', 'b', 'c', 'd', 'fp', 'paged']) {
    await db.executor.insertInto('store_listings').values({ id, publisher_id: 'p', slug: id, name: id, tagline: 't', description: 'd', category: 'work', icon: '{"type":"system","slug":"folio"}', accent: null, works_with: '[]', highlights: '[]', visibility: 'public', status: 'live', live_version_id: `${id}@1`, org_id: null, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW, first_party: id === 'fp' }).execute();
    await db.executor.insertInto('store_listing_versions').values({ id: `${id}@1`, listing_id: id, version: '1.0.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: NOW, decided_at: NOW, min_matrix_version: null, artifact_sha256: id === 'fp' ? null : sha, artifact_bytes: id === 'fp' ? null : bytes.length, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
  }
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('platform store installs and ratings (R-DT-5)', () => {
  it('records an install once per owner and computer; the count moves only for a new row', async () => {
    expect(await install('a', 'user_1', 'm1', 'search')).toBe(true);
    expect(await install('a', 'user_1', 'm1', 'search')).toBe(false);
    expect(await install('a', 'user_1', 'm2', 'category')).toBe(true);
    expect(await installCount('a')).toBe(2);
    const events = await db.executor.selectFrom('store_install_events').selectAll().where('listing_id', '=', 'a').execute();
    expect(events).toHaveLength(2);
    expect(Object.keys(events[0]!)).not.toContain('owner_clerk_id');
  });

  it('only someone who installed the app can rate it', async () => {
    await expect(setStoreRating(db, { listingId: 'b', userId: 'user_1', rating: 5, review: null })).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('a second rating from the same person updates the first, and the aggregate follows', async () => {
    await install('b', 'user_2', 'm9');
    await install('b', 'user_3', 'm8');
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
    await install('a', 'user_4', 'm4');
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
    // Reporting an uninstall is a machine call too: the bearer is checked before its body is
    // looked at (the size limit for a valid computer is in submission-admission.test.ts).
    const removed = (init: RequestInit = {}) => app.request('/internal/containers/maya/store/listings/b/install', { method: 'DELETE', ...init });
    expect((await removed()).status).toBe(403);
    expect((await removed({ headers: { authorization: 'Bearer forged' } })).status).toBe(403);
    expect((await removed({ headers: { 'content-type': 'text/plain', 'content-length': String(40 * 1024) }, body: 'x'.repeat(40 * 1024) })).status).toBe(403);
    const noSecret = new Hono();
    noSecret.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret: undefined }));
    expect((await noSecret.request('/internal/containers/maya/store/installs', { method: 'POST', body: '{}' })).status).toBe(503);
  });

  it('every review cursor the route hands out is accepted, up to the last page it serves', async () => {
    await sql`INSERT INTO store_ratings (listing_id, user_id, rating, review, updated_at)
      SELECT 'paged', 'reader_' || g, 5, 'Review ' || g, ${NOW} FROM generate_series(1, 2045) AS g`.execute(db.executor);
    const app = new Hono();
    app.route('/api/store/v2', createStoreRoutes({ db, sourceKey: () => 't', ratePerMinute: 1000 }));
    const page = async (cursor: string) => {
      const response = await app.request(`/api/store/v2/listings/paged/reviews?cursor=${cursor}`);
      expect(response.status, cursor).toBe(200);
      return StoreReviewPageSchema.parse(await response.json());
    };
    const beforeLast = await page('o1980');
    expect(beforeLast.nextCursor).toBe('o2000');
    const last = await page(beforeLast.nextCursor!);
    expect(last.items).toHaveLength(20);
    // More reviews exist, and no further page is served: the list ends here instead of offering a cursor that is refused.
    expect(last.nextCursor).toBeNull();
    expect((await app.request('/api/store/v2/listings/paged/reviews?cursor=o2020')).status).toBe(400);
  });
});

/**
 * Codex P1: who may rate is decided by installs the platform can stand behind, not by a computer
 * saying "installed". A community install needs the artifact to have been served to that owner's
 * computer, and an uninstall the computer reports ends the eligibility.
 */
describe('rating eligibility follows delivered installs (Codex P1)', () => {
  const signer = resolveStoreSigner({ NODE_ENV: 'test' })!;
  const rate = (listingId: string, userId: string) => setStoreRating(db, { listingId, userId, rating: 4, review: null });

  it('a computer that was never served the artifact cannot record an install, so its owner cannot rate', async () => {
    await expect(recordStoreInstall(db, { listingId: 'c', ownerId: 'user_claim', machineId: 'm1', source: 'other' })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(rate('c', 'user_claim')).rejects.toMatchObject({ code: 'forbidden' });
    expect(await installCount('c')).toBe(0);
  });

  it('serving the artifact records the delivery; it becomes an install only when the computer confirms it', async () => {
    await signedArtifactFor(db, artifacts, signer, 'c', 'user_served', { machineId: 'm1' });
    // Delivered is not installed: no rating yet, and the count has not moved.
    await expect(rate('c', 'user_served')).rejects.toMatchObject({ code: 'forbidden' });
    expect(await installCount('c')).toBe(0);
    // Another computer of another owner cannot confirm on the strength of this delivery.
    await expect(recordStoreInstall(db, { listingId: 'c', ownerId: 'user_other', machineId: 'm1', source: 'other' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(await recordStoreInstall(db, { listingId: 'c', ownerId: 'user_served', machineId: 'm1', source: 'search' })).toBe(true);
    expect(await installCount('c')).toBe(1);
    expect(await rate('c', 'user_served')).toEqual({ average: 4, count: 1 });
    // Serving it again (an update check) changes nothing about the install.
    await signedArtifactFor(db, artifacts, signer, 'c', 'user_served', { machineId: 'm1' });
    expect(await rate('c', 'user_served')).toEqual({ average: 4, count: 1 });
  });

  it('an artifact the owner is not entitled to is neither served nor recorded as delivered', async () => {
    await db.executor.updateTable('store_listings').set({ visibility: 'link' }).where('id', '=', 'd').execute();
    await expect(signedArtifactFor(db, artifacts, signer, 'd', 'user_stranger', { machineId: 'm1' })).rejects.toMatchObject({ code: 'not_found' });
    expect(await db.executor.selectFrom('store_installs').selectAll().where('listing_id', '=', 'd').execute()).toEqual([]);
  });

  it('an uninstall ends the eligibility; installing again restores it without counting a second install', async () => {
    await install('d', 'user_back', 'm1');
    expect(await rate('d', 'user_back')).toEqual({ average: 4, count: 1 });
    expect(await recordStoreUninstall(db, { listingId: 'd', ownerId: 'user_back', machineId: 'm1' })).toBe(true);
    expect(await recordStoreUninstall(db, { listingId: 'd', ownerId: 'user_back', machineId: 'm1' })).toBe(false);
    await expect(rate('d', 'user_back')).rejects.toMatchObject({ code: 'forbidden' });
    // The rating already given stays in the aggregate; only changing it needs the app installed.
    expect((await db.executor.selectFrom('store_listings').select(['rating_count', 'install_count']).where('id', '=', 'd').executeTakeFirstOrThrow())).toEqual({ rating_count: 1, install_count: 1 });
    expect(await recordStoreInstall(db, { listingId: 'd', ownerId: 'user_back', machineId: 'm1', source: 'other' })).toBe(false);
    expect(await installCount('d')).toBe(1);
    expect(await setStoreRating(db, { listingId: 'd', userId: 'user_back', rating: 2, review: null })).toEqual({ average: 2, count: 1 });
  });

  it('the app still installed on another computer of the same owner keeps the eligibility', async () => {
    await install('d', 'user_two', 'laptop');
    await install('d', 'user_two', 'desktop');
    await recordStoreUninstall(db, { listingId: 'd', ownerId: 'user_two', machineId: 'laptop' });
    await expect(rate('d', 'user_two')).resolves.toMatchObject({ count: 2 });
    await recordStoreUninstall(db, { listingId: 'd', ownerId: 'user_two', machineId: 'desktop' });
    await expect(rate('d', 'user_two')).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('a Made by Matrix app ships with the computer: its install needs no delivery', async () => {
    expect(await recordStoreInstall(db, { listingId: 'fp', ownerId: 'user_fp', machineId: 'm1', source: 'other' })).toBe(true);
    expect(await rate('fp', 'user_fp')).toEqual({ average: 4, count: 1 });
    expect(await recordStoreUninstall(db, { listingId: 'fp', ownerId: 'user_fp', machineId: 'm1' })).toBe(true);
    await expect(rate('fp', 'user_fp')).rejects.toMatchObject({ code: 'forbidden' });
  });
});
