import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { insertUserMachine, upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import {
  addFreeTierInvite,
  countFreeOwners,
  createFreeTierOperatorRoutes,
  FREE_ADMISSION_ABANDONED_AFTER_MS,
  getFreeTierInvite,
  readFreeTierCapacity,
  redeemFreeTierInvite,
  removeFreeTierInvite,
} from '../../packages/platform/src/free-tier/invites.js';
import { loadFreeTierConfig } from '../../packages/platform/src/free-tier/config.js';
import { createFreeTierRuntime } from '../../packages/platform/src/free-tier/provision-free-runtime.js';
import { inviteNext } from '../../packages/platform/src/growth/holds-repository.js';
import { joinWaitlist } from '../../packages/platform/src/growth/waitlist-repository.js';
import { ensureFreeRegion } from '../../packages/platform/src/growth/regions-repository.js';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { createApp as createPlatformApp } from '../../packages/platform/src/main.js';
import { shutdownPlatformApp } from '../../packages/platform/src/shutdown-platform-app.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

const SECRET = 'p'.repeat(40);
const OWNER = 'user_invited1';

/**
 * Free-tier configuration, invites, and operator administration (spec 2691,
 * ENG-520; ported from PR #3414). Faults detected: the free tier turning on
 * without an explicit flag, an invite redeemed twice, a consumed invite
 * deleted, and operator routes reachable without the platform credential or
 * leaking database errors.
 */

describe('free tier configuration', () => {
  it('is disabled unless explicitly enabled', () => {
    expect(loadFreeTierConfig({})).toEqual({ ok: false, reason: 'disabled' });
    for (const value of ['0', 'false', 'no', '']) {
      expect(loadFreeTierConfig({ MATRIX_FREE_TIER_ENABLED: value, MATRIX_FREE_TIER_MAX_RUNTIMES: '5' }))
        .toEqual({ ok: false, reason: 'disabled' });
    }
    expect(loadFreeTierConfig({ MATRIX_FREE_TIER_ENABLED: '1', MATRIX_FREE_TIER_MAX_RUNTIMES: '5' }).ok).toBe(true);
    // Only the MATRIX_FREE_TIER_* names count; an unprefixed flag does nothing.
    expect(loadFreeTierConfig({ FREE_TIER_ENABLED: '1', MATRIX_FREE_TIER_MAX_RUNTIMES: '5' })).toEqual({ ok: false, reason: 'disabled' });
  });

  it('requires a positive runtime ceiling and defaults to invite-only', () => {
    expect(loadFreeTierConfig({ MATRIX_FREE_TIER_ENABLED: 'true' }))
      .toEqual({ ok: false, reason: 'incomplete', invalid: ['MATRIX_FREE_TIER_MAX_RUNTIMES'] });
    expect(loadFreeTierConfig({ MATRIX_FREE_TIER_ENABLED: 'true', MATRIX_FREE_TIER_MAX_RUNTIMES: '0' }).ok).toBe(false);
    expect(loadFreeTierConfig({ MATRIX_FREE_TIER_ENABLED: 'true', MATRIX_FREE_TIER_MAX_RUNTIMES: '250' }))
      .toEqual({ ok: true, config: { maxRuntimes: 250, inviteRequired: true } });
  });

  it('opens signup only on an explicit false', () => {
    const open = loadFreeTierConfig({
      MATRIX_FREE_TIER_ENABLED: 'true', MATRIX_FREE_TIER_MAX_RUNTIMES: '5', MATRIX_FREE_TIER_INVITE_REQUIRED: 'false',
    });
    expect(open).toEqual({ ok: true, config: { maxRuntimes: 5, inviteRequired: false } });
    expect(loadFreeTierConfig({
      MATRIX_FREE_TIER_ENABLED: 'true', MATRIX_FREE_TIER_MAX_RUNTIMES: '5', MATRIX_FREE_TIER_INVITE_REQUIRED: 'no',
    })).toEqual({ ok: false, reason: 'incomplete', invalid: ['MATRIX_FREE_TIER_INVITE_REQUIRED'] });
  });

  it('reads an optional positive daily funded spend ceiling (ENG-520 P7)', () => {
    const base = { MATRIX_FREE_TIER_ENABLED: 'true', MATRIX_FREE_TIER_MAX_RUNTIMES: '5' };
    expect(loadFreeTierConfig({ ...base, MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD: '25000000' }))
      .toEqual({ ok: true, config: { maxRuntimes: 5, inviteRequired: true, dailyFundedSpendMicrousd: 25_000_000 } });
    expect(loadFreeTierConfig({ ...base, MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD: '0' }))
      .toEqual({ ok: false, reason: 'incomplete', invalid: ['MATRIX_FREE_TIER_DAILY_FUNDED_SPEND_MICROUSD'] });
  });
});

describe('free tier invite repository', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('adds an invite once and keeps the first operator', async () => {
    expect(await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops-a' })).toBe('created');
    expect(await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops-b' })).toBe('exists');
    expect(await getFreeTierInvite(db, OWNER)).toMatchObject({ clerkUserId: OWNER, invitedBy: 'ops-a', consumedAt: null });
  });

  it('redeems an invite exactly once and reports later attempts without error', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    expect(await redeemFreeTierInvite(db, OWNER)).toBe('redeemed');
    expect(await redeemFreeTierInvite(db, OWNER)).toBe('already_redeemed');
    expect((await getFreeTierInvite(db, OWNER))?.consumedAt).toBeInstanceOf(Date);
    expect(await redeemFreeTierInvite(db, 'user_stranger')).toBe('not_invited');
  });

  it('removes only an unconsumed invite', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    await addFreeTierInvite(db, { clerkUserId: 'user_invited2', invitedBy: 'ops' });
    await redeemFreeTierInvite(db, 'user_invited2');
    expect(await removeFreeTierInvite(db, OWNER)).toBe('removed');
    expect(await removeFreeTierInvite(db, OWNER)).toBe('not_found');
    expect(await removeFreeTierInvite(db, 'user_invited2')).toBe('consumed');
    expect(await getFreeTierInvite(db, 'user_invited2')).toBeDefined();
  });

  it('account erasure removes the owner\'s invite, consumed or not, and keeps other owners\' invites', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    await redeemFreeTierInvite(db, OWNER);
    await addFreeTierInvite(db, { clerkUserId: 'user_invited2', invitedBy: 'ops' });

    await eraseOwnerPlatformData(db, OWNER);

    expect(await getFreeTierInvite(db, OWNER)).toBeUndefined();
    expect(await getFreeTierInvite(db, 'user_invited2')).toMatchObject({ consumedAt: null });
  });

  it('rejects malformed identifiers in the table itself', async () => {
    await expect(addFreeTierInvite(db, { clerkUserId: 'not a user', invitedBy: 'ops' })).rejects.toThrow();
  });

  it('counts admitted free owners, their running metal runtimes, and pending invites without owner data', async () => {
    const now = new Date();
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
      status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
    const base = { imageVersion: 'test', provisionedAt: now.toISOString(), activationState: 'authorized' as const };
    for (const owner of ['user_a', 'user_b', 'user_c']) await upsertBillingEntitlement(db, buildFreeEntitlement(owner, now));
    await insertUserMachine(db, { ...base, machineId: 'm1', clerkUserId: 'user_a', handle: 'a', status: 'provisioning', substrate: 'metal', metalHostId: 'host-a' });
    await insertUserMachine(db, { ...base, machineId: 'm2', clerkUserId: 'user_b', handle: 'b', status: 'running', substrate: 'metal', metalHostId: 'host-a' });
    // A paid metal runtime and a VPS are not free capacity.
    await insertUserMachine(db, { ...base, machineId: 'm3', clerkUserId: 'user_paid', handle: 'p', status: 'running', substrate: 'metal', metalHostId: 'host-a' });
    await insertUserMachine(db, { ...base, machineId: 'm4', clerkUserId: 'user_vps', handle: 'v', status: 'running' });
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    expect(await readFreeTierCapacity(db, { maxRuntimes: 10, inviteRequired: true })).toEqual({
      runtimes: 3, maxRuntimes: 10, running: 1, invitesPending: 1, inviteRequired: true,
    });
  });

  // ENG-735: production counted 148 admitted owners with no computer, so the
  // ceiling refused new signups while the host had room. Most were owners
  // being moved from Hetzner to metal, whose places must not be released while
  // their move is pending. Faults detected: a pending owner losing their place,
  // and a definitively failed or abandoned admission holding one forever.
  it('counts an owner while their computer is live or pending, and not once it failed for good or was abandoned', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const abandoned = ago(FREE_ADMISSION_ABANDONED_AFTER_MS + 60_000);
    const pending = ago(FREE_ADMISSION_ABANDONED_AFTER_MS - 60_000);
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
      status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
    const vm = (machineId: string, clerkUserId: string, status: string, extra: Record<string, unknown> = {}) => insertUserMachine(db, {
      imageVersion: 'test', provisionedAt: abandoned.toISOString(), activationState: 'authorized', substrate: 'metal',
      metalHostId: 'host-a', machineId, clerkUserId, handle: machineId, status, ...extra,
    });
    const admit = (owner: string, at: Date) => upsertBillingEntitlement(db, buildFreeEntitlement(owner, at));

    // Counted: a live computer, however old the admission.
    for (const [owner, status] of [['user_running', 'running'], ['user_suspended', 'suspended'], ['user_building', 'provisioning']]) {
      await admit(owner!, abandoned);
      await vm(`m-${status}`, owner!, status!);
    }
    // Counted: admitted (or moved) recently with no computer yet, the migration case.
    await admit('user_migrating', pending);
    // Counted: an old admission whose latest build attempt is recent, even if that row was since deleted.
    await admit('user_rebuilt', abandoned);
    await vm('m-rebuilt', 'user_rebuilt', 'deleted', { provisionedAt: pending.toISOString(), deletedAt: now.toISOString() });
    // Counted: a recent failed first build the owner can still retry.
    await admit('user_retrying', pending);
    await vm('m-retrying', 'user_retrying', 'failed', { attempt: 1, provisionedAt: pending.toISOString() });

    // Not counted: abandoned, no computer and no activity inside the window.
    await admit('user_abandoned', abandoned);
    // Not counted: definitively failed, every build attempt used, even though recent.
    await admit('user_exhausted', pending);
    await vm('m-exhausted', 'user_exhausted', 'failed', { attempt: 3, provisionedAt: pending.toISOString() });
    // Not counted: a preview on the same host is never a free runtime (spec 2712).
    await admit('user_preview', abandoned);
    await vm('m-preview', 'user_preview', 'running', { provisioningClass: 'preview', runtimeSlot: 'pv' });

    expect(await countFreeOwners(db, now, 3)).toBe(6);
    expect(await readFreeTierCapacity(db, { maxRuntimes: 10, inviteRequired: true, maxProvisionAttempts: 3 }, now))
      .toMatchObject({ runtimes: 6, running: 1 });
    // A higher attempt ceiling makes the exhausted owner retryable again, so they count.
    expect(await countFreeOwners(db, now, 4)).toBe(7);
  });
});

