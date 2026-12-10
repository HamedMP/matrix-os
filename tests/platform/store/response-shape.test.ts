import { Hono } from 'hono';
import { z } from 'zod/v4';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STORE_SHAPE_CURRENT, STORE_SHAPE_HEADER, StoreCatalogPageSchema, StoreListingAnalyticsSchema, StoreListingSchema, StoreListingViewSchema, StoreSearchPageSchema } from '../../../packages/contracts/src/store/index.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createStoreMachineRoutes, createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const hono = new Hono();
const AT = '2026-12-01T00:00:00.000Z';
const LISTING = 'pat:shape-planner';
const secret = 'response-shape-test-secret'.repeat(2);
const pat = { handle: 'pat-shape', machineId: '6f1f8a52-0a8e-4e0c-9d5c-0f6f4f0f8b01', runtimeSlot: 'primary' };

/**
 * The strict readers of the computers already deployed (30d21651b1): the same schemas without the
 * fields added since. They refuse an answer that carries one, as those computers do.
 */
const DeployedListing = StoreListingSchema.omit({ releasedAt: true });
const DeployedCatalogPage = StoreCatalogPageSchema.extend({ items: z.array(DeployedListing).max(24) });
const DeployedSearchPage = StoreSearchPageSchema.extend({ items: z.array(z.strictObject({ listing: StoreListingViewSchema.omit({ releasedAt: true }), matched: z.array(z.string()).max(5) })).max(24) });
const DeployedAnalytics = StoreListingAnalyticsSchema.omit({ timeZone: true });

const shape = (value?: string): Record<string, string> => value === undefined ? {} : { [STORE_SHAPE_HEADER]: value };
const publicGet = (path: string, value?: string) => hono.request(`/api/store/v2${path}`, { headers: shape(value) });
const analyticsGet = (value?: string) => hono.request(`/internal/containers/${pat.handle}/store/publisher/listings/${LISTING}/analytics`, {
  headers: { authorization: `Bearer ${buildPlatformSyncVerificationToken(pat, secret, 1)}`, ...shape(value) },
});
const READS: [string, string, z.ZodType][] = [
  ['browse', '/catalog', DeployedCatalogPage],
  ['search', '/search?q=planner', DeployedSearchPage],
  ['listing detail', `/listings/${LISTING}`, DeployedListing],
];

beforeAll(async () => {
  ({ db } = await createTestPlatformDb());
  await db.executor.insertInto('store_publishers').values({ id: 'pub-pat', owner_clerk_id: 'user_pat', display_name: 'Pat', kind: 'person', org_id: null, created_at: AT }).execute();
  await db.executor.insertInto('store_listings').values({ id: LISTING, publisher_id: 'pub-pat', slug: 'shape-planner', name: 'Planner', tagline: 'Plans a garden', description: 'A planner for a garden.', category: 'home-life', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', visibility: 'public', status: 'live', live_version_id: 'shape@1', org_id: null, link_token_hash: null, published_at: AT, created_at: AT, updated_at: AT }).execute();
  await db.executor.insertInto('store_listing_versions').values({ id: 'shape@1', listing_id: LISTING, version: '1.0.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: AT, decided_at: AT, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
  await insertUserMachine(db, { ...pat, clerkUserId: 'user_pat', status: 'running', provisionedAt: new Date().toISOString() });
  hono.route('/api/store/v2', createStoreRoutes({ db, sourceKey: () => 'test', ratePerMinute: 1000 }));
  hono.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret: secret }));
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

// Codex r9 P1-3. Outcome: a computer that has not updated keeps its catalog, search, listing pages
// and publisher analytics when the platform updates first. Fault: the platform added `releasedAt`
// to every listing and `timeZone` to analytics for every caller; deployed computers read those
// answers with strict schemas and refused them, so the whole Store went unavailable on them.
describe('the platform answers a computer in the shape that computer reads', () => {
  it.each(READS)('platform first: a deployed computer still reads %s', async (_name, path, reader) => {
    const answer = await publicGet(path);
    expect(answer.status).toBe(200);
    expect(reader.safeParse(await answer.json()).success).toBe(true);
  });

  it('platform first: a deployed computer still reads publisher analytics', async () => {
    const answer = await analyticsGet();
    expect(answer.status).toBe(200);
    expect(DeployedAnalytics.safeParse(await answer.json()).success).toBe(true);
  });

  it('a computer that says it reads shape 2 gets the release date and the time zone', async () => {
    const detail = StoreListingSchema.parse(await (await publicGet(`/listings/${LISTING}`, STORE_SHAPE_CURRENT)).json());
    expect(detail.releasedAt).toBe(AT);
    const browse = StoreCatalogPageSchema.parse(await (await publicGet('/catalog', STORE_SHAPE_CURRENT)).json());
    expect(browse.items.find(item => item.id === LISTING)?.releasedAt).toBe(AT);
    const search = StoreSearchPageSchema.parse(await (await publicGet('/search?q=planner', STORE_SHAPE_CURRENT)).json());
    expect(search.items.find(item => item.listing.id === LISTING)?.listing.releasedAt).toBe(AT);
    expect(StoreListingAnalyticsSchema.parse(await (await analyticsGet(STORE_SHAPE_CURRENT)).json()).timeZone).toBe('UTC');
    // The deployed readers do refuse these answers: the header is what keeps them working.
    expect(DeployedListing.safeParse(detail).success).toBe(false);
  });

  it('any other value of the header is answered like no header', async () => {
    for (const value of ['1', '3', '2.0', '02', 'true', '']) {
      expect(DeployedListing.safeParse(await (await publicGet(`/listings/${LISTING}`, value)).json()).success, value).toBe(true);
      expect(DeployedAnalytics.safeParse(await (await analyticsGet(value)).json()).success, value).toBe(true);
    }
  });

  // One address answers in two shapes, so a shared cache must never hand the newer one to a
  // computer that did not ask for it. The older shape is readable by every computer.
  it('only the shape every computer reads is offered to shared caches', async () => {
    const old = await publicGet('/catalog');
    expect(old.headers.get('CDN-Cache-Control')).toBe('max-age=60');
    expect(old.headers.get('Vary')).toContain(STORE_SHAPE_HEADER);
    const current = await publicGet('/catalog', STORE_SHAPE_CURRENT);
    expect(current.headers.get('CDN-Cache-Control')).toBe('no-store');
    expect(current.headers.get('Vary')).toContain(STORE_SHAPE_HEADER);
  });
});
