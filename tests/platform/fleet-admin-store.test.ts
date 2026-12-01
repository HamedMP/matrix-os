import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createFleetAppContextVerifier } from '../../packages/platform/src/fleet-admin/app-context.js';
import { createFleetAdminOperatorRoutes } from '../../packages/platform/src/fleet-admin/operator-routes.js';
import {
  bootstrapFleetAppBuild,
  bootstrapFleetOwner,
  getActiveFleetGrant,
  getLiveFleetAppBuild,
  redactFleetAdminOwner,
} from '../../packages/platform/src/fleet-admin/store.js';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { createApp as createPlatformApp } from '../../packages/platform/src/main.js';
import { shutdownPlatformApp } from '../../packages/platform/src/shutdown-platform-app.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Spec 2731 §3, §5.3, §6 and §8.1 (ENG-623) against the real platform schema.
 * Faults detected: bootstrap creating a second owner or approving a second
 * build; a bootstrap without its audit record; the audit log editable or
 * deletable; account deletion leaving the customer's id in fleet records;
 * an app context accepted for an unapproved build, a non-owner build owner,
 * a foreign org, or with no shared-launch resolver; and operator routes
 * reachable without the platform credential or leaking errors.
 */

const OWNER = 'user_hamed1';
const OTHER = 'user_other1';
const APP = 'matrix-fleet-admin';
const BUILD = 'b'.repeat(64);
const NEXT_BUILD = 'c'.repeat(64);
const ORG = 'org_internal1';
const SECRET = 'p'.repeat(40);
const NOW = new Date('2026-12-01T10:00:00.000Z');

let db: PlatformDB;
beforeEach(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); });
afterEach(async () => { await destroyTestPlatformDb(db); });

describe('fleet admin bootstrap', () => {
  it('creates the first owner once, with its audit record in the same transaction', async () => {
    expect(await bootstrapFleetOwner(db, { clerkUserId: OWNER, now: NOW })).toBe('created');
    expect(await bootstrapFleetOwner(db, { clerkUserId: OTHER, now: NOW })).toBe('exists');
    expect((await getActiveFleetGrant(db, OWNER))?.role).toBe('owner');
    expect(await getActiveFleetGrant(db, OTHER)).toBeNull();
    const actions = await db.executor.selectFrom('fleet_admin_actions').selectAll().execute();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ type: 'staff.bootstrap_owner', status: 'succeeded', target_id: OWNER, actor_role: 'operator_bootstrap' });
    const events = await db.executor.selectFrom('fleet_admin_action_events').selectAll().execute();
    expect(events).toEqual([expect.objectContaining({ action_id: actions[0]!.action_id, status: 'succeeded' })]);
  });

  it('lets only one of many concurrent owner bootstraps win', async () => {
    const outcomes = await Promise.all(['user_a1', 'user_b1', 'user_c1', 'user_d1'].map((id) =>
      bootstrapFleetOwner(db, { clerkUserId: id, now: NOW })));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    const owners = await db.executor.selectFrom('fleet_admin_grants').select('clerk_user_id').where('role', '=', 'owner').execute();
    expect(owners).toHaveLength(1);
  });

  it('approves only the very first build', async () => {
    expect(await bootstrapFleetAppBuild(db, { ownerClerkUserId: OWNER, appId: APP, buildId: BUILD, now: NOW })).toBe('created');
    expect(await bootstrapFleetAppBuild(db, { ownerClerkUserId: OWNER, appId: APP, buildId: NEXT_BUILD, now: NOW })).toBe('exists');
    expect((await getLiveFleetAppBuild(db, { ownerClerkUserId: OWNER, appId: APP }))?.buildId).toBe(BUILD);
  });
});

