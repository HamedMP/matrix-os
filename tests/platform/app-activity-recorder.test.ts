import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createSiteViewRecorder, PUBLIC_UNIQUE_DAILY_CAP, recordOrganizationOpenInLaunch, REFERRER_HOSTS_DAILY_CAP }
  from '../../packages/platform/src/app-activity/recorder.js';
import { sweepAppActivity } from '../../packages/platform/src/app-activity/retention.js';
import { visitorHash } from '../../packages/platform/src/app-activity/signals.js';
import { acceptSiteEmailInvitation, revokeSiteEmailInvitation } from '../../packages/platform/src/sites/email-invitations.js';
import { recordSiteRecipientLifecycle } from '../../packages/platform/src/sites/account-lifecycle.js';
import { bootstrapPlatformOrganizationDatabase, type OrganizationPlatformDatabase } from '../../packages/platform/src/organizations/database.js';
import { PlatformOrganizationRepository } from '../../packages/platform/src/organizations/repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

const ownerId = 'user_activity_owner';
const machineId = 'activity-owner-machine';
const appRef = `vps:${machineId}/launch`;
const secret = 'app-activity-test-secret-that-is-long-enough';
const browser = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15';
let db: PlatformDB;
let clock: Date;

const counts = async (table: 'app_share_activity_daily' | 'app_share_viewer_stats' | 'app_share_referrer_daily') =>
  (await db.executor.selectFrom(table).selectAll().execute() as Record<string, unknown>[])
    .map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) =>
      [key, ['opens', 'views', 'unique_visitors'].includes(key) ? Number(value) : value])));

async function seedSite(accessMode: 'public' | 'private_email' = 'public') {
  const siteId = randomUUID();
  await db.executor.deleteFrom('public_sites').execute();
  await db.executor.insertInto('public_sites').values({ id: siteId, owner_id: ownerId, machine_id: machineId,
    app_slug: 'launch', title: 'Launch', description: '', slug: null, revision: 1, status: 'published',
    access_mode: accessMode, active_version: null, created_at: new Date().toISOString() }).execute();
  return siteId;
}

beforeAll(async () => {
  db = (await createTestPlatformDb()).db;
  await insertUserMachine(db, { machineId, clerkUserId: ownerId, handle: 'activity-owner', status: 'running', provisionedAt: new Date().toISOString() });
});
beforeEach(async () => {
  clock = new Date('2026-11-27T10:00:00.000Z');
  for (const table of ['app_share_activity_daily', 'app_share_viewer_stats', 'app_share_unique_daily',
    'app_share_referrer_daily', 'app_share_visitor_salts'] as const) await db.executor.deleteFrom(table).execute();
});
afterAll(async () => destroyTestPlatformDb(db));

