import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { seedFigmaFreeAiPolicy } from '../../../packages/platform/src/growth/campaign-seed.js';
import { patchCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
import {
  attachReferral, ensureReferralCode, referralSummary, settleReferralRewards,
} from '../../../packages/platform/src/growth/referrals.js';
import { settlePendingReferrals } from '../../../packages/platform/src/growth/referral-routes.js';
import { recordMilestone } from '../../../packages/platform/src/growth/milestone-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { addRuntime, enableGlobalPolicy, fundedHarness, USD } from './funded-fixture.js';

/**
 * Referrals (spec 2793 R-REF-1..4). Faults detected: self or same-inbox
 * referrals, a reward granted twice or before its condition, the referrer
 * passing $50 in a month, an exhausted campaign still writing the ledger, and
 * counts that disagree with the tables.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');

describe('referrals', () => {
  let db: PlatformDB;
  let grant: ReturnType<typeof fundedHarness>['repo']['grantCreditInTransaction'];
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await enableGlobalPolicy(db);
    await seedFigmaFreeAiPolicy(db, T0);
    grant = fundedHarness(db, { now: T0 }).repo.grantCreditInTransaction;
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const attach = (refereeId: string, code: string, hmacs: Record<string, string> = {}) => attachReferral(db, {
    refereeId, code, refereeEmailHmac: hmacs[refereeId] ?? null, signedUpAt: T0, at: T0,
    emailHmacFor: async (id) => hmacs[id] ?? null,
  });
  const ledgerFor = (owner: string) => db.executor.selectFrom('ai_funded_credit_ledger').select(['amount_microusd'])
    .where('owner_id', '=', owner).where('source_reference', '=', 'referral').execute();

  it('rejects self, same-inbox and unknown codes, and attaches a referee once', async () => {
    const code = await ensureReferralCode(db, 'user_ava');
    expect(code).toMatch(/^[a-z0-9]{3,12}-[A-Za-z0-9]{3}$/);
    expect(await ensureReferralCode(db, 'user_ava')).toBe(code);
    expect(await attach('user_ava', code)).toEqual({ state: 'rejected' });
    expect(await attach('user_twin', code, { user_ava: 'h'.repeat(64), user_twin: 'h'.repeat(64) })).toEqual({ state: 'rejected' });
    expect(await attach('user_bob', 'zzzzzz-ZZZ')).toEqual({ state: 'rejected' });
    expect(await attach('user_bob', code)).toEqual({ state: 'attached' });
    expect(await attach('user_bob', code)).toEqual({ state: 'already_attached' });
  });

  it('gives the friend $5 once their computer runs, and the referrer $5 only after activation, each once', async () => {
    const code = await ensureReferralCode(db, 'user_ava');
    await addRuntime(db, 'user_ava', 'customer', T0);
    await attach('user_bob', code);
    expect(await settleReferralRewards(db, { refereeId: 'user_bob', at: T0, grant, activated: false })).toEqual({ friend: 'waiting', referrer: 'waiting' });
    await addRuntime(db, 'user_bob', 'customer', T0);
    expect(await settleReferralRewards(db, { refereeId: 'user_bob', at: T0, grant, activated: false })).toEqual({ friend: 'granted', referrer: 'waiting' });
    expect((await ledgerFor('user_bob')).map((row) => Number(row.amount_microusd))).toEqual([5 * USD]);
    expect(await ledgerFor('user_ava')).toHaveLength(0);
    await recordMilestone(db, { clerkUserId: 'user_bob', milestone: 'agent_task_completed', at: T0 });
    await settlePendingReferrals(db, { at: T0, grant });
    await settlePendingReferrals(db, { at: T0, grant });
    expect((await ledgerFor('user_ava')).map((row) => Number(row.amount_microusd))).toEqual([5 * USD]);
    expect((await ledgerFor('user_bob'))).toHaveLength(1);
    expect(await referralSummary(db, { clerkUserId: 'user_ava', linkOrigin: 'https://matrix-os.com', amounts: { friend: 5 * USD, referrer: 5 * USD } }))
      .toMatchObject({ code, link: `https://matrix-os.com/r/${code}`, invited: 1, joined: 1, earnedMicrousd: 5 * USD });
  });

  it('caps the referrer at $50 a calendar month', async () => {
    const code = await ensureReferralCode(db, 'user_ava');
    await addRuntime(db, 'user_ava', 'customer', T0);
    const outcomes: string[] = [];
    for (let index = 0; index < 11; index += 1) {
      const friend = `user_f${index}`;
      await attach(friend, code);
      outcomes.push((await settleReferralRewards(db, { refereeId: friend, at: T0, grant, activated: true })).referrer);
    }
    expect(outcomes.filter((outcome) => outcome === 'granted')).toHaveLength(10);
    expect(outcomes[10]).toBe('rejected');
    expect((await ledgerFor('user_ava')).reduce((sum, row) => sum + Number(row.amount_microusd), 0)).toBe(50 * USD);
  });

  it('records rejected with no ledger write when the campaign is exhausted', async () => {
    const code = await ensureReferralCode(db, 'user_ava');
    await patchCampaign(db, { campaignId: 'referral', patch: { baseRevision: 1, state: 'ended' }, updatedBy: 'ops', at: T0 });
    await addRuntime(db, 'user_bob', 'customer', T0);
    await attach('user_bob', code);
    expect((await settleReferralRewards(db, { refereeId: 'user_bob', at: T0, grant, activated: false })).friend).toBe('rejected');
    expect(await ledgerFor('user_bob')).toHaveLength(0);
    const row = await db.executor.selectFrom('growth_referrals').select(['friend_reward_state', 'reject_reason']).executeTakeFirstOrThrow();
    expect(row).toEqual({ friend_reward_state: 'rejected', reject_reason: 'friend_inactive' });
  });

  it('erases referral codes and referrals on account deletion', async () => {
    const code = await ensureReferralCode(db, 'user_ava');
    await attach('user_bob', code);
    await eraseOwnerPlatformData(db, 'user_ava');
    expect(await db.executor.selectFrom('growth_referrals').selectAll().execute()).toHaveLength(0);
    expect(await db.executor.selectFrom('growth_referral_codes').selectAll().execute()).toHaveLength(0);
  });
});
