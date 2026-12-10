import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import catalogJson from '../../../home/system/app-gallery.json' with { type: 'json' };
import { AppGalleryCatalogSchema } from '../../../packages/contracts/src/app-gallery.js';
import { STORE_LINK_COOKIE, STORE_SHAPE_CURRENT, STORE_SHAPE_HEADER, StoreCatalogPageSchema, StoreListingSchema, storeLinkListingId } from '../../../packages/contracts/src/store/index.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createStoreMachineRoutes, createStorePermalinkRoutes, createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { createStorePlatformClient } from '../../../packages/gateway/src/store/platform-client.js';
import { seedFirstPartyListings } from '../../../packages/platform/src/store/seed-first-party.js';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { createStoreApi } from '../../../packages/platform/src/store-api.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

const apps = AppGalleryCatalogSchema.parse(catalogJson).apps;
let db: PlatformDB;
const NOW = '2026-12-07T00:00:00.000Z';

function app(options: { db?: PlatformDB | null; rate?: number; cursorSecret?: string } = {}) {
  const hono = new Hono();
  hono.route('/api/store/v2', createStoreRoutes({ db: options.db === undefined ? db : options.db, sourceKey: () => 'test', ratePerMinute: options.rate ?? 1000, cursorSecret: options.cursorSecret }));
  hono.route('/api/store', createStoreApi(db));
  return hono;
}

async function insertListing(id: string, opts: { visibility?: 'public' | 'org' | 'link'; status?: 'live' | 'draft' | 'removed'; installs?: number; publisher?: string; owner?: string; slug?: string } = {}) {
  const publisher = opts.publisher ?? `pub-${id}`;
  await db.executor.insertInto('store_publishers').values({ id: publisher, owner_clerk_id: opts.owner ?? null, display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW })
    .onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({
    id, publisher_id: publisher, slug: opts.slug ?? id, name: `App ${id}`, tagline: 'Does a thing', description: 'Does a thing well.', category: 'money',
    icon: JSON.stringify({ type: 'system', slug: 'folio' }), accent: null, works_with: '[]', highlights: '[]',
    visibility: opts.visibility ?? 'public', status: opts.status ?? 'live', live_version_id: `${id}@1`, install_count: opts.installs ?? 0,
    org_id: null, link_token_hash: null, published_at: NOW, created_at: NOW, updated_at: NOW,
  }).execute();
  await db.executor.insertInto('store_listing_versions').values({
    id: `${id}@1`, listing_id: id, version: '1.0.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: NOW,
    decided_at: NOW, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null,
    scrub_summary: null, release_notes: null,
  }).execute();
}

