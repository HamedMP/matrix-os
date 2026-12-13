import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StoreListingAnalyticsSchema } from '../../../packages/contracts/src/store/index.js';
import { createListingAnalyticsReader } from '../../../packages/gateway/src/store/listing-analytics.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { getListingAnalytics } from '../../../packages/platform/src/store/listing-analytics.js';
import { createStoreMachineRoutes } from '../../../packages/platform/src/store/routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const NOW = new Date('2026-12-09T12:00:00.000Z');
const LISTING = 'pat:garden-planner';
type Source = 'search' | 'category' | 'made_for_you' | 'link' | 'org' | 'other';

async function listing(id: string, owner: string, liveVersionId: string | null) {
  await db.executor.insertInto('store_publishers').values({ id: `pub-${owner}`, owner_clerk_id: owner, display_name: 'Pat', kind: 'person', org_id: null, created_at: '2026-10-01T00:00:00.000Z' }).onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({ id, publisher_id: `pub-${owner}`, slug: id.split(':')[1]!, name: 'Garden Planner', tagline: 't', description: 'd', category: 'home-life', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility: 'public', status: liveVersionId ? 'live' : 'draft', live_version_id: liveVersionId, org_id: null, link_token_hash: null, published_at: liveVersionId ? '2026-10-02T16:40:00.000Z' : null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' }).execute();
}

async function version(listingId: string, id: string, number: string, state: 'in_review' | 'live' | 'rejected', submittedAt: string, decidedAt: string | null) {
  await db.executor.insertInto('store_listing_versions').values({ id, listing_id: listingId, version: number, manifest: '{}', capabilities: '[]', state, submitted_at: submittedAt, decided_at: decidedAt, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
}

async function installs(listingId: string, day: string, source: Source, count: number) {
  await db.executor.insertInto('store_install_events').values(Array.from({ length: count }, () => ({ id: randomUUID(), listing_id: listingId, version_id: null, source, day }))).execute();
}

beforeAll(async () => {
  ({ db } = await createTestPlatformDb());
  await listing(LISTING, 'user_pat', 'garden@1');
  await version(LISTING, 'garden@1', '1.0.0', 'live', '2026-10-02T10:02:00.000Z', '2026-10-02T16:40:00.000Z');
  await version(LISTING, 'garden@2', '1.1.0', 'rejected', '2026-12-05T09:00:00.000Z', '2026-12-06T11:00:00.000Z');
  await listing('pat:never-live', 'user_pat', null);
  await version('pat:never-live', 'never@1', '1.0.0', 'in_review', '2026-12-07T09:00:00.000Z', null);
  await listing('quinn:other-app', 'user_quinn', 'other@1');
  await version('quinn:other-app', 'other@1', '1.0.0', 'live', '2026-10-02T10:02:00.000Z', '2026-10-02T16:40:00.000Z');

  // The 30 days to 9 December: 22 installs. The 30 days before: 11.
  await installs(LISTING, '2026-11-10', 'search', 4);
  await installs(LISTING, '2026-12-01', 'search', 8);
  await installs(LISTING, '2026-12-09', 'category', 6);
  await installs(LISTING, '2026-12-03', 'link', 3);
  await installs(LISTING, '2026-12-03', 'org', 1);
  await installs(LISTING, '2026-11-09', 'search', 5);
  await installs(LISTING, '2026-10-11', 'made_for_you', 6);
  // Outside both windows, and another publisher's listing: counted nowhere here.
  await installs(LISTING, '2026-10-10', 'search', 9);
  await installs('quinn:other-app', '2026-12-01', 'search', 40);

  for (let i = 0; i < 6; i += 1) {
    await db.executor.insertInto('store_ratings').values({ listing_id: LISTING, user_id: `user_rater_${i}`, rating: (i % 5) + 1, review: i === 5 ? null : `Review ${i}`, updated_at: `2026-12-0${i + 1}T09:00:00.000Z` }).execute();
  }
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

// Codex r7 P1-7. Outcome: a publisher sees the last 30 days of installs, where they came from and
// the latest ratings. Fault: no host had a data source, so every publisher saw all-time totals and
// "Matrix hasn't recorded this" whatever had happened.
describe('listing analytics for its publisher (R-PS-3)', () => {
  it('counts the last 30 days by day and compares them with the 30 days before', async () => {
    const a = StoreListingAnalyticsSchema.parse(await getListingAnalytics(db, { ownerId: 'user_pat', listingId: LISTING, now: NOW }));
    expect(a).toMatchObject({ listingId: LISTING, days: 30, installs: { total: 22, change: 1 } });
    expect(a.daily).toHaveLength(30);
    expect(a.daily[0]).toEqual({ date: '2026-11-10', installs: 4 });
    expect(a.daily.at(-1)).toEqual({ date: '2026-12-09', installs: 6 });
    expect(a.daily.find(d => d.date === '2026-12-03')?.installs).toBe(4);
    expect(a.daily.find(d => d.date === '2026-12-02')?.installs).toBe(0);
    expect(a.daily.reduce((sum, d) => sum + d.installs, 0)).toBe(22);
  });

  it('folds a source with fewer than 5 installs into Other and never names it', async () => {
    const a = await getListingAnalytics(db, { ownerId: 'user_pat', listingId: LISTING, now: NOW });
    // Named: Search on 1 December (8), in the finished week of 30 November. Other: Search on 10
    // November (4, and its week starts before the window), link and org on the 3rd (3 and 1), and
    // Category pages on the 9th (6, but that week is still running). r9 P2-3: analytics-snapshot.test.ts.
    expect(a.sources).toEqual([
      { label: 'Search', share: 0.364 },
      { label: 'Other', share: 0.636 },
    ]);
  });

  it('returns the five latest ratings with no word of who gave them', async () => {
    const a = await getListingAnalytics(db, { ownerId: 'user_pat', listingId: LISTING, now: NOW });
    expect(a.latestRatings).toEqual([
      { stars: 1, text: null, at: '2026-12-06T09:00:00.000Z' },
      { stars: 5, text: 'Review 4', at: '2026-12-05T09:00:00.000Z' },
      { stars: 4, text: 'Review 3', at: '2026-12-04T09:00:00.000Z' },
      { stars: 3, text: 'Review 2', at: '2026-12-03T09:00:00.000Z' },
      { stars: 2, text: 'Review 1', at: '2026-12-02T09:00:00.000Z' },
    ]);
    expect(JSON.stringify(a)).not.toContain('user_');
  });

  it('has no comparison when the previous window had no installs, and an empty listing says so with zeros', async () => {
    const shorter = await getListingAnalytics(db, { ownerId: 'user_pat', listingId: LISTING, days: 7, now: new Date('2026-11-12T00:00:00.000Z') });
    // 6 to 12 November holds the 9th and the 10th; 30 October to 5 November holds nothing.
    expect(shorter).toMatchObject({ days: 7, installs: { total: 9, change: null } });
    expect(shorter.daily).toHaveLength(7);
    const empty = await getListingAnalytics(db, { ownerId: 'user_pat', listingId: 'pat:never-live', now: NOW });
    expect(empty).toMatchObject({ installs: { total: 0, change: null }, sources: [], latestRatings: [] });
  });

  it('is for the listing\'s publisher only: anyone else, and a listing that does not exist, get not_found', async () => {
    await expect(getListingAnalytics(db, { ownerId: 'user_quinn', listingId: LISTING, now: NOW })).rejects.toMatchObject({ code: 'not_found' });
    await expect(getListingAnalytics(db, { ownerId: 'user_pat', listingId: 'pat:nothing', now: NOW })).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('listing analytics over the machine route', () => {
  const secret = 'publisher-analytics-test-secret'.repeat(2);
  const pat = { handle: 'pat-computer', machineId: '6f1f8a52-0a8e-4e0c-9d5c-0f6f4f0f8a01', runtimeSlot: 'primary' };
  const quinn = { handle: 'quinn-computer', machineId: '6f1f8a52-0a8e-4e0c-9d5c-0f6f4f0f8a02', runtimeSlot: 'primary' };
  const hono = new Hono();
  const reader = (machine: typeof pat) => createListingAnalyticsReader({
    url: 'https://platform.example', machine: { ...machine, token: buildPlatformSyncVerificationToken(machine, secret, 1) },
    fetchImpl: async (target, init) => hono.request(new Request(target, init)),
  });
  const get = (path: string, machine = pat, bearer: string | null = buildPlatformSyncVerificationToken(machine, secret, 1)) =>
    hono.request(`/internal/containers/${machine.handle}/store/publisher/listings/${path}`, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });

  beforeAll(async () => {
    hono.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret: secret }));
    await insertUserMachine(db, { ...pat, clerkUserId: 'user_pat', status: 'running', provisionedAt: new Date().toISOString() });
    await insertUserMachine(db, { ...quinn, clerkUserId: 'user_quinn', status: 'running', provisionedAt: new Date().toISOString() });
  });

  it('answers the publisher\'s computer with a valid 30 day report', async () => {
    const a = await reader(pat)(LISTING);
    expect(a).toMatchObject({ listingId: LISTING, days: 30 });
    expect(a.daily).toHaveLength(30);
    expect(a.daily.at(-1)?.date).toBe(new Date().toISOString().slice(0, 10));
    expect((await reader(pat)(LISTING, 7)).daily).toHaveLength(7);
  });

  it('refuses a computer without the credential, and tells another owner nothing', async () => {
    expect((await get(`${LISTING}/analytics`, pat, null)).status).toBe(403);
    expect((await get(`${LISTING}/analytics`, pat, 'forged')).status).toBe(403);
    const other = await get(`${LISTING}/analytics`, quinn);
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: 'not_found' });
    await expect(reader(quinn)(LISTING)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('validates the listing id and the window at the boundary', async () => {
    for (const path of ['..%2Fetc/analytics', `${LISTING}/analytics?days=0`, `${LISTING}/analytics?days=91`, `${LISTING}/analytics?days=abc`, `${LISTING}/analytics?days=7&days=30`,
      // r9 P2-3: only the three fixed windows, so two reports cannot be made to differ by one chosen day.
      `${LISTING}/analytics?days=8`, `${LISTING}/analytics?days=29`, `${LISTING}/analytics?days=07`]) {
      const refused = await get(path);
      expect(refused.status, path).toBe(400);
      expect(await refused.json()).toEqual({ error: 'invalid_request' });
    }
  });
});
