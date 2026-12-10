import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { KyselyPlugin } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STORE_INSTALL_SOURCES, StoreAnalyticsDaysSchema, StoreInstallRecordSchema, StoreInstallSourceSchema, StoreListingAnalyticsSchema, type StoreInstallSource } from '../../../packages/contracts/src/store/index.js';
import { insertUserMachine, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildPlatformSyncVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { getListingAnalytics } from '../../../packages/platform/src/store/listing-analytics.js';
import { recordStoreInstall } from '../../../packages/platform/src/store/ratings-repository.js';
import { createStoreMachineRoutes } from '../../../packages/platform/src/store/routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

let db: PlatformDB;
const AT = '2026-10-01T00:00:00.000Z';

async function listing(id: string, owner: string, firstParty = false) {
  await db.executor.insertInto('store_publishers').values({ id: `pub-${owner}`, owner_clerk_id: owner, display_name: 'Pat', kind: 'person', org_id: null, created_at: AT }).onConflict(oc => oc.column('id').doNothing()).execute();
  await db.executor.insertInto('store_listings').values({ id, publisher_id: `pub-${owner}`, slug: id.split(':')[1]!, name: 'Planner', tagline: 't', description: 'd', category: 'home-life', icon: '{"type":"system","slug":"app"}', accent: null, works_with: '[]', highlights: '[]', first_party: firstParty, visibility: 'public', status: 'live', live_version_id: `${id}@1`, org_id: null, link_token_hash: null, published_at: AT, created_at: AT, updated_at: AT }).execute();
  await db.executor.insertInto('store_listing_versions').values({ id: `${id}@1`, listing_id: id, version: '1.0.0', manifest: '{}', capabilities: '[]', state: 'live', submitted_at: AT, decided_at: AT, min_matrix_version: null, artifact_sha256: null, artifact_bytes: null, signature: null, signing_key_id: null, scrub_summary: null, release_notes: null }).execute();
}

async function installs(listingId: string, day: string, source: StoreInstallSource, count: number) {
  await db.executor.insertInto('store_install_events').values(Array.from({ length: count }, () => ({ id: randomUUID(), listing_id: listingId, version_id: null, source, day }))).execute();
}

beforeAll(async () => { ({ db } = await createTestPlatformDb()); }, 60_000);
afterAll(async () => { await destroyTestPlatformDb(db); });

// Codex r8 P2-2. Outcome: a publisher's report always adds up: no source is more than all installs.
// Fault: the total and the per-source counts were two reads. Installs that arrived between them
// were in the sources and not in the total, so "Search" could be 500% and the computer's gateway
// rejected the whole report (the publisher saw a load failure).
describe('listing analytics reads its installs once', () => {
  it('installs that arrive while the report is read cannot make a source larger than the total', async () => {
    await listing('pat:racing', 'user_pat');
    await installs('pat:racing', '2026-12-09', 'search', 1);
    // After the first read of the install events returns, four more Search installs arrive.
    let arrived = false;
    const reads = new Set<unknown>();
    const arriveAfterFirstRead: KyselyPlugin = {
      transformQuery(args) {
        if (JSON.stringify(args.node).includes('store_install_events')) reads.add(args.queryId);
        return args.node;
      },
      async transformResult(args) {
        if (!arrived && reads.has(args.queryId)) {
          arrived = true;
          await installs('pat:racing', '2026-12-09', 'search', 4);
        }
        return args.result;
      },
    };
    const racing: PlatformDB = { ...db, executor: db.executor.withPlugin(arriveAfterFirstRead) };
    const report = await getListingAnalytics(racing, { ownerId: 'user_pat', listingId: 'pat:racing', now: new Date('2026-12-09T12:00:00.000Z') });
    expect(arrived).toBe(true);
    expect(StoreListingAnalyticsSchema.safeParse(report).success).toBe(true);
    for (const source of report.sources) expect(source.share).toBeLessThanOrEqual(1);
    // One snapshot: what the report counted by source is what it counted in total.
    expect(report.installs.total).toBe(1);
    expect(report.sources).toEqual([{ label: 'Other', share: 1 }]);
    expect(report.daily.reduce((sum, d) => sum + d.installs, 0)).toBe(report.installs.total);
  });
});

// Codex r9 P2-3. Outcome: a publisher can never work out where one particular install came from.
// Fault: any window of 1 to 90 days could be asked for and a source was named once it had 5
// installs in that window. Two windows that differ by one day (8 days and 7 days, or the same 30
// days asked a day later) both stayed over 5, and subtracting them gave the source of the single
// install on the day they differ by. A source's count for today also grew as installs arrived.
describe('listing analytics cannot be compared to single out one install', () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** How many installs a report attributes to a source by name (0 when it is not named). */
  const named = (report: Awaited<ReturnType<typeof getListingAnalytics>>, label: string) =>
    Math.round((report.sources.find(s => s.label === label)?.share ?? 0) * report.installs.total);

  beforeAll(async () => {
    await listing('pat:quiet', 'user_pat');
    // Monday 16 to Sunday 22 November: six installs from Search.
    await installs('pat:quiet', '2026-11-17', 'search', 3);
    await installs('pat:quiet', '2026-11-19', 'search', 3);
    // Tuesday 24 November: one install, from Search. It is the one a publisher must not place.
    await installs('pat:quiet', '2026-11-24', 'search', 1);
    await installs('pat:quiet', '2026-11-26', 'category', 5);
  });

  it('only the 7, 30 and 90 day windows exist, so no window differs from another by a day of its own choosing', async () => {
    for (const days of [1, 6, 8, 29, 31, 89]) {
      await expect(getListingAnalytics(db, { ownerId: 'user_pat', listingId: 'pat:quiet', days, now: new Date('2026-11-30T12:00:00.000Z') }), String(days)).rejects.toMatchObject({ code: 'invalid_request' });
    }
    for (const days of ['1', '8', '29', '31', '89']) expect(StoreAnalyticsDaysSchema.safeParse(days).success, days).toBe(false);
    for (const days of ['7', '30', '90']) expect(StoreAnalyticsDaysSchema.parse(days)).toBe(Number(days));
  });

  it('a source is counted by name in whole finished weeks of 5 or more, whichever day and window the report is for', async () => {
    const seen = new Set<string>();
    for (let now = Date.parse('2026-11-30T12:00:00.000Z'); now <= Date.parse('2026-12-25T12:00:00.000Z'); now += DAY) {
      for (const days of [7, 30, 90]) {
        const report = await getListingAnalytics(db, { ownerId: 'user_pat', listingId: 'pat:quiet', days, now: new Date(now) });
        // Search is the week of the 16th (6) or nothing: the lone install of the 24th never moves it.
        expect([0, 6], `${new Date(now).toISOString()} ${days}`).toContain(named(report, 'Search'));
        expect([0, 5]).toContain(named(report, 'Category pages'));
        seen.add(`${named(report, 'Search')}/${named(report, 'Category pages')}`);
        // What is not named is still counted: the report adds up to its total.
        expect(Math.round(report.sources.reduce((sum, s) => sum + s.share, 0) * 1000) / 1000).toBe(report.installs.total === 0 ? 0 : 1);
      }
    }
    // Both weeks were named in some report (90 and 30 days), the older one left the 30 day
    // report whole, and a 7 day report never holds a finished week.
    expect([...seen].sort()).toEqual(['0/0', '0/5', '6/5']);
  });

  it('installs of a week that has not finished are Other, so a report asked twice in a day cannot place the install in between', async () => {
    await listing('pat:today', 'user_pat');
    await installs('pat:today', '2026-12-09', 'search', 5);
    const at = { ownerId: 'user_pat', listingId: 'pat:today', now: new Date('2026-12-09T12:00:00.000Z') };
    expect((await getListingAnalytics(db, at)).sources).toEqual([{ label: 'Other', share: 1 }]);
    await installs('pat:today', '2026-12-09', 'search', 1);
    const later = await getListingAnalytics(db, at);
    expect(later.installs.total).toBe(6);
    expect(later.sources).toEqual([{ label: 'Other', share: 1 }]);
    // Once the week is over it is reported whole.
    expect((await getListingAnalytics(db, { ...at, now: new Date('2026-12-14T00:00:01.000Z') })).sources).toEqual([{ label: 'Search', share: 1 }]);
  });
});

