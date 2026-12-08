import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { registerGrowthRoutes } from '../../../packages/platform/src/growth/register.js';
import { seedFigmaFreeAiPolicy } from '../../../packages/platform/src/growth/campaign-seed.js';
import { getFreeAiPolicy, setFreeAiPolicyGate } from '../../../packages/platform/src/growth/free-ai-policy.js';
import { createGrowthGates } from '../../../packages/platform/src/growth/flags.js';
import { projectHoldView } from '../../../packages/platform/src/growth/hold-view.js';
import { addRuntime, enableGlobalPolicy, fundedHarness, USD } from './funded-fixture.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

const ENV = { MATRIX_FLAGS: 'all', GROWTH_EMAIL_HMAC_SECRET: 'h'.repeat(48) };

describe('registerGrowthRoutes starter policy rollout', () => {
  let db: PlatformDB;
  beforeEach(async () => { db = await growthDb(); });
  afterEach(async () => { setFreeAiPolicyGate(null); await destroyTestPlatformDb(db); });

  function register(evaluate: ServerFeatureFlags['evaluate']): ServerFeatureFlags {
    const flags = { configured: true, evaluate, onFlagChange: () => vi.fn(), shutdown: vi.fn() } as ServerFeatureFlags;
    registerGrowthRoutes(new Hono(), { db, env: ENV, resolveUserId: async () => null, flags, log: () => {} });
    return flags;
  }

  it('seeds the durable defaults before any owner enters the rollout', async () => {
    register(async () => false);
    await vi.waitFor(async () => expect(await getFreeAiPolicy(db.executor)).toMatchObject({
      starterCampaignId: 'free-starter', dailyOwnerCapMicrousd: USD,
    }));
  });

  it('uses the owner rollout for projection, starter grant and the daily cap', async () => {
    await enableGlobalPolicy(db);
    await seedFigmaFreeAiPolicy(db, new Date());
    const cohort = 'user_cohort';
    const outside = 'user_outside';
    let matchesRemaining = Infinity;
    const evaluate = vi.fn<ServerFeatureFlags['evaluate']>(async (_flag, { distinctId }) =>
      distinctId === cohort && matchesRemaining-- > 0);
    const flags = register(evaluate);
    const now = new Date();
    const harness = fundedHarness(db, { now });
    const gates = createGrowthGates({ env: ENV, flags });
    const view = (clerkUserId: string) => projectHoldView({ db, gates, clerkUserId, region: REGION, at: now,
      hold: { state: 'held', expiresAt: new Date(now.getTime() + 60_000).toISOString() } });
    expect((await view(cohort)).starterCreditMicrousd).toBe(5 * USD);
    expect((await view(outside)).starterCreditMicrousd).toBeUndefined();
    const selected = await harness.credential(await addRuntime(db, cohort, 'free', now));
    const other = await harness.credential(await addRuntime(db, outside, 'free', now));

    // Let a second evaluation return false if the cap asks again during admission.
    matchesRemaining = 1;
    evaluate.mockClear();
    await expect(harness.authorize(selected, 2 * USD)).rejects.toMatchObject({ code: 'daily_limit' });
    expect(evaluate).toHaveBeenCalledTimes(1);
    matchesRemaining = Infinity;
    await harness.spend(selected, USD);
    await harness.spend(other, 2 * USD);
    const grants = await db.executor.selectFrom('ai_funded_credit_ledger').select(['owner_id', 'entry_id', 'source_reference'])
      .where('kind', '=', 'promotional_grant').orderBy('owner_id').execute();
    expect(grants).toEqual([
      { owner_id: cohort, entry_id: expect.stringMatching(/^promotion:/), source_reference: 'free-starter' },
      { owner_id: outside, entry_id: expect.stringMatching(/^free-daily:/), source_reference: expect.any(String) },
    ]);
  });
});