beforeAll(async () => {
  ({ db } = await createTestPlatformDb());
  await insertListing('pub-live', { installs: 50 });
  await insertListing('org-live', { visibility: 'org' });
  await insertListing('link-live', { visibility: 'link' });
  await insertListing('draft-one', { status: 'draft' });
}, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('platform store catalog (public)', () => {
  it('returns only live public listings; org, link and draft listings never appear anonymously', async () => {
    const res = await app().request('/api/store/v2/catalog');
    expect(res.status).toBe(200);
    expect(res.headers.get('CDN-Cache-Control')).toBe('max-age=60');
    const page = StoreCatalogPageSchema.parse(await res.json());
    const ids = page.items.map(i => i.id);
    expect(ids).toContain('pub-live');
    expect(ids).not.toContain('org-live');
    expect(ids).not.toContain('link-live');
    expect(ids).not.toContain('draft-one');
    expect((await app().request('/api/store/v2/listings/org-live')).status).toBe(404);
    expect(StoreListingSchema.parse(await (await app().request('/api/store/v2/listings/pub-live')).json()).id).toBe('pub-live');
  });

  // Codex r6 P1-6. Outcome: a computer can tell, from the browse and search pages, that an app
  // needs a newer Matrix. Fault: the catalog query left the live release's minimum Matrix version
  // out, so only the detail page knew and a featured incompatible app still offered Get.
  it('browse and search items carry the live release\'s minimum Matrix version', async () => {
    await insertListing('needs-newer', { installs: 40 });
    await db.executor.updateTable('store_listing_versions').set({ min_matrix_version: '2027.1.0' }).where('id', '=', 'needs-newer@1').execute();
    const browse = StoreCatalogPageSchema.parse(await (await app().request('/api/store/v2/catalog')).json());
    expect(browse.items.find(i => i.id === 'needs-newer')?.minMatrixVersion).toBe('2027.1.0');
    expect(browse.items.find(i => i.id === 'pub-live')).not.toHaveProperty('minMatrixVersion');
    const search = await (await app().request('/api/store/v2/search?q=needs-newer')).json() as { items: { listing: { id: string; minMatrixVersion?: string } }[] };
    expect(search.items.find(i => i.listing.id === 'needs-newer')?.listing.minMatrixVersion).toBe('2027.1.0');
    // The suites below count the catalog: leave it as it was.
    await db.executor.updateTable('store_listings').set({ live_version_id: null, status: 'removed' }).where('id', '=', 'needs-newer').execute();
  });

  // Codex r6 P2 (partial at r8). Outcome: listing detail can say when the current release came out.
  // Fault: the only date on a listing was `publishedAt`, the listing's first publication, so a
  // release from last week was dated with the day the app first appeared months ago.
  it('a listing carries when its live release was published, apart from when the listing first was', async () => {
    await insertListing('second-release', { installs: 30 });
    await db.executor.updateTable('store_listing_versions').set({ state: 'withdrawn' }).where('id', '=', 'second-release@1').execute();
    await db.executor.insertInto('store_listing_versions').values({
      id: 'second-release@2', listing_id: 'second-release', version: '1.1.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: '2027-02-01T09:00:00.000Z',
      decided_at: '2027-02-03T10:30:00.000Z', min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null,
    }).execute();
    await db.executor.updateTable('store_listings').set({ live_version_id: 'second-release@2', updated_at: '2027-02-10T00:00:00.000Z' }).where('id', '=', 'second-release').execute();
    // As a computer that reads the release date asks (r9 P1-3: response-shape.test.ts).
    const read = (path: string) => app().request(path, { headers: { [STORE_SHAPE_HEADER]: STORE_SHAPE_CURRENT } });
    const detail = StoreListingSchema.parse(await (await read('/api/store/v2/listings/second-release')).json());
    expect(detail).toMatchObject({ version: '1.1.0', publishedAt: NOW, releasedAt: '2027-02-03T10:30:00.000Z' });
    const browse = StoreCatalogPageSchema.parse(await (await read('/api/store/v2/catalog')).json());
    expect(browse.items.find(i => i.id === 'second-release')?.releasedAt).toBe('2027-02-03T10:30:00.000Z');
    // A first release is dated like any other: the decision that made it live.
    expect(StoreListingSchema.parse(await (await read('/api/store/v2/listings/pub-live')).json()).releasedAt).toBe(NOW);
    // The suites below count the catalog: leave it as it was.
    await db.executor.updateTable('store_listings').set({ live_version_id: null, status: 'removed' }).where('id', '=', 'second-release').execute();
  });

  it('the legacy unauthenticated POST routes are gone (anyone could publish, rate or inflate installs as anyone)', async () => {
    for (const path of ['/api/store/apps', '/api/store/apps/x/rate', '/api/store/apps/x/install']) {
      const res = await app().request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ authorId: 'victim', userId: 'victim' }) });
      expect(res.status).toBe(404);
    }
  });

  it('a missing database answers 503 unavailable, never 404', async () => {
    const res = await app({ db: null }).request('/api/store/v2/catalog');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'unavailable' });
  });

  it('a database failure returns only the generic code, never a Postgres message', async () => {
    const broken = { ...db, executor: new Proxy(db.executor, { get(target, prop) { if (prop === 'selectFrom') return () => { throw new Error('relation "store_listings" does not exist at 10.0.0.5'); }; return Reflect.get(target, prop); } }) } as PlatformDB;
    const res = await app({ db: broken }).request('/api/store/v2/catalog');
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"error":"unavailable"}');
  });

  it('rejects bad query values and tampered cursors at the boundary', async () => {
    expect((await app().request('/api/store/v2/catalog?category=crypto')).status).toBe(400);
    expect((await app().request('/api/store/v2/catalog?cursor=eyJzIjoibmV3In0')).status).toBe(400);
  });

  it('rejects a fabricated browse bookmark shaped like a real catalog cursor', async () => {
    const unsigned = Buffer.from(JSON.stringify({ s: 'top', k: 50, id: 'pub-live' })).toString('base64url');
    const res = await app().request(`/api/store/v2/catalog?cursor=${unsigned}`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
  });

  it('accepts a signed browse cursor on another instance of the same normalized query', async () => {
    const cursorSecret = 'catalog-cursor-test-secret'.repeat(2);
    const base = '/api/store/v2/catalog';
    const query = 'category=money&kind=app&limit=1';
    await insertListing('cursor-test-app', { installs: 5 });
    try {
      const first = await app({ cursorSecret }).request(`${base}?${query}`);
      expect(first.status).toBe(200);
      const page = StoreCatalogPageSchema.parse(await first.json());
      expect(page.items.map(row => row.id)).toEqual(['pub-live']);
      expect(page.nextCursor).toBeTruthy();
      const cursor = page.nextCursor!;
      const other = app({ cursorSecret });
      const second = await other.request(`${base}?sort=top&${query}&cursor=${cursor}`);
      expect(second.status).toBe(200);
      expect(StoreCatalogPageSchema.parse(await second.json()).items.map(row => row.id)).toEqual(['cursor-test-app']);

      const edited = (cursor.startsWith('e') ? 'a' : 'e') + cursor.slice(1);
      for (const [filters, token] of [
        [query, edited], [query, `${cursor}.extra`], ['kind=app&limit=1', cursor],
        ['category=money&limit=1', cursor], ['category=money&kind=app&limit=2', cursor], [`${query}&sort=new`, cursor],
      ]) {
        const denied = await other.request(`${base}?${filters}&cursor=${token}`);
        expect(denied.status, filters).toBe(400);
        expect(await denied.json()).toEqual({ error: 'invalid_request' });
      }
      expect((await app({ cursorSecret: 'other-instance-secret' }).request(`${base}?${query}&cursor=${cursor}`)).status).toBe(400);
    } finally {
      await db.transaction(async trx => {
        await trx.executor.deleteFrom('store_listing_versions').where('listing_id', '=', 'cursor-test-app').execute();
        await trx.executor.deleteFrom('store_listings').where('id', '=', 'cursor-test-app').execute();
        await trx.executor.deleteFrom('store_publishers').where('id', '=', 'pub-cursor-test-app').execute();
      });
    }
  });

  it('rate-limits per source', async () => {
    const limited = app({ rate: 2 });
    expect((await limited.request('/api/store/v2/catalog')).status).toBe(200);
    expect((await limited.request('/api/store/v2/catalog')).status).toBe(200);
    expect((await limited.request('/api/store/v2/catalog')).status).toBe(429);
  });
});