describe('organization opens inside the launch transaction', () => {
  const open = { ownerId, runtimeId: `vps:${machineId}`, appSlug: 'launch', organizationId: 'org_team', viewerId: 'user_member' };

  it('drops the counted open when the launch transaction rolls back', async () => {
    await expect(db.kysely.transaction().execute(async (trx) => {
      await recordOrganizationOpenInLaunch(trx, { ...open, at: clock });
      expect(await trx.selectFrom('app_share_viewer_stats').select('viewer_id').execute()).toHaveLength(1);
      throw new Error('launch insert failed');
    })).rejects.toThrow('launch insert failed');
    expect(await counts('app_share_activity_daily')).toEqual([]);
    expect(await counts('app_share_viewer_stats')).toEqual([]);
  });

  it('never fails the launch when the stats write fails, and ignores the owner opening their own share', async () => {
    const committed = await db.kysely.transaction().execute(async (trx) => {
      await recordOrganizationOpenInLaunch(trx, { ...open, runtimeId: '-invalid runtime', at: clock });
      await recordOrganizationOpenInLaunch(trx, { ...open, viewerId: ownerId, at: clock });
      const after = await sql<{ ok: number }>`SELECT 1 AS ok`.execute(trx);
      return after.rows[0]?.ok;
    });
    expect(committed).toBe(1);
    expect(await counts('app_share_activity_daily')).toEqual([]);
  });

  it('ends a member\'s per-person rows with their organization membership and keeps the daily totals', async () => {
    const orgDb = db.kysely as unknown as Kysely<OrganizationPlatformDatabase>;
    await bootstrapPlatformOrganizationDatabase(orgDb);
    const organizations = new PlatformOrganizationRepository(orgDb);
    await organizations.applyOrganization({ organizationId: 'org_team', name: 'Team', slug: 'team', aiSubmission: 'owner_only', sourceUpdatedAt: new Date(1) });
    for (const [index, actorId] of ['user_member', 'user_stays'].entries()) {
      await organizations.applyMembership({ organizationId: 'org_team', membershipId: `m${index}`, actorId, role: 'org:member', sourceUpdatedAt: new Date(1), state: 'active' });
      await db.kysely.transaction().execute((trx) => recordOrganizationOpenInLaunch(trx, { ...open, viewerId: actorId, at: clock }));
    }
    await organizations.applyMembership({ organizationId: 'org_team', membershipId: 'm0', actorId: 'user_member', role: 'org:member', sourceUpdatedAt: new Date(2), state: 'removed' });
    expect((await counts('app_share_viewer_stats')).map((row) => row.viewer_id)).toEqual(['user_stays']);
    expect(await counts('app_share_activity_daily')).toMatchObject([{ source: 'org', opens: 2 }]);
  });
});