// Codex r8 P2-3 (platform side). Outcome: the chart can label each bar with the right day.
// Fault: nothing said what a "day" was, so a client formatted the date-only value in local time
// and an American publisher saw the previous date.
describe('listing analytics days are UTC calendar days', () => {
  it('an install is counted on the UTC date it was confirmed, and the window ends on today\'s UTC date', async () => {
    await listing('pat:late', 'user_pat', true);
    // 23:59 UTC on the 8th is the 9th in Auckland and the 8th in New York: it is the 8th here.
    expect(await recordStoreInstall(db, { listingId: 'pat:late', ownerId: 'user_a', machineId: 'm1', source: 'search', now: new Date('2026-12-08T23:59:59.000Z') })).toBe(true);
    expect(await recordStoreInstall(db, { listingId: 'pat:late', ownerId: 'user_b', machineId: 'm1', source: 'search', now: new Date('2026-12-09T00:00:00.000Z') })).toBe(true);
    const report = await getListingAnalytics(db, { ownerId: 'user_pat', listingId: 'pat:late', days: 7, now: new Date('2026-12-09T00:00:01.000Z') });
    expect(report.timeZone).toBe('UTC');
    expect(report.daily.slice(-3)).toEqual([
      { date: '2026-12-07', installs: 0 },
      { date: '2026-12-08', installs: 1 },
      { date: '2026-12-09', installs: 1 },
    ]);
  });
});

