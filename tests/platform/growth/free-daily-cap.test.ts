import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { AiFundedPolicyError } from '../../../packages/platform/src/ai-funded-policy-errors.js';
import { seedFigmaFreeAiPolicy } from '../../../packages/platform/src/growth/campaign-seed.js';
import { getCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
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
    setFreeAiPolicyGate(async () => true);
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
    expect(refused).toMatchObject({ code: 'busy', retry: { at: '2026-12-09T00:00:00.000Z' } });
    await h.spend(credential, 400_000);
    await expect(h.authorize(credential, 1)).rejects.toMatchObject({ code: 'busy' });
    clock.now = new Date('2026-12-09T00:00:01.000Z');
    await expect(h.spend(await h.credential(identity), 900_000)).resolves.toBeUndefined();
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
    setFreeAiPolicyGate(async () => false);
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