describe('free tier operator routes', () => {
  let db: PlatformDB;
  const config = { maxRuntimes: 3, inviteRequired: true };
  beforeEach(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const app = () => createFreeTierOperatorRoutes({ db, operatorSecret: SECRET, config });
  const auth = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' };
  const post = (body: unknown, headers: Record<string, string> = auth) =>
    app().request('/invites', { method: 'POST', headers, body: JSON.stringify(body) });

  it('rejects requests without the operator credential', async () => {
    expect((await post({ clerkUserId: OWNER, invitedBy: 'ops' }, { 'content-type': 'application/json' })).status).toBe(401);
    expect((await post({ clerkUserId: OWNER, invitedBy: 'ops' }, { ...auth, authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await app().request('/capacity')).status).toBe(401);
    expect(await getFreeTierInvite(db, OWNER)).toBeUndefined();
  });

  it('is unavailable, not open, when the operator credential is unconfigured', async () => {
    const routes = createFreeTierOperatorRoutes({ db, operatorSecret: '', config });
    expect((await routes.request('/capacity', { headers: { authorization: 'Bearer ' } })).status).toBe(503);
  });

  it('adds an invite and is idempotent', async () => {
    const created = await post({ clerkUserId: OWNER, invitedBy: 'ops' });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ invite: { clerkUserId: OWNER, consumed: false } });
    const repeated = await post({ clerkUserId: OWNER, invitedBy: 'ops' });
    expect(repeated.status).toBe(200);
  });

  it('validates the body at the boundary with a generic error', async () => {
    for (const body of [{ clerkUserId: 'bad id', invitedBy: 'ops' }, { clerkUserId: OWNER }, { clerkUserId: OWNER, invitedBy: 'ops', extra: 1 }]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'invalid_request' });
    }
    const malformed = await app().request('/invites', { method: 'POST', headers: auth, body: '{' });
    expect(malformed.status).toBe(400);
  });

  it('limits the body size of mutating routes', async () => {
    const large = await post({ clerkUserId: OWNER, invitedBy: 'x'.repeat(8_000) });
    expect(large.status).toBe(413);
    const del = await app().request(`/invites/${OWNER}`, { method: 'DELETE', headers: auth, body: 'x'.repeat(8_000) });
    expect(del.status).toBe(413);
  });

  it('deletes an unconsumed invite and refuses a consumed one', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    await addFreeTierInvite(db, { clerkUserId: 'user_invited2', invitedBy: 'ops' });
    await redeemFreeTierInvite(db, 'user_invited2');
    const del = (id: string) => app().request(`/invites/${id}`, { method: 'DELETE', headers: auth });
    expect((await del(OWNER)).status).toBe(204);
    expect((await del(OWNER)).status).toBe(404);
    expect((await del('user_invited2')).status).toBe(409);
    expect((await del('bad%20id')).status).toBe(400);
  });

  it('reports capacity counts', async () => {
    const response = await app().request('/capacity', { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ runtimes: 0, maxRuntimes: 3, running: 0, invitesPending: 0, inviteRequired: true });
  });

  it.each(['staff', 'growth'])('is mounted on the platform app behind the platform operator credential (%s grant)', async (grant) => {
    const regionId = 'eu-limited';
    const env = {
      PLATFORM_SECRET: SECRET, NODE_ENV: 'test', MATRIX_FLAGS: 'studio_v2,studio_v2_growth', GROWTH_DEFAULT_REGION: regionId,
    };
    const freeTier = createFreeTierRuntime({ db, config, env, metal: undefined, log: () => undefined });
    if (!freeTier?.capacity) throw new Error('Configured growth capacity was not registered');
    const release = vi.spyOn(freeTier.capacity, 'releaseInviteHolds');
    await ensureFreeRegion(db, { id: regionId, label: 'Limited', cap: 2 });
    const platformApp = createPlatformApp({
      db, orchestrator: {} as never, platformSecret: SECRET, env, freeTier,
    });
    try {
      if (grant === 'staff') {
        const created = await platformApp.request('/internal/free-tier/invites', {
          method: 'POST', headers: auth, body: JSON.stringify({ clerkUserId: OWNER, invitedBy: 'ops' }),
        });
        expect(created.status).toBe(201);
      }
      const now = new Date();
      await joinWaitlist(db, { regionId, clerkUserId: OWNER, emailHmac: 'a'.repeat(64), useCase: 'coding', now });
      expect(await inviteNext(db, { regionId, count: 1, at: now, invitedBy: 'ops' })).toMatchObject({
        kind: 'invited', holds: [{ clerkUserId: OWNER }],
      });
      const remove = () => platformApp.request(`/internal/free-tier/invites/${OWNER}`, { method: 'DELETE', headers: auth });
      await sql`ALTER TABLE growth_waitlist_holds ADD CONSTRAINT fixture_removal_rollback CHECK (released_at IS NULL)`.execute(db.executor);
      expect((await remove()).status).toBe(500);
      expect((await getFreeTierInvite(db, OWNER))?.consumedAt).toBeNull();
      expect(await db.executor.selectFrom('growth_waitlist_entries').select('status')
        .where('clerk_user_id', '=', OWNER).executeTakeFirstOrThrow()).toEqual({ status: 'invited' });
      await sql`ALTER TABLE growth_waitlist_holds DROP CONSTRAINT fixture_removal_rollback`.execute(db.executor);
      const removed = await remove();
      expect(removed.status).toBe(204);
      expect(release).toHaveBeenCalledTimes(2);
      expect(await getFreeTierInvite(db, OWNER)).toBeUndefined();
      expect(await db.executor.selectFrom('growth_waitlist_entries').select('status')
        .where('clerk_user_id', '=', OWNER).executeTakeFirstOrThrow()).toEqual({ status: 'expired' });
      const denied = await platformApp.request('/internal/free-tier/capacity', { headers: { authorization: 'Bearer nope' } });
      expect(denied.status).toBe(401);
    } finally { await shutdownPlatformApp(platformApp); }
  });

  it('returns a generic error when the database fails', async () => {
    await destroyTestPlatformDb(db);
    const response = await post({ clerkUserId: OWNER, invitedBy: 'ops' });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
    ({ db } = await createTestPlatformDb());
  });
});