describe('fleet admin audit log', () => {
  it('refuses updates and deletes of audit events', async () => {
    await bootstrapFleetOwner(db, { clerkUserId: OWNER, now: NOW });
    await expect(db.executor.updateTable('fleet_admin_action_events').set({ status: 'failed' }).execute())
      .rejects.toThrow(/append-only/);
    await expect(db.executor.deleteFrom('fleet_admin_action_events').execute()).rejects.toThrow(/append-only/);
    // A redaction that also rewrites history is refused too.
    await expect(db.executor.updateTable('fleet_admin_action_events')
      .set({ target_owner_clerk_user_id: null, target_id: 'redacted:x', redacted_at: NOW, status: 'failed' }).execute())
      .rejects.toThrow(/append-only/);
  });

  it('redacts a deleted customer from every fleet admin record and keeps the money trail', async () => {
    await bootstrapFleetOwner(db, { clerkUserId: OWNER, now: NOW });
    await bootstrapFleetAppBuild(db, { ownerClerkUserId: OWNER, appId: APP, buildId: BUILD, now: NOW });
    await db.executor.insertInto('fleet_admin_detail_views').values({
      actor_clerk_user_id: OTHER, machine_id: 'm_1', target_owner_clerk_user_id: OWNER, panel: 'stripe', at: NOW,
    }).execute();

    await db.transaction((trx) => redactFleetAdminOwner(trx, { clerkUserId: OWNER, now: NOW }));

    const serialized = JSON.stringify({
      actions: await db.executor.selectFrom('fleet_admin_actions').selectAll().execute(),
      events: await db.executor.selectFrom('fleet_admin_action_events').selectAll().execute(),
      views: await db.executor.selectFrom('fleet_admin_detail_views').selectAll().execute(),
    });
    expect(serialized).not.toContain(OWNER);
    const events = await db.executor.selectFrom('fleet_admin_action_events').selectAll().execute();
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.target_id.startsWith('redacted:') && event.status === 'succeeded')).toBe(true);
    expect(await getActiveFleetGrant(db, OWNER)).toBeNull();
    expect(await getLiveFleetAppBuild(db, { ownerClerkUserId: OWNER, appId: APP })).toBeNull();
  });

  it('runs the redaction as part of platform account deletion', async () => {
    await bootstrapFleetOwner(db, { clerkUserId: OWNER, now: NOW });
    await eraseOwnerPlatformData(db, OWNER);
    const rows = await sql<{ n: string }>`SELECT count(*)::text AS n FROM fleet_admin_action_events WHERE target_id = ${OWNER}`.execute(db.executor);
    expect(rows.rows[0]?.n).toBe('0');
  });
});

describe('fleet app context verifier', () => {
  beforeEach(async () => {
    await bootstrapFleetOwner(db, { clerkUserId: OWNER, now: NOW });
    await bootstrapFleetAppBuild(db, { ownerClerkUserId: OWNER, appId: APP, buildId: BUILD, now: NOW });
  });

  it('accepts only the approved build for the owner context', async () => {
    const verifier = createFleetAppContextVerifier({ db, internalOrganizationId: ORG });
    expect(await verifier.verify({ kind: 'owner', appId: APP, buildId: BUILD }, OWNER)).toBe('ok');
    expect(await verifier.verify({ kind: 'owner', appId: APP, buildId: NEXT_BUILD }, OWNER)).toBe('forbidden');
    // Another member's copy of the same app is not approved.
    expect(await verifier.verify({ kind: 'owner', appId: APP, buildId: BUILD }, OTHER)).toBe('forbidden');
  });

  it('refuses an approved build whose owner no longer holds the owner role', async () => {
    await db.executor.updateTable('fleet_admin_grants').set({ role: 'viewer' }).where('clerk_user_id', '=', OWNER).execute();
    const verifier = createFleetAppContextVerifier({ db, internalOrganizationId: ORG });
    expect(await verifier.verify({ kind: 'owner', appId: APP, buildId: BUILD }, OWNER)).toBe('forbidden');
  });

  it('verifies shared launches against the viewer, the internal org and the approved build', async () => {
    const shared = { kind: 'shared' as const, scopeId: '11111111-1111-4111-8111-111111111111', launchId: '22222222-2222-4222-8222-222222222222' };
    expect(await createFleetAppContextVerifier({ db, internalOrganizationId: ORG }).verify(shared, OTHER)).toBe('forbidden');
    const launch = { ownerId: OWNER, organizationId: ORG, appId: APP, buildId: BUILD };
    const resolver = async (input: { actorId: string }) => (input.actorId === OTHER ? launch : null);
    const verifier = createFleetAppContextVerifier({ db, internalOrganizationId: ORG, resolveSharedLaunch: resolver });
    expect(await verifier.verify(shared, OTHER)).toBe('ok');
    expect(await verifier.verify(shared, 'user_stranger1')).toBe('expired');
    const foreignOrg = createFleetAppContextVerifier({ db, internalOrganizationId: ORG, resolveSharedLaunch: async () => ({ ...launch, organizationId: 'org_other1' }) });
    expect(await foreignOrg.verify(shared, OTHER)).toBe('forbidden');
    const staleBuild = createFleetAppContextVerifier({ db, internalOrganizationId: ORG, resolveSharedLaunch: async () => ({ ...launch, buildId: NEXT_BUILD }) });
    expect(await staleBuild.verify(shared, OTHER)).toBe('forbidden');
  });
});

