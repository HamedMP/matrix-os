import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingEntitlement } from '../../packages/platform/src/billing.js';
import { upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../packages/platform/src/feature-flags/server-flags.js';
import type { FreeTierConfig } from '../../packages/platform/src/free-tier/config.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { addFreeTierInvite } from '../../packages/platform/src/free-tier/invites.js';
import { createFreeTierRuntime } from '../../packages/platform/src/free-tier/provision-free-runtime.js';
import { deriveJourneyPhase } from '../../packages/platform/src/journey.js';
import { createJourneyRoutes } from '../../packages/platform/src/journey-routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * The journey tells Native Mobile when the Free plan needs an invite (ENG-364):
 * `plan_required` carries `freePlan: { status: 'invite_required' }` only for an
 * owner who never had a plan, on a deployment offering the Free plan, while
 * admission needs an invite they do not hold. Faults detected: the invite-only
 * screen shown to a lapsed paid owner, to an invited owner, where the free
 * tier is off or admission is closed; the PostHog invite switch ignored; and
 * invite details leaking into the response.
 */

const OWNER = 'user_inviteowner';
const NOW = new Date('2026-12-14T12:00:00.000Z');
const APP_ORIGIN = 'https://app.matrix-os.com';
const INVITE_REQUIRED = { status: 'invite_required' };

function paidEntitlement(status: BillingEntitlement['status']): BillingEntitlement {
  return {
    ...buildFreeEntitlement(OWNER, NOW), source: 'stripe', planSlug: 'matrix_starter', status,
    defaultServerType: 'cpx22', allowedServerTypes: ['cpx22'], stripeSubscriptionId: 'sub_1', stripePriceId: 'price_1',
  };
}

function fakeFlags(values: Record<string, boolean>): ServerFeatureFlags {
  return {
    configured: true,
    evaluate: async (flag: string) => values[flag],
    onFlagChange: () => () => undefined,
    shutdown: async () => undefined,
  };
}

describe('invite-only Free plan in the journey derivation', () => {
  const base = {
    checkoutAttempt: null, liveMachine: null, prebillingIntent: null, firstRun: null, now: NOW,
    settlingWindowMs: 600_000, maxProvisionAttempts: 3, appOrigin: APP_ORIGIN,
  };

  it('marks plan_required for an owner who never had a plan', () => {
    expect(deriveJourneyPhase({ ...base, entitlement: null, freePlanInviteRequired: true }))
      .toMatchObject({ phase: 'plan_required', freePlan: INVITE_REQUIRED });
  });

  it.each(['canceled', 'ended'] as const)('leaves a lapsed %s paid owner on their plan', (status) => {
    const state = deriveJourneyPhase({ ...base, entitlement: paidEntitlement(status), freePlanInviteRequired: true });
    expect(state.phase).toBe('plan_required');
    expect(state).not.toHaveProperty('freePlan');
  });

  it('marks no other phase', () => {
    const checkoutAttempt = { status: 'open', createdAt: new Date(NOW.getTime() - 60_000).toISOString() } as
      NonNullable<Parameters<typeof deriveJourneyPhase>[0]['checkoutAttempt']>;
    const settling = deriveJourneyPhase({ ...base, entitlement: null, checkoutAttempt, freePlanInviteRequired: true });
    expect(settling.phase).toBe('payment_settling');
    expect(settling).not.toHaveProperty('freePlan');
    expect(deriveJourneyPhase({ ...base, entitlement: null })).not.toHaveProperty('freePlan');
  });
});

describe('GET /api/journey for an owner without a Free plan invite', () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  function journeyApp(options: { freeTier?: false; config?: FreeTierConfig; flags?: ServerFeatureFlags } = {}) {
    // Reading the journey never builds a computer; the metal create is a stub.
    const provision = vi.fn(async () => ({ error: 'unavailable' as const }));
    const freeTier = options.freeTier === false ? undefined : createFreeTierRuntime({
      db, config: options.config ?? { maxRuntimes: 10, inviteRequired: true }, metal: { provision } as never,
      env: {}, log: () => {}, now: () => NOW, ...(options.flags ? { flags: options.flags } : {}),
    });
    return createJourneyRoutes({
      db, resolveUserId: async () => OWNER, appOrigin: APP_ORIGIN, env: {}, maxProvisionAttempts: 3, now: () => NOW,
      resolveFreePlanEligibility: freeTier?.provisioner?.eligibility,
    });
  }

  async function journey(app: ReturnType<typeof journeyApp>): Promise<Record<string, unknown>> {
    const response = await app.request('/api/journey');
    expect(response.status).toBe(200);
    return await response.json() as Record<string, unknown>;
  }

  it('says the Free plan needs an invite, and nothing else about invites', async () => {
    expect(await journey(journeyApp())).toEqual({
      phase: 'plan_required',
      detail: expect.any(String),
      nextAction: { kind: 'open_plans', url: `${APP_ORIGIN}/?plans=1` },
      freePlan: INVITE_REQUIRED,
    });
  });

  it('follows the PostHog invite switch over the env default', async () => {
    const flags = fakeFlags({ 'free-tier-enabled': true, 'free-tier-invite-required': true });
    const app = journeyApp({ config: { maxRuntimes: 10, inviteRequired: false }, flags });
    expect((await journey(app)).freePlan).toEqual(INVITE_REQUIRED);
  });

  it('offers the free build to an invited owner instead', async () => {
    await addFreeTierInvite(db, { clerkUserId: OWNER, invitedBy: 'ops' });
    const state = await journey(journeyApp());
    expect(state.phase).toBe('install_choices_required');
    expect(state).not.toHaveProperty('freePlan');
  });

  it.each([
    ['the deployment has no free tier', async () => journeyApp({ freeTier: false })],
    ['admission is closed', async () => journeyApp({ flags: fakeFlags({ 'free-tier-enabled': false, 'free-tier-invite-required': true }) })],
    ['the owner\'s paid plan was canceled', async () => {
      await upsertBillingEntitlement(db, paidEntitlement('canceled'));
      return journeyApp();
    }],
    ['the owner\'s paid plan is unpaid', async () => {
      await upsertBillingEntitlement(db, paidEntitlement('unpaid'));
      return journeyApp();
    }],
  ])('says nothing about invites when %s', async (_case, setup) => {
    const state = await journey(await setup());
    expect(state.phase).toBe('plan_required');
    expect(state).not.toHaveProperty('freePlan');
  });
});