describe('platform store first-party seed', () => {
  it('seeding the 31 starters twice is idempotent and keeps their counts', async () => {
    expect(await seedFirstPartyListings(db, apps)).toBe(31);
    await db.executor.updateTable('store_listings').set({ install_count: 7 }).where('id', '=', 'matrix:folio').execute();
    await seedFirstPartyListings(db, apps);
    const rows = await db.executor.selectFrom('store_listings').select(['id', 'install_count', 'first_party']).where('publisher_id', '=', 'matrix').execute();
    expect(rows).toHaveLength(31);
    expect(rows.every(r => r.first_party)).toBe(true);
    expect(rows.find(r => r.id === 'matrix:folio')?.install_count).toBe(7);
    const page = StoreCatalogPageSchema.parse(await (await app().request('/api/store/v2/catalog?category=money')).json());
    expect(page.items.some(i => i.id === 'matrix:folio' && i.creator.kind === 'matrix')).toBe(true);
  });

  it('pages through the catalog with a cursor and no duplicates', async () => {
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let pageNo = 0; pageNo < 10; pageNo += 1) {
      const page = StoreCatalogPageSchema.parse(await (await app().request(`/api/store/v2/catalog${cursor ? `?cursor=${cursor}` : ''}`)).json());
      for (const item of page.items) { expect(seen.has(item.id)).toBe(false); seen.add(item.id); }
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen.size).toBe(32);
  });
});