describe('Matrix.page views', () => {
  it('counts repeat views from one visitor once per day, rotates the salt daily and never stores the IP or agent', async () => {
    const siteId = await seedSite();
    const recorder = createSiteViewRecorder({ db: db.kysely, now: () => clock });
    const view = { siteId, userAgent: browser, viewer: { kind: 'public' as const, clientIp: '203.0.113.77', referrer: 'https://news.example.com' } };
    for (let index = 0; index < 3; index++) expect(await recorder.recordNow(view)).toBe('recorded');
    expect(await counts('app_share_activity_daily')).toMatchObject([{ owner_id: ownerId, app_ref: appRef, source: 'public', opens: 3, unique_visitors: 1 }]);

    clock = new Date('2026-11-28T09:00:00.000Z');
    expect(await recorder.recordNow(view)).toBe('recorded');
    const hashes = await db.executor.selectFrom('app_share_unique_daily').select('visitor_hash').execute();
    expect(new Set(hashes.map((row) => row.visitor_hash)).size).toBe(2);
    const stored = JSON.stringify(await Promise.all(['app_share_activity_daily', 'app_share_unique_daily', 'app_share_referrer_daily']
      .map((table) => sql`SELECT * FROM ${sql.table(table)}`.execute(db.kysely).then((result) => result.rows))));
    expect(stored).not.toContain('203.0.113.77');
    expect(stored).not.toContain('Safari');

    await sweepAppActivity(db.kysely, clock);
    expect(await db.executor.selectFrom('app_share_visitor_salts').select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day')).execute())
      .toEqual([{ day: '2026-11-28' }]);
  });

  it('skips known bots and records nothing for them', async () => {
    const siteId = await seedSite();
    const recorder = createSiteViewRecorder({ db: db.kysely, now: () => clock });
    expect(await recorder.recordNow({ siteId, userAgent: 'Googlebot/2.1 (+http://www.google.com/bot.html)',
      viewer: { kind: 'public', clientIp: '198.51.100.1', referrer: undefined } })).toBe('bot');
    expect(await counts('app_share_activity_daily')).toEqual([]);
  });

  it('stops admitting new visitors at the daily cap and marks the count as capped, but not for a known visitor', async () => {
    const siteId = await seedSite();
    const recorder = createSiteViewRecorder({ db: db.kysely, now: () => clock });
    const known = { siteId, userAgent: browser, viewer: { kind: 'public' as const, clientIp: '192.0.2.1', referrer: undefined } };
    await recorder.recordNow(known);
    await db.executor.updateTable('app_share_activity_daily').set({ unique_visitors: PUBLIC_UNIQUE_DAILY_CAP }).execute();
    await recorder.recordNow(known);
    expect(await counts('app_share_activity_daily')).toMatchObject([{ opens: 2, unique_visitors: PUBLIC_UNIQUE_DAILY_CAP, unique_capped: false }]);
    await recorder.recordNow({ ...known, viewer: { ...known.viewer, clientIp: '192.0.2.2' } });
    expect(await counts('app_share_activity_daily')).toMatchObject([{ opens: 3, unique_visitors: PUBLIC_UNIQUE_DAILY_CAP, unique_capped: true }]);
    expect(await db.executor.selectFrom('app_share_unique_daily').select('visitor_hash').execute()).toHaveLength(1);
  });

  it('stores referrer hosts only, buckets missing ones as Direct and hosts past the daily cap as Other', async () => {
    const siteId = await seedSite();
    const recorder = createSiteViewRecorder({ db: db.kysely, now: () => clock });
    const view = (referrer: string | undefined) => recorder.recordNow({ siteId, userAgent: browser,
      viewer: { kind: 'public', clientIp: '192.0.2.9', referrer } });
    await view('https://News.Example.com');
    await view(undefined);
    await view('https://matrix.page');
    await db.executor.insertInto('app_share_referrer_daily').values(Array.from({ length: REFERRER_HOSTS_DAILY_CAP - 1 }, (_, index) => ({
      owner_id: ownerId, app_ref: appRef, day: '2026-11-27', referrer_host: `seed-${index}.example`, views: 1,
    }))).execute();
    await view('https://late.example.org');
    await view('https://news.example.com');
    const hosts = new Map((await counts('app_share_referrer_daily')).map((row) => [row.referrer_host, row.views]));
    expect(hosts.get('news.example.com')).toBe(2);
    expect(hosts.get('Direct')).toBe(2);
    expect(hosts.get('Other')).toBe(1);
    expect(hosts.has('late.example.org')).toBe(false);
    expect(hosts.size).toBe(REFERRER_HOSTS_DAILY_CAP + 2);
  });

  it('drops views beyond the in-flight bound instead of queueing them', async () => {
    const siteId = await seedSite();
    const recorder = createSiteViewRecorder({ db: db.kysely, now: () => clock, maxInFlight: 1 });
    const view = { siteId, userAgent: browser, viewer: { kind: 'public' as const, clientIp: '192.0.2.3', referrer: undefined } };
    const outcomes = await Promise.all([recorder.recordNow(view), recorder.recordNow(view)]);
    expect(outcomes.sort()).toEqual(['dropped', 'recorded']);
  });

  it('records an invited viewer by grant identity and removes the row when the invitation is revoked', async () => {
    const siteId = await seedSite('private_email');
    const invitationId = randomUUID();
    const issuedAt = new Date();
    await db.executor.insertInto('public_site_email_invitations').values({ id: invitationId, site_id: siteId,
      normalized_email: 'guest@example.com', display_email: 'Guest@example.com', generation: '1', state: 'pending',
      delivery_state: 'sent', invited_by_clerk_user_id: ownerId, accepted_clerk_user_id: null, created_at: issuedAt,
      issued_at: issuedAt, expires_at: new Date(issuedAt.getTime() + 86_400_000), accepted_at: null, revoked_at: null,
      state_reason: null, updated_at: issuedAt, revision: '0' }).execute();
    await acceptSiteEmailInvitation({ db, siteId, secret,
      identity: { clerkUserId: 'user_guest', clerkSessionId: 'sess_guest', verifiedEmails: ['guest@example.com'] } });
    const recorder = createSiteViewRecorder({ db: db.kysely, now: () => clock });
    await recorder.recordNow({ siteId, userAgent: browser, viewer: { kind: 'invited', viewerId: 'user_guest' } });
    await recorder.recordNow({ siteId, userAgent: browser, viewer: { kind: 'invited', viewerId: 'user_guest' } });
    expect(await counts('app_share_viewer_stats')).toMatchObject([{ source: 'invited', viewer_id: 'user_guest', opens: 2, organization_id: null }]);

    const invitation = await db.executor.selectFrom('public_site_email_invitations').select('revision').where('id', '=', invitationId).executeTakeFirstOrThrow();
    const site = await db.executor.selectFrom('public_sites').select('revision').where('id', '=', siteId).executeTakeFirstOrThrow();
    await revokeSiteEmailInvitation(db, { ownerId, machineId, appSlug: 'launch' }, invitationId,
      { baseRevision: site.revision, invitationRevision: Number(invitation.revision) });
    expect(await counts('app_share_viewer_stats')).toEqual([]);
    expect(await counts('app_share_activity_daily')).toMatchObject([{ source: 'invited', opens: 2 }]);
  });

  it('removes an invited viewer\'s row when their account becomes inactive', async () => {
    const siteId = await seedSite('private_email');
    const invitationId = randomUUID();
    const issuedAt = new Date();
    await db.executor.insertInto('public_site_email_invitations').values({ id: invitationId, site_id: siteId,
      normalized_email: 'leaver@example.com', display_email: 'leaver@example.com', generation: '1', state: 'pending',
      delivery_state: 'sent', invited_by_clerk_user_id: ownerId, accepted_clerk_user_id: null, created_at: issuedAt,
      issued_at: issuedAt, expires_at: new Date(issuedAt.getTime() + 86_400_000), accepted_at: null, revoked_at: null,
      state_reason: null, updated_at: issuedAt, revision: '0' }).execute();
    await acceptSiteEmailInvitation({ db, siteId, secret,
      identity: { clerkUserId: 'user_leaver', clerkSessionId: 'sess_leaver', verifiedEmails: ['leaver@example.com'] } });
    await createSiteViewRecorder({ db: db.kysely, now: () => clock })
      .recordNow({ siteId, userAgent: browser, viewer: { kind: 'invited', viewerId: 'user_leaver' } });
    await recordSiteRecipientLifecycle(db, { userId: 'user_leaver', state: 'inactive', eventId: 'evt_leaver',
      eventAt: new Date(), secret });
    expect(await counts('app_share_viewer_stats')).toEqual([]);
  });
});

describe('retention', () => {
  it('deletes daily rows older than 400 days and keeps the rest', async () => {
    const rows = ['2025-10-22', '2025-10-23', '2026-11-27'].map((day) => ({ owner_id: ownerId, app_ref: appRef, day, source: 'public' as const, opens: 1 }));
    await db.executor.insertInto('app_share_activity_daily').values(rows).execute();
    await db.executor.insertInto('app_share_referrer_daily').values(rows.map(({ source: _, opens: __, ...row }) => ({ ...row, referrer_host: 'Direct', views: 1 }))).execute();
    await sweepAppActivity(db.kysely, clock);
    const days = (table: 'app_share_activity_daily' | 'app_share_referrer_daily') => db.executor.selectFrom(table)
      .select(sql<string>`to_char(day, 'YYYY-MM-DD')`.as('day')).orderBy('day').execute();
    expect(await days('app_share_activity_daily')).toEqual([{ day: '2025-10-23' }, { day: '2026-11-27' }]);
    expect(await days('app_share_referrer_daily')).toEqual([{ day: '2025-10-23' }, { day: '2026-11-27' }]);
  });
});

describe('visitor hash', () => {
  it('is the stored hash of the day salt, site, IP and agent', async () => {
    const siteId = await seedSite();
    await createSiteViewRecorder({ db: db.kysely, now: () => clock })
      .recordNow({ siteId, userAgent: browser, viewer: { kind: 'public', clientIp: '192.0.2.44', referrer: undefined } });
    const salt = await db.executor.selectFrom('app_share_visitor_salts').select('salt').executeTakeFirstOrThrow();
    expect(await db.executor.selectFrom('app_share_unique_daily').select('visitor_hash').executeTakeFirstOrThrow())
      .toEqual({ visitor_hash: visitorHash(Buffer.from(salt.salt), siteId, '192.0.2.44', browser) });
  });
});
