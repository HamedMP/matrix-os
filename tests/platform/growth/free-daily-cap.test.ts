import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { AiFundedPolicyError } from '../../../packages/platform/src/ai-funded-policy-errors.js';
import { createAiFundedRelayRoutes } from '../../../packages/platform/src/ai-funded-policy-routes.js';
import { FREE_MANAGED_MODEL_ID } from '../../../packages/platform/src/free-tier/funded-policy.js';
import { FundedAiSafeErrorSchema } from '@matrix-os/contracts';
import { seedFigmaFreeAiPolicy } from '../../../packages/platform/src/growth/campaign-seed.js';
import { getCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
import { createCampaignOperatorRoutes } from '../../../packages/platform/src/growth/campaign-operator-routes.js';
import { claimCampaign } from '../../../packages/platform/src/growth/campaign-claim.js';
import { getFreeAiPolicy, readOwnerPromotionalSpendToday } from '../../../packages/platform/src/growth/free-ai-policy.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { setFreeAiPolicyGate } from '../../../packages/platform/src/growth/free-ai-policy.js';
import { addRuntime, enableGlobalPolicy, fundedHarness, USD } from './funded-fixture.js';

/**
 * The Figma free AI policy through the real reservation admission (spec 2793
 * R-CR-4, Q1): $5 of starter credit claimed once, at most $1.00 of
 * promotional credit per UTC day, add-on credit lifts the cap, paid runtimes
 * untouched. Faults detected: a reservation crossing the daily cap, the cap
 * applied to add-on credit or paid owners, the starter granted twice or next
 * to the old daily allowance, and the inert policy changing today's behaviour.
 */
const DAY = new Date('2026-12-08T10:00:00.000Z');

describe('free daily cap and starter credit', () => {
  let db: PlatformDB;
  let clock: { now: Date };
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    clock = { now: DAY };
    await enableGlobalPolicy(db);
    setFreeAiPolicyGate({ enabled: async () => true });
  });
  afterEach(async () => { setFreeAiPolicyGate(null); await destroyTestPlatformDb(db); });

  it('keeps today\'s daily allowance while the policy is inert', async () => {
    expect(await getFreeAiPolicy(db.executor)).toEqual({ dailyOwnerCapMicrousd: null, starterCampaignId: null, revision: 1 });
    const h = fundedHarness(db, clock);
    const credential = await h.credential(await addRuntime(db, 'user_free', 'free', DAY));
    await h.spend(credential, 2 * USD);
    const grants = await db.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
      .where('owner_id', '=', 'user_free').where('kind', '=', 'promotional_grant').execute();
    expect(grants.map((row) => row.entry_id)).toEqual([expect.stringMatching(/^free-daily:/)]);
  });

  const campaignId = 'migrated-starter';
  const expiresAt = new Date(+DAY + 60_000).toISOString();
  const extended = new Date(+DAY + 120_000).toISOString();
  const migrate = () => seedFigmaFreeAiPolicy(db, DAY, { enabled: true, campaignId, amountMicrousd: USD, expiresAt });

  it.each([null, extended, expiresAt.replace('.000Z', '.000001Z')])('rejects a migrated deadline beyond fixed award expiry (%s)', async (deadline) => {
    await migrate();
    const secret = 'operator-test-migrated-expiry';
    const operator = createCampaignOperatorRoutes({ db, operatorSecret: secret, now: () => clock.now,
      gates: { umbrellaOn: true, enabled: async () => true } });
    const patch = (validUntil: string | null, baseRevision: number) => operator.request(`/campaigns/${campaignId}`, {
      method: 'PATCH', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ validUntil, baseRevision }),
    });
    const revision = (await getCampaign(db, campaignId))!.revision;
    const rejected = await patch(deadline, revision);
    expect(rejected.status).toBe(400);
    expect(await getCampaign(db, campaignId)).toMatchObject({ validUntil: expiresAt, revision });
    expect((await patch(new Date(+DAY + 30_000).toISOString(), revision)).status).toBe(200);
    expect((await patch(expiresAt, revision + 1)).status).toBe(200);
    expect((await patch(deadline, revision)).status).toBe(409);
  });

  it.each([null, extended])('keeps purchased funding usable past a migrated award expiry (%s)', async (deadline) => {
    await migrate();
    const h = fundedHarness(db, clock);
    const previous = await addRuntime(db, 'user_previous', 'free', DAY);
    await h.repo.getRuntimeFundingSummary(previous);
    const history = () => db.executor.selectFrom('ai_funded_credit_ledger').selectAll()
      .where('source_reference', '=', campaignId).execute();
    const receipts = await history();
    expect(receipts).toHaveLength(1);
    // Stored rows from the older operator PATCH must still serve funded requests.
    await db.executor.updateTable('ai_funded_promotion_campaigns').set({ valid_until: deadline })
      .where('campaign_id', '=', campaignId).execute();
    clock.now = new Date(deadline === null ? expiresAt : +new Date(expiresAt) + 1);
    const identity = await addRuntime(db, 'user_purchased', 'free', clock.now);
    await h.repo.grantCredit({ entryId: 'addon:before-use', identity, kind: 'addon_grant',
      amountMicrousd: 3 * USD, sourceReference: 'checkout-test' });
    const credential = await h.credential(identity);
    await expect.soft(h.repo.getRuntimeFundingSummary(identity)).resolves.toBeDefined();
    await expect.soft(h.spend(credential, USD)).resolves.toBeUndefined();
    const grant = h.repo.grantCreditInTransaction;
    expect(await claimCampaign(db, { campaignId, identity: previous, at: clock.now, grant }))
      .toEqual({ kind: 'already_claimed', ledgerEntryId: receipts[0]!.entry_id });
    expect(await history()).toEqual(receipts);
    expect(await getCampaign(db, campaignId)).toMatchObject({ claimedCount: 1, claimedMicrousd: USD });
  });

  it('grants the $5 starter once instead of the daily allowance', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    const h = fundedHarness(db, clock);
    const identity = await addRuntime(db, 'user_free', 'free', DAY);
    await h.spend(await h.credential(identity), USD / 2);
    clock.now = new Date(DAY.getTime() + 86_400_000);
    await h.spend(await h.credential(identity), USD / 2);
    const ledger = await db.executor.selectFrom('ai_funded_credit_ledger').select(['entry_id', 'source_reference', 'amount_microusd'])
      .where('owner_id', '=', 'user_free').where('kind', '=', 'promotional_grant').execute();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ source_reference: 'free-starter' });
    expect(Number(ledger[0]!.amount_microusd)).toBe(5 * USD);
    expect(await getCampaign(db, 'free-starter')).toMatchObject({ claimedCount: 1 });
  });

  it('refuses the reservation that would cross $1.00 today, until the next UTC midnight', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    const h = fundedHarness(db, clock);
    const identity = await addRuntime(db, 'user_free', 'free', DAY);
    const credential = await h.credential(identity);
    await h.spend(credential, 600_000);
    expect(await readOwnerPromotionalSpendToday(db.executor, 'user_free', DAY)).toBe(600_000);
    const refused = await h.authorize(credential, 500_000).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(AiFundedPolicyError);
    expect(refused).toMatchObject({ code: 'daily_limit', retry: { at: '2026-12-09T00:00:00.000Z' } });
    await h.spend(credential, 400_000);
    await expect(h.authorize(credential, 1)).rejects.toMatchObject({ code: 'daily_limit' });
    clock.now = new Date('2026-12-09T00:00:01.000Z');
    await expect(h.spend(await h.credential(identity), 900_000)).resolves.toBeUndefined();
  });

  it('returns a daily-limit refusal and the UTC reset to the relay', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    const h = fundedHarness(db, clock);
    const credential = await h.credential(await addRuntime(db, 'user_free', 'free', DAY));
    await h.spend(credential, USD);
    const relayControlToken = 'test-relay-control-token-123456789';
    const routes = createAiFundedRelayRoutes({ relayControlToken, repository: h.repo });
    const response = await routes.request('/authorize', {
      method: 'POST',
      headers: { authorization: `Bearer ${relayControlToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ credential: credential.token, requestId: 'daily_limit', modelId: FREE_MANAGED_MODEL_ID, maxCostMicrousd: 1 }),
    });
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('50400');
    expect(FundedAiSafeErrorSchema.parse(await response.json())).toEqual({
      error: { code: 'daily_limit', message: "You've used today's free credit.", resetAt: '2026-12-09T00:00:00.000Z' },
    });
  });

  it('does not count a reservation that expired before it started, but keeps one that started with unknown usage', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    const h = fundedHarness(db, clock);
    const credential = await h.credential(await addRuntime(db, 'user_free', 'free', DAY));
    await h.authorize(credential, 900_000);
    expect(await readOwnerPromotionalSpendToday(db.executor, 'user_free', DAY)).toBe(900_000);
    await db.executor.updateTable('ai_funded_usage_reservations').set({ status: 'expired' }).where('owner_id', '=', 'user_free').execute();
    expect(await readOwnerPromotionalSpendToday(db.executor, 'user_free', DAY)).toBe(0);
    await expect(h.authorize(credential, 900_000)).resolves.toBeDefined();
    await db.executor.updateTable('ai_funded_usage_reservations').set({ status: 'expired', started_at: DAY.toISOString() }).where('owner_id', '=', 'user_free').execute();
    expect(await readOwnerPromotionalSpendToday(db.executor, 'user_free', DAY)).toBe(1_800_000);
  });

  it('changes nothing while the switch is off, even with the policy saved', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    setFreeAiPolicyGate({ enabled: async () => false });
    const h = fundedHarness(db, clock);
    const credential = await h.credential(await addRuntime(db, 'user_free', 'free', DAY));
    await h.spend(credential, 2 * USD);
    const grants = await db.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
      .where('owner_id', '=', 'user_free').where('kind', '=', 'promotional_grant').execute();
    expect(grants.map((row) => row.entry_id)).toEqual([expect.stringMatching(/^free-daily:/)]);
  });

  it('never reverses an operator who cleared the starter campaign', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    const { patchFreeAiPolicy, getFreeAiPolicy } = await import('../../../packages/platform/src/growth/free-ai-policy.js');
    await patchFreeAiPolicy(db, { baseRevision: 2, starterCampaignId: null, dailyOwnerCapMicrousd: null, updatedBy: 'ops', at: DAY });
    await seedFigmaFreeAiPolicy(db, DAY);
    expect(await getFreeAiPolicy(db.executor)).toMatchObject({ starterCampaignId: null, dailyOwnerCapMicrousd: null, revision: 3 });
  });

  it('does not cap an owner holding purchased add-on credit', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    const h = fundedHarness(db, clock);
    const identity = await addRuntime(db, 'user_free', 'free', DAY);
    const credential = await h.credential(identity);
    await h.repo.grantCredit({ entryId: 'addon:test-1', identity, kind: 'addon_grant', amountMicrousd: 10 * USD, sourceReference: 'checkout-test' });
    await h.spend(credential, 3 * USD);
    await expect(h.spend(credential, 2 * USD)).resolves.toBeUndefined();
  });

  it('never caps a paid runtime', async () => {
    await seedFigmaFreeAiPolicy(db, DAY);
    const h = fundedHarness(db, clock);
    const identity = await addRuntime(db, 'user_paid', 'customer', DAY);
    await h.repo.grantCredit({ entryId: 'promotion:paid-test', identity, kind: 'promotional_grant', amountMicrousd: 10 * USD, sourceReference: 'paid-test' });
    const credential = await h.credential(identity);
    await h.spend(credential, 2 * USD);
    await expect(h.spend(credential, 2 * USD)).resolves.toBeUndefined();
  });
});