describe('platform store account deletion', () => {
  it('deletes the owner ratings and installs, fixes the aggregate and anonymizes the publisher, keeping public listings', async () => {
    const owner = 'user_store_owner';
    await insertListing('owner-public', { publisher: 'pub-owner', owner });
    await insertListing('owner-org', { publisher: 'pub-owner', owner, visibility: 'org' });
    await db.executor.insertInto('store_ratings').values({ listing_id: 'pub-live', user_id: owner, rating: 4, review: null, updated_at: NOW }).execute();
    await db.executor.updateTable('store_listings').set({ rating_sum: 9, rating_count: 2 }).where('id', '=', 'pub-live').execute();
    await db.executor.insertInto('store_installs').values({ listing_id: 'pub-live', owner_clerk_id: owner, machine_id: 'm1', version_id: null, installed_at: NOW, removed_at: null }).execute();
    await eraseOwnerPlatformData(db, owner);
    expect(await db.executor.selectFrom('store_ratings').selectAll().where('user_id', '=', owner).execute()).toEqual([]);
    expect(await db.executor.selectFrom('store_installs').selectAll().where('owner_clerk_id', '=', owner).execute()).toEqual([]);
    const listing = await db.executor.selectFrom('store_listings').select(['rating_sum', 'rating_count']).where('id', '=', 'pub-live').executeTakeFirstOrThrow();
    expect(listing).toEqual({ rating_sum: 5, rating_count: 1 });
    const publisher = await db.executor.selectFrom('store_publishers').selectAll().where('id', '=', 'pub-owner').executeTakeFirstOrThrow();
    expect(publisher.owner_clerk_id).toBeNull();
    const statuses = await db.executor.selectFrom('store_listings').select(['id', 'status']).where('publisher_id', '=', 'pub-owner').orderBy('id').execute();
    expect(statuses).toEqual([{ id: 'owner-org', status: 'removed' }, { id: 'owner-public', status: 'live' }]);
  });
});

describe('platform store release lookup for update checks (Codex P1-11)', () => {
  const machine = { handle: 'lookup-computer', machineId: '4bad2c15-4f4a-4bfc-9815-e6f039965521', runtimeSlot: 'primary' };
  const platformSecret = 'release-lookup-test-secret'.repeat(2);
  function platform() {
    const hono = new Hono();
    // One read a minute per source: the public catalog's limit, shrunk so the test reaches it.
    hono.route('/api/store/v2', createStoreRoutes({ db, sourceKey: () => 'one-computer', ratePerMinute: 1 }));
    hono.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret }));
    const client = createStorePlatformClient({
      url: 'https://platform.example', machine: { ...machine, token: buildPlatformSyncVerificationToken(machine, platformSecret, 1) },
      fetchImpl: async (target, init) => hono.request(new Request(target, init)),
    });
    return { hono, client };
  }

  it('one machine-authenticated request answers for a batch of listings, with live public releases only', async () => {
    await insertUserMachine(db, { ...machine, clerkUserId: 'user_lookup', status: 'running', provisionedAt: new Date().toISOString() });
    const { hono, client } = platform();
    const installedListings = ['pub-live', 'org-live', 'link-live', 'draft-one', 'never-published', 'pub-live'];
    expect(await client.lookup!(installedListings)).toEqual([{ id: 'pub-live', version: '1.0.0', worksWith: [] }]);

    // The public catalog allows this source one read a minute; update checks are not catalog reads.
    expect((await client.listing('pub-live'))?.id).toBe('pub-live');
    await expect(client.listing('pub-live')).rejects.toMatchObject({ code: 'unavailable' });
    for (let check = 0; check < 3; check += 1) expect(await client.lookup!(installedListings)).toHaveLength(1);

    const lookup = (body: unknown, bearer?: string) => hono.request(`/internal/containers/${machine.handle}/store/listings/lookup`, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    });
    const token = buildPlatformSyncVerificationToken(machine, platformSecret, 1);
    expect((await lookup({ type: 'lookup', ids: ['pub-live'] })).status).toBe(403);
    expect((await lookup({ type: 'lookup', ids: ['pub-live'] }, 'forged')).status).toBe(403);
    // Bounded and validated at the boundary: at most 50 well-formed ids.
    const fifty = Array.from({ length: 50 }, (_, index) => `listing-${index}`);
    expect((await lookup({ type: 'lookup', ids: fifty }, token)).status).toBe(200);
    for (const body of [{ type: 'lookup', ids: [...fifty, 'one-more'] }, { type: 'lookup', ids: [] }, { type: 'lookup', ids: ['../etc'] }, { ids: ['pub-live'] }, { type: 'lookup', ids: ['pub-live'], extra: true }]) {
      const refused = await lookup(body, token);
      expect(refused.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(await refused.json()).toEqual({ error: 'invalid_request' });
    }
    expect((await lookup({ type: 'lookup', ids: ['x'.repeat(40 * 1024)] }, token)).status).toBe(413);
  });
});