describe('fleet admin operator routes', () => {
  const auth = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' };

  it('requires the platform operator credential', async () => {
    const app = createFleetAdminOperatorRoutes({ db, operatorSecret: SECRET, logError: () => {} });
    const res = await app.request('/grants', { method: 'POST', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, body: JSON.stringify({ clerkUserId: OWNER }) });
    expect(res.status).toBe(401);
    expect(await getActiveFleetGrant(db, OWNER)).toBeNull();
  });

  it('bootstraps once and then answers conflict', async () => {
    const app = createFleetAdminOperatorRoutes({ db, operatorSecret: SECRET, now: () => NOW, logError: () => {} });
    const body = JSON.stringify({ clerkUserId: OWNER });
    expect((await app.request('/grants', { method: 'POST', headers: auth, body })).status).toBe(201);
    expect((await app.request('/grants', { method: 'POST', headers: auth, body })).status).toBe(409);
    const build = JSON.stringify({ ownerClerkUserId: OWNER, appId: APP, buildId: BUILD });
    expect((await app.request('/app-builds', { method: 'POST', headers: auth, body: build })).status).toBe(201);
  });

  it('rejects malformed and oversized bodies without echoing them', async () => {
    const app = createFleetAdminOperatorRoutes({ db, operatorSecret: SECRET, logError: () => {} });
    const bad = await app.request('/grants', { method: 'POST', headers: auth, body: JSON.stringify({ clerkUserId: 'robert; drop table' }) });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'invalid_request' });
    const big = await app.request('/grants', { method: 'POST', headers: auth, body: JSON.stringify({ clerkUserId: OWNER, pad: 'x'.repeat(5000) }) });
    expect(big.status).toBe(413);
  });

  it('is unavailable with a short operator secret', async () => {
    const app = createFleetAdminOperatorRoutes({ db, operatorSecret: 'short', logError: () => {} });
    expect((await app.request('/grants', { method: 'POST', headers: { authorization: 'Bearer short' } })).status).toBe(503);
  });
});

describe('fleet admin platform mounting', () => {
  it('serves admin paths on the platform, not a customer VPS, and fails closed without flags', async () => {
    const platformApp = createPlatformApp({
      db, orchestrator: {} as never, platformSecret: SECRET,
      env: { MATRIX_INTERNAL_CLERK_ORG_ID: ORG },
    });
    try {
      const unknown = await platformApp.request('https://app.matrix-os.com/api/admin/fleet/anything', { headers: { host: 'app.matrix-os.com' } });
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: 'not_found' });
      const sessionRes = await platformApp.request('https://app.matrix-os.com/api/admin/fleet/session', { headers: { host: 'app.matrix-os.com' } });
      expect(sessionRes.status).toBe(401);
      const created = await platformApp.request('/internal/fleet-admin/grants', {
        method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
        body: JSON.stringify({ clerkUserId: OWNER }),
      });
      expect(created.status).toBe(201);
    } finally { await shutdownPlatformApp(platformApp); }
  });
});
