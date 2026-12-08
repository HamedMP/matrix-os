import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertFreeMetalRuntime } from '../free-funded-test-helper.js';
import { redeemFreeTierInvite } from '../../../packages/platform/src/free-tier/invites.js';
import type { Context } from 'hono';
import { HoldViewSchema, WaitlistEntrySchema } from '../../../packages/contracts/src/growth/index.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { createClaimRoutes, type ClaimRouteDeps } from '../../../packages/platform/src/growth/claim-routes.js';
import { createWaitlistRoutes } from '../../../packages/platform/src/growth/waitlist-routes.js';
import { createCampaign, patchCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
import { patchFreeAiPolicy } from '../../../packages/platform/src/growth/free-ai-policy.js';
import { loadGrowthConfig } from '../../../packages/platform/src/growth/config.js';
import { HOLD_DURATION_MS, inviteNext, releaseExpiredHolds, rotateClaimToken } from '../../../packages/platform/src/growth/holds-repository.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

/**
 * Claim routes through the real Hono app (spec 2793 §8, R-WL-5..7). Faults
 * detected: another owner claiming with a leaked link, an expired claim
 * reported as success, the operator route open without the secret, and the
 * invited owner not seeing their hold in-app when no email was sent.
 */
// Relative to the real clock: claims commit against the database clock.
const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const SECRET = 's'.repeat(32);

describe('claim routes', () => {
  let db: PlatformDB;
  let deps: ClaimRouteDeps;
  let now: Date;
  beforeEach(async () => {
    db = await growthDb(5);
    now = T0;
    deps = {
      db, gates: { umbrellaOn: true, enabled: async () => true }, now: () => now, operatorSecret: SECRET,
      resolveUserId: async (c: Context) => c.req.header('x-test-user') ?? null, telemetry: { capture: vi.fn() },
    };
    await joinWaitlist(db, { regionId: REGION.id, clerkUserId: 'user_a', emailHmac: 'e'.repeat(64), useCase: 'coding', now: T0 });
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const app = () => createClaimRoutes(deps);
  const call = (path: string, init: RequestInit & { user?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('x-test-user', init.user ?? 'user_a');
    headers.set('content-type', 'application/json');
    return app().request(path, { ...init, headers });
  };

  async function inviteOwner() {
    const invited = await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    if (invited.kind !== 'invited') throw new Error('invite failed');
    const holdId = invited.holds[0]!.holdId;
    return { holdId, token: (await rotateClaimToken(db, holdId))! };
  }

  async function mine(sleepAfterMinutes?: string) {
    const config = loadGrowthConfig({ PLATFORM_SECRET: SECRET, MATRIX_FREE_SLEEP_AFTER_MINUTES: sleepAfterMinutes });
    if (!config.ok) throw new Error('config');
    const waitlist = createWaitlistRoutes({ ...deps, config: config.config });
    return (await (await waitlist.request('/api/growth/waitlist/me', { headers: { 'x-test-user': 'user_a' } })).json()).entries;
  }

  it('invites through the operator route only with the platform secret', async () => {
    const body = JSON.stringify({ count: 1 });
    expect((await app().request(`/internal/growth/regions/${REGION.id}/invite-next`, { method: 'POST', body })).status).toBe(401);
    const ok = await app().request(`/internal/growth/regions/${REGION.id}/invite-next`, {
      method: 'POST', body, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
    });
    expect(await ok.json()).toEqual({ invited: 1 });
    expect(deps.telemetry!.capture).toHaveBeenCalledWith('matrix_waitlist_invited', 'user_a', { region: REGION.id, source: 'operator' });
  });

  it('shows the invited owner their hold in-app (no email needed) and claims it by region', async () => {
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    const entry = WaitlistEntrySchema.parse((await mine())[0]);
    expect(entry).toMatchObject({ status: 'invited', hold: { state: 'held', region: { label: 'Europe' } } });
    const claim = await call('/api/growth/waitlist/claim', { method: 'POST', body: JSON.stringify({ region: REGION.id }) });
    expect(await claim.json()).toEqual({ state: 'claimed', region: REGION.id, next: 'provision_free' });
  });

  it('projects the same starter credit, sleep threshold and server clock from both hold reads', async () => {
    const config = loadGrowthConfig({ PLATFORM_SECRET: SECRET, MATRIX_FREE_SLEEP_AFTER_MINUTES: '95' });
    if (!config.ok) throw new Error('config');
    deps.sleepAfterMinutes = config.config.sleepAfterMinutes;
    const fixedExpiry = new Date(+T0 + 1_000);
    const campaign = await createCampaign(db, {
      creditExpiresAt: fixedExpiry.toISOString(), validUntil: fixedExpiry.toISOString(),
      campaignId: 'test-starter', audience: 'free', amountMicrousd: 7_000_000, budgetMicrousd: 70_000_000,
      maxClaims: 10, updatedBy: 'ops', at: T0,
    });
    await patchFreeAiPolicy(db, { baseRevision: 1, starterCampaignId: campaign.campaignId, updatedBy: 'ops', at: T0 });
    const invited = await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    if (invited.kind !== 'invited') throw new Error('unexpected');
    const token = (await rotateClaimToken(db, invited.holds[0]!.holdId))!;
    const waitlist = createWaitlistRoutes({ ...deps, config: config.config });
    const readToken = async () => HoldViewSchema.parse(await (await call(`/api/growth/waitlist/claim/${token}`)).json());
    const readInApp = async () => {
      const mine = await (await waitlist.request('/api/growth/waitlist/me', { headers: { 'x-test-user': 'user_a' } })).json();
      return WaitlistEntrySchema.parse(mine.entries[0]).hold;
    };

    const tokenView = await readToken();
    expect(tokenView).toMatchObject({
      starterCreditMicrousd: 7_000_000, sleepAfterMinutes: 95, serverNow: T0.toISOString(),
    });
    expect(await readInApp()).toEqual(tokenView);

    const edited = db.executor.updateTable('ai_funded_promotion_campaigns').where('campaign_id', '=', campaign.campaignId);
    await edited.set({ valid_until: T0.toISOString().replace('.000Z', '.000001Z') }).execute();
    expect(await readInApp()).toMatchObject({ starterCreditMicrousd: 7_000_000 });
    now = new Date(+T0 + 1);
    expect(await readToken()).not.toHaveProperty('starterCreditMicrousd');
    // Before the fixed-expiry PATCH guard, an operator could clear the claim deadline.
    await edited.set({ valid_until: null }).execute();
    now = fixedExpiry;
    expect(await readToken()).not.toHaveProperty('starterCreditMicrousd');
    expect(await readInApp()).not.toHaveProperty('starterCreditMicrousd');
    now = T0;
    await patchCampaign(db, { campaignId: campaign.campaignId, patch: { baseRevision: campaign.revision, state: 'paused' }, updatedBy: 'ops', at: T0 });
    const paused = await readToken();
    expect(paused).not.toHaveProperty('starterCreditMicrousd');
    expect(await readInApp()).toEqual(paused);
  });

  it.each(['ordinary', 'explicit', 'optional'])('reconciles the historical %s handoff only for its invite generation', async (mode) => {
    const explicit = mode !== 'ordinary';
    const { token, holdId } = await inviteOwner();
    const claim = () => call('/api/growth/waitlist/claim', { method: 'POST', body: JSON.stringify({ token }) });
    if (explicit) {
      expect((await claim()).status).toBe(200);
      expect((await claim()).status).toBe(200);
    }
    if (mode !== 'optional') await redeemFreeTierInvite(db, 'user_a');
    await insertFreeMetalRuntime(db, { machineId: 'ws16-used', clerkUserId: 'user_a', handle: 'alice', at: T0, status: 'provisioning' });
    if (explicit) {
      expect(await (await claim()).json()).toMatchObject({ state: 'claimed', next: 'provision_free' });
      expect(await mine()).toMatchObject([{ status: 'claimed', hold: { state: 'claimed' } }]);
    }
    await db.executor.updateTable('user_machines').set({ status: 'running' }).where('machine_id', '=', 'ws16-used').execute();
    const grant = db.executor.updateTable('free_tier_invites').where('clerk_user_id', '=', 'user_a');
    await grant.set({ growth_invite_id: null }).execute();
    await releaseExpiredHolds(db, { at: T0 });
    expect(await mine()).toMatchObject([{ status: explicit ? 'claimed' : 'invited' }]);
    await grant.set({ growth_invite_id: holdId }).execute();
    if (mode === 'optional') {
      const machine = db.executor.updateTable('user_machines').where('machine_id', '=', 'ws16-used');
      await machine.set({ provisioned_at: new Date(+T0 - 1000).toISOString() }).execute();
      expect(await mine()).toMatchObject([{ hold: { state: 'claimed' } }]);
      now = new Date(+T0 + 3_600_000);
      await machine.set({ provisioned_at: now.toISOString() }).execute();
      const entitlement = db.executor.updateTable('billing_entitlements').where('clerk_user_id', '=', 'user_a');
      await entitlement.set({ effective_from: now.toISOString() }).execute();
      expect(await mine()).toMatchObject([{ hold: { state: 'claimed' } }]);
      await entitlement.set({ effective_from: T0.toISOString() }).execute();
    }
    expect(await releaseExpiredHolds(db, { at: T0 })).toEqual([]);
    expect(await (await call(`/api/growth/waitlist/claim/${token}`)).json()).toMatchObject({ state: 'used' });
    expect(await (await claim()).json()).toMatchObject({ code: 'hold_used' });
    expect(await mine()).toEqual([]);
    expect(await db.executor.selectFrom('growth_waitlist_entries').select('status').execute()).toEqual([{ status: 'claimed' }]);
  });

  it('refuses a leaked claim link for another owner with 403', async () => {
    const { token } = await inviteOwner();
    expect((await call(`/api/growth/waitlist/claim/${token}`, { user: 'user_mallory' })).status).toBe(403);
    expect((await call('/api/growth/waitlist/claim', { method: 'POST', user: 'user_mallory', body: JSON.stringify({ token }) })).status).toBe(403);
    const view = HoldViewSchema.parse(await (await call(`/api/growth/waitlist/claim/${token}`)).json());
    expect(view.state).toBe('held');
    expect((await call('/api/growth/waitlist/claim', { method: 'POST', body: JSON.stringify({ token }) })).status).toBe(200);
  });

  it('projects the same sleep threshold and server clock from both hold reads', async () => {
    const { token } = await inviteOwner();
    const routes = createClaimRoutes({ ...deps, sleepAfterMinutes: 95 });
    const tokenResponse = await routes.request(`/api/growth/waitlist/claim/${token}`, { headers: { 'x-test-user': 'user_a' } });
    const tokenView = HoldViewSchema.parse(await tokenResponse.json());

    expect(tokenView).toMatchObject({ sleepAfterMinutes: 95, serverNow: T0.toISOString() });
    expect(WaitlistEntrySchema.parse((await mine('95'))[0]).hold).toEqual(tokenView);
  });

  it('answers 410 hold_expired after the grace and 404 for an unknown token', async () => {
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    now = new Date(T0.getTime() + 48 * 3_600_000 + 5 * 60_000);
    const expired = await call('/api/growth/waitlist/claim', { method: 'POST', body: JSON.stringify({ region: REGION.id }) });
    expect(expired.status).toBe(410);
    expect((await expired.json()).code).toBe('hold_expired');
    expect((await call(`/api/growth/waitlist/claim/${'A'.repeat(43)}`)).status).toBe(404);
    expect((await call('/api/growth/waitlist/claim/short')).status).toBe(404);
  });

  it('uses the arrival time for a claim that crosses expiry during authentication', async () => {
    const expires = T0.getTime() + 30_000;
    await inviteNext(db, { regionId: REGION.id, count: 1, at: new Date(expires - HOLD_DURATION_MS), invitedBy: 'ops' });
    const resolveUserId = deps.resolveUserId;
    deps.resolveUserId = async (c) => {
      now = new Date(expires + 1);
      return resolveUserId(c);
    };

    const response = await call('/api/growth/waitlist/claim', { method: 'POST', body: JSON.stringify({ region: REGION.id }) });
    expect(response.status).toBe(200);
  });

  it('limits claim bodies to 1 KiB and validates their shape', async () => {
    expect((await call('/api/growth/waitlist/claim', { method: 'POST', body: JSON.stringify({ token: 'x'.repeat(2048) }) })).status).toBe(400);
    expect((await call('/api/growth/waitlist/claim', { method: 'POST', body: JSON.stringify({ region: REGION.id, token: 'a' }) })).status).toBe(400);
  });
});
