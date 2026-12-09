import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { sql } from 'kysely';
import { StoreSearchPageSchema } from '../../../packages/contracts/src/store/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { createStoreRoutes } from '../../../packages/platform/src/store/routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const NOW = '2026-12-07T00:00:00.000Z';
const app = () => { const h = new Hono(); h.route('/api/store/v2', createStoreRoutes({ db, sourceKey: () => 't', ratePerMinute: 10_000 })); return h; };

beforeAll(async () => {
  ({ db } = await createTestPlatformDb());
  await db.executor.insertInto('store_publishers').values({ id: 'p', owner_clerk_id: null, display_name: 'Sam', kind: 'person', org_id: null, created_at: NOW }).execute();
  // 10k live public listings; every 50th works with Stripe and mentions invoices.
  await sql`INSERT INTO store_listings (id, publisher_id, slug, name, tagline, description, category, icon, works_with, works_with_names, highlights, visibility, status, live_version_id, install_count, published_at, created_at, updated_at)
    SELECT 'l' || g, 'p', 'app-' || g, CASE WHEN g % 50 = 0 THEN 'Invoice ' || g ELSE 'Planner ' || g END, 'Tagline ' || g, 'Description number ' || g, 'money',
      '{"type":"system","slug":"folio"}'::jsonb,
      CASE WHEN g % 50 = 0 THEN '[{"id":"stripe","name":"Stripe","optional":false,"actions":[]}]'::jsonb ELSE '[]'::jsonb END,
      CASE WHEN g % 50 = 0 THEN 'Stripe' ELSE '' END, '[]'::jsonb, 'public', 'live', 'l' || g || '@1', g, ${NOW}, ${NOW}, ${NOW}
    FROM generate_series(1, 10000) g`.execute(db.executor);
  await sql`INSERT INTO store_listing_versions (id, listing_id, version, manifest, capabilities, state, submitted_at)
    SELECT 'l' || g || '@1', 'l' || g, '1.0.0', '{}'::jsonb, '[]'::jsonb, 'live', ${NOW} FROM generate_series(1, 10000) g`.execute(db.executor);
  await sql`ANALYZE store_listings`.execute(db.executor);
}, 120_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

describe('platform store search (R-BR-6, R-BR-7)', () => {
  it('the search predicate is served by the GIN index over 10k listings (no index means a seq scan only)', async () => {
    // PGlite's cost model favours a seq scan on a table this small; with seq scans priced out, the
    // planner must still find an index for the tsquery predicate. Real-Postgres latency is the e2e perf lane.
    const plan = await db.transaction(async trx => {
      await sql`SET LOCAL enable_seqscan = off`.execute(trx.executor);
      return sql<{ 'QUERY PLAN': string }>`EXPLAIN SELECT id FROM store_listings WHERE search @@ to_tsquery('simple', 'invoice:*')`.execute(trx.executor);
    });
    expect(plan.rows.map(r => r['QUERY PLAN']).join('\n')).toContain('idx_store_listings_search');
  });

  it('pages with an opaque signed cursor, 24 per page, and stops after 10 pages', async () => {
    let cursor: string | null = null;
    let pages = 0;
    const seen = new Set<string>();
    do {
      const res = await app().request(`/api/store/v2/search?q=planner${cursor ? `&cursor=${cursor}` : ''}`);
      const page = StoreSearchPageSchema.parse(await res.json());
      expect(page.items.length).toBeLessThanOrEqual(24);
      for (const item of page.items) { expect(seen.has(item.listing.id)).toBe(false); seen.add(item.listing.id); }
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 20);
    expect(pages).toBe(10);
    expect(seen.size).toBe(240);
  });

  it('a tampered cursor, or one reused for a different query, is invalid_request', async () => {
    const first = StoreSearchPageSchema.parse(await (await app().request('/api/store/v2/search?q=planner')).json());
    const cursor = first.nextCursor!;
    const tampered = cursor.replace(/^./, c => (c === 'a' ? 'b' : 'a'));
    expect((await app().request(`/api/store/v2/search?q=planner&cursor=${tampered}`)).status).toBe(400);
    expect((await app().request(`/api/store/v2/search?q=invoice&cursor=${cursor}`)).status).toBe(400);
  });

  it('filters by works-with and reports matched fields; tsquery syntax in q is inert', async () => {
    const page = StoreSearchPageSchema.parse(await (await app().request('/api/store/v2/search?q=invoice&worksWith=stripe')).json());
    expect(page.items.length).toBe(24);
    expect(page.items.every(i => i.listing.worksWith.some(s => s.id === 'stripe') && i.matched.includes('name'))).toBe(true);
    expect((await app().request(`/api/store/v2/search?q=${encodeURIComponent("invoice & !planner | ')")}`)).status).toBe(200);
    expect((await app().request(`/api/store/v2/search?q=${'a'.repeat(101)}`)).status).toBe(400);
  });

  /**
   * Outcome: "Works with Google Drive" lists every public app that works with Google Drive, most
   * installed first, across pages. Fault (Codex r6 P1-3, round 7): search needed text, the chip
   * sent the service's label, and a listing that names the integration "Drive" was excluded.
   */
  it('a works-with filter with no text matches every listing with that service, paged by installs', async () => {
    await sql`INSERT INTO store_listings (id, publisher_id, slug, name, tagline, description, category, icon, works_with, works_with_names, highlights, visibility, status, live_version_id, install_count, published_at, created_at, updated_at)
      VALUES ('drive1', 'p', 'backup', 'Backup', 'Keeps copies', 'Copies files', 'work', '{"type":"system","slug":"folio"}'::jsonb,
        '[{"id":"google_drive","name":"Drive","optional":false,"actions":[]}]'::jsonb, 'Drive', '[]'::jsonb, 'public', 'live', 'drive1@1', 7, ${NOW}, ${NOW}, ${NOW})`.execute(db.executor);
    await sql`INSERT INTO store_listing_versions (id, listing_id, version, manifest, capabilities, state, submitted_at)
      VALUES ('drive1@1', 'drive1', '1.0.0', '{}'::jsonb, '[]'::jsonb, 'live', ${NOW})`.execute(db.executor);
    const read = async (qs: string) => StoreSearchPageSchema.parse(await (await app().request(`/api/store/v2/search?${qs}`)).json());

    // The label as text is what excluded it.
    expect((await read('q=Google%20Drive&worksWith=google_drive')).items).toEqual([]);
    const drive = await read('worksWith=google_drive');
    expect(drive.items.map(i => i.listing.id)).toEqual(['drive1']);
    expect(drive).toMatchObject({ match: 'all', nextCursor: null });
    expect(drive.items[0]!.matched).toEqual(['integrations']);
    // Empty text beside the filter, and any mode, are the same search.
    expect((await read('q=&worksWith=google_drive&match=any')).items.map(i => i.listing.id)).toEqual(['drive1']);

    // 200 listings work with Stripe: nine pages, none repeated, most installed first.
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await read(`worksWith=stripe${cursor ? `&cursor=${cursor}` : ''}`);
      expect(page.items.length).toBeLessThanOrEqual(24);
      expect(page.items.every(i => i.listing.worksWith.some(s => s.id === 'stripe'))).toBe(true);
      seen.push(...page.items.map(i => i.listing.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 20);
    expect(pages).toBe(9);
    expect(seen).toEqual(Array.from({ length: 200 }, (_, i) => `l${10000 - i * 50}`));
    // A category alone is a search too; nothing at all is not.
    expect((await read('category=work')).items.map(i => i.listing.id)).toEqual(['drive1']);
    expect((await app().request('/api/store/v2/search')).status).toBe(400);
    expect((await app().request('/api/store/v2/search?q=')).status).toBe(400);
    expect((await app().request(`/api/store/v2/search?q=${encodeURIComponent('!!')}`)).status).toBe(400);
  });
});
