import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { registerGrowthRoutes } from '../../../packages/platform/src/growth/register.js';
import { seedFigmaFreeAiPolicy } from '../../../packages/platform/src/growth/campaign-seed.js';
import { getCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
import { campaignLedgerEntryId } from '../../../packages/platform/src/growth/campaign-claim.js';
import { loadAiFundedControlPlaneConfig, type AiFundedPromotionalGrantConfig } from '../../../packages/platform/src/ai-funded-policy-routes.js';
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

  function register(evaluate: ServerFeatureFlags['evaluate'], legacyPromotion?: AiFundedPromotionalGrantConfig): ServerFeatureFlags {
    const flags = { configured: true, evaluate, onFlagChange: () => vi.fn(), shutdown: vi.fn() } as ServerFeatureFlags;
    registerGrowthRoutes(new Hono(), { db, env: ENV, resolveUserId: async () => null, flags, log: () => {}, legacyPromotion });
    return flags;
  }

  it('seeds the durable defaults before any owner enters the rollout', async () => {
    register(async () => false);
    await vi.waitFor(async () => expect(await getFreeAiPolicy(db.executor)).toMatchObject({
      starterCampaignId: 'free-starter', dailyOwnerCapMicrousd: USD,
    }));
  });

  it('backfills the configured legacy grants before authorizing the starter policy', async () => {
    const now = new Date();
    const campaignId = 'winter.env';
    const expiresAt = new Date(now.getTime() + 30 * 86_400_000).toISOString();
    const config = loadAiFundedControlPlaneConfig({
      MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED: 'true', PLATFORM_SECRET: 's'.repeat(32),
      AI_RELAY_CONTROL_TOKEN: 'r'.repeat(32), AI_FUNDED_CREDENTIAL_HASH_SECRET: 'h'.repeat(32),
      AI_FUNDED_PROMOTIONAL_GRANT_ENABLED: 'true', AI_FUNDED_PROMOTIONAL_GRANT_CAMPAIGN_ID: campaignId,
      AI_FUNDED_PROMOTIONAL_GRANT_MICROUSD: String(7 * USD), AI_FUNDED_PROMOTIONAL_GRANT_EXPIRES_AT: expiresAt,
    });
    if (!config.enabled) throw new Error('test promotion not configured');
    await enableGlobalPolicy(db);
    const harnessClock = { now };
    const harness = fundedHarness(db, harnessClock);
    const returning = await addRuntime(db, 'user_returning', 'free', now);
    const fresh = await addRuntime(db, 'user_fresh', 'free', now);
    const entryId = campaignLedgerEntryId(campaignId, returning.ownerId);
    await harness.repo.grantCredit({ entryId, identity: returning, kind: 'promotional_grant',
      amountMicrousd: 7 * USD, sourceReference: campaignId, expiresAt });
    register(async () => true, config.promotionalGrant);
    await vi.waitFor(async () => expect((await getFreeAiPolicy(db.executor)).revision).toBeGreaterThan(1));
    expect.soft(await getFreeAiPolicy(db.executor)).toMatchObject({ starterCampaignId: campaignId });
    expect.soft(await getCampaign(db, campaignId)).toMatchObject({ claimedCount: 1, claimedMicrousd: 7 * USD });
    expect.soft(await db.executor.selectFrom('ai_funded_promotion_claims').select('ledger_entry_id')
      .where('campaign_id', '=', campaignId).execute()).toEqual([{ ledger_entry_id: entryId }]);
    // Both authorizations start after the campaign's enrollment window opens.
    harnessClock.now = new Date();
    await harness.spend(await harness.credential(returning), USD);
    await harness.spend(await harness.credential(fresh), USD);
    const grants = await db.executor.selectFrom('ai_funded_credit_ledger').select(['owner_id', 'source_reference', 'expires_at'])
      .where('kind', '=', 'promotional_grant').orderBy('owner_id').execute();
    expect(grants).toEqual([
      { owner_id: fresh.ownerId, source_reference: campaignId, expires_at: expiresAt },
      { owner_id: returning.ownerId, source_reference: campaignId, expires_at: expiresAt },
    ]);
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