// Codex r8 P1-6 (platform side). Outcome: a publisher sees where installs came from.
// Fault: the report accepted only today's exact ids, so a computer on a newer or older release
// that named another source (or none) had its install refused instead of counted as Other.
describe('the install report carries where the install came from', () => {
  const secret = 'analytics-source-test-secret'.repeat(2);
  const machine = { handle: 'ana-computer', machineId: '6f1f8a52-0a8e-4e0c-9d5c-0f6f4f0f8b01', runtimeSlot: 'primary' };
  const hono = new Hono();
  const report = (body: unknown) => hono.request(`/internal/containers/${machine.handle}/store/installs`, {
    method: 'POST', headers: { authorization: `Bearer ${buildPlatformSyncVerificationToken(machine, secret, 1)}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const recorded = async (listingId: string) => (await db.executor.selectFrom('store_install_events').select('source').where('listing_id', '=', listingId).execute()).map(r => r.source);

  beforeAll(async () => {
    hono.route('/internal/containers/:handle/store', createStoreMachineRoutes({ db, platformSecret: secret }));
    await insertUserMachine(db, { ...machine, clerkUserId: 'user_ana', status: 'running', provisionedAt: new Date().toISOString() });
    for (const id of ['matrix:from-search', 'matrix:from-nowhere', 'matrix:from-billboard']) await listing(id, 'matrix', true);
  });

  it('names the six sources a computer may report, the ones the events table stores', () => {
    expect(StoreInstallSourceSchema.options).toEqual(['search', 'category', 'made_for_you', 'link', 'org', 'other']);
    expect(STORE_INSTALL_SOURCES).toEqual(StoreInstallSourceSchema.options);
  });

  it('records the source the computer names', async () => {
    const response = await report({ listingId: 'matrix:from-search', source: 'search' });
    expect(response.status).toBe(200);
    expect(await recorded('matrix:from-search')).toEqual(['search']);
  });

  it('counts an install with no source, or one it does not know, as Other', async () => {
    expect(StoreInstallRecordSchema.parse({ listingId: 'a', source: 'billboard' }).source).toBe('other');
    expect((await report({ listingId: 'matrix:from-nowhere' })).status).toBe(200);
    expect((await report({ listingId: 'matrix:from-billboard', source: 'billboard' })).status).toBe(200);
    expect(await recorded('matrix:from-nowhere')).toEqual(['other']);
    expect(await recorded('matrix:from-billboard')).toEqual(['other']);
    // Still a strict body: anything else in it is refused.
    expect((await report({ listingId: 'matrix:from-search', source: 'search', owner: 'user_x' })).status).toBe(400);
  });

  it('shows a source with enough installs by name, and folds the small ones into Other', async () => {
    await listing('pat:sourced', 'user_pat');
    // In a week that has finished (30 November to 6 December): see the r9 P2-3 suite above.
    await installs('pat:sourced', '2026-12-01', 'search', 6);
    await installs('pat:sourced', '2026-12-01', 'org', 5);
    await installs('pat:sourced', '2026-12-01', 'made_for_you', 4);
    await installs('pat:sourced', '2026-12-01', 'link', 1);
    const a = await getListingAnalytics(db, { ownerId: 'user_pat', listingId: 'pat:sourced', now: new Date('2026-12-09T12:00:00.000Z') });
    expect(a.sources).toEqual([
      { label: 'Search', share: 0.375 },
      { label: 'Your organization', share: 0.313 },
      { label: 'Other', share: 0.313 },
    ]);
  });
});
