import { randomUUID } from 'node:crypto';
import type { Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { migrateAppActivity } from '../../packages/platform/src/app-activity/schema.js';
import { createSiteViewRecorder, PUBLIC_UNIQUE_DAILY_CAP, recordOrganizationOpenInLaunch, REFERRER_HOSTS_DAILY_CAP }
  from '../../packages/platform/src/app-activity/recorder.js';
import { migrateSites } from '../../packages/platform/src/sites/migration.js';
import { createRealPlatformCollaborationTestDatabase } from './collaboration-test-support.js';

// Independent pooled connections race on the same daily row; PGlite has a single session and cannot.
describe.skipIf(!process.env.MATRIX_TEST_POSTGRES_URL)('shared-app activity under concurrent PostgreSQL writers', () => {
  const ownerId = 'user_concurrent_owner';
  const at = new Date('2026-11-27T10:00:00.000Z');

  async function setup() {
    const fixture = await createRealPlatformCollaborationTestDatabase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fixture.collaborationDb as unknown as Kysely<any>;
    await migrateSites(db);
    await migrateAppActivity(db);
    const siteId = randomUUID();
    await db.insertInto('public_sites').values({ id: siteId, owner_id: ownerId, machine_id: 'race-machine', app_slug: 'race',
      title: 'Race', description: '', slug: null, revision: 1, status: 'published', active_version: null,
      created_at: at.toISOString() }).execute();
    return { fixture, db, siteId };
  }

  it('counts every concurrent member open exactly once', async () => {
    const { fixture, db } = await setup();
    try {
      await Promise.all(Array.from({ length: 24 }, (_, index) => db.transaction().execute((trx) =>
        recordOrganizationOpenInLaunch(trx, { ownerId, runtimeId: 'vps:race-machine', appSlug: 'race', organizationId: 'org_race',
          viewerId: `user_member_${index % 3}`, at }))));
      const daily = await db.selectFrom('app_share_activity_daily').select('opens').executeTakeFirstOrThrow();
      expect(Number(daily.opens)).toBe(24);
      const viewers = await db.selectFrom('app_share_viewer_stats').select('opens').execute();
      expect(viewers.map((row) => Number(row.opens))).toEqual([8, 8, 8]);
    } finally {
      await fixture.destroy();
    }
  });

  it('never admits more unique visitors or referrer hosts than the daily caps', async () => {
    const { fixture, db, siteId } = await setup();
    try {
      await db.insertInto('app_share_activity_daily').values({ owner_id: ownerId, app_ref: 'vps:race-machine/race',
        day: '2026-11-27', source: 'public', opens: 0, unique_visitors: PUBLIC_UNIQUE_DAILY_CAP - 2 }).execute();
      await db.insertInto('app_share_referrer_daily').values(Array.from({ length: REFERRER_HOSTS_DAILY_CAP - 2 }, (_, index) => ({
        owner_id: ownerId, app_ref: 'vps:race-machine/race', day: '2026-11-27', referrer_host: `seed-${index}.example`, views: 1,
      }))).execute();
      const recorder = createSiteViewRecorder({ db, now: () => at, maxInFlight: 64 });
      const outcomes = await Promise.all(Array.from({ length: 16 }, (_, index) => recorder.recordNow({
        siteId, userAgent: 'Mozilla/5.0 Safari/605.1.15',
        viewer: { kind: 'public', clientIp: `192.0.2.${index}`, referrer: `https://race-${index}.example.org` },
      })));
      expect(outcomes.every((outcome) => outcome === 'recorded')).toBe(true);
      const daily = await db.selectFrom('app_share_activity_daily').selectAll().executeTakeFirstOrThrow();
      expect(Number(daily.opens)).toBe(16);
      expect(Number(daily.unique_visitors)).toBe(PUBLIC_UNIQUE_DAILY_CAP);
      expect(daily.unique_capped).toBe(true);
      expect(await db.selectFrom('app_share_unique_daily').select('visitor_hash').execute()).toHaveLength(2);
      const hosts = await db.selectFrom('app_share_referrer_daily').select(['referrer_host', 'views']).execute();
      expect(hosts.filter((row) => row.referrer_host.startsWith('race-'))).toHaveLength(2);
      expect(Number(hosts.find((row) => row.referrer_host === 'Other')?.views)).toBe(14);
    } finally {
      await fixture.destroy();
    }
  });
});