describe('platform store permalinks (Codex P1-14)', () => {
  function platform() {
    const hono = app({ rate: 1000 });
    hono.route('/store', createStorePermalinkRoutes({ db, sourceKey: () => 'test', ratePerMinute: 1000 }));
    return hono;
  }

  it('two publishers using one slug get different links, and each link opens its own listing', async () => {
    await insertListing('aaaaaaaaaaaa:garden', { slug: 'garden', publisher: 'pub-garden-a' });
    await insertListing('bbbbbbbbbbbb:garden', { slug: 'garden', publisher: 'pub-garden-b' });
    const hono = platform();
    const first = StoreListingSchema.parse(await (await hono.request('/api/store/v2/listings/aaaaaaaaaaaa:garden')).json());
    const second = StoreListingSchema.parse(await (await hono.request('/api/store/v2/listings/bbbbbbbbbbbb:garden')).json());
    expect([first.slug, second.slug, first.creator.handle, second.creator.handle]).toEqual(['garden', 'garden', undefined, undefined]);
    expect(first.permalink).toBe('https://app.matrix-os.com/store/listing/aaaaaaaaaaaa:garden');
    expect(second.permalink).toBe('https://app.matrix-os.com/store/listing/bbbbbbbbbbbb:garden');
    // The same link in browse as in detail.
    const browsed = StoreCatalogPageSchema.parse(await (await hono.request('/api/store/v2/catalog?sort=new')).json()).items;
    expect(browsed.find(listing => listing.id === first.id)?.permalink).toBe(first.permalink);

    for (const listing of [first, second]) {
      const opened = await hono.request(new URL(listing.permalink!).pathname);
      expect(opened.status).toBe(302);
      expect(opened.headers.get('location')).toBe(`https://app.matrix-os.com/?store=${encodeURIComponent(listing.id)}`);
      // Sign-in and choosing a computer drop the query, so the validated id also rides in a
      // short-lived cookie on the app origin, which the shell reads once it is up (storeLinkListingId).
      const cookie = opened.headers.get('set-cookie') ?? '';
      expect(cookie.split(';').map(part => part.trim())).toEqual(expect.arrayContaining([`${STORE_LINK_COOKIE}=${encodeURIComponent(listing.id)}`, 'Max-Age=1800', 'Path=/', 'Secure', 'SameSite=Lax']));
      expect(cookie).not.toMatch(/httponly/i);
      expect(storeLinkListingId('', cookie.split(';')[0]!)).toBe(listing.id);
    }
  });

  it('a link to a listing that is not public, or to nothing, opens nothing', async () => {
    const hono = platform();
    for (const id of ['org-live', 'link-live', 'draft-one', 'never-published']) {
      const opened = await hono.request(`/store/listing/${id}`);
      expect(opened.status, id).toBe(404);
      expect(opened.headers.get('set-cookie')).toBeNull();
      expect(await opened.json()).toEqual({ error: 'not_found' });
    }
    expect((await hono.request('/store/listing/..%2Fetc')).status).toBe(400);
    const limited = new Hono();
    limited.route('/store', createStorePermalinkRoutes({ db, sourceKey: () => 'one-source', ratePerMinute: 1 }));
    expect((await limited.request('/store/listing/pub-live')).status).toBe(302);
    expect((await limited.request('/store/listing/pub-live')).status).toBe(429);
  });
});
