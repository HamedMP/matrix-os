import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { CreditStateSchema } from '../../../packages/contracts/src/growth/index.js';
import { seedFigmaFreeAiPolicy } from '../../../packages/platform/src/growth/campaign-seed.js';
import { readCreditState } from '../../../packages/platform/src/growth/credit-state.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { setFreeAiPolicyGate } from '../../../packages/platform/src/growth/free-ai-policy.js';
import { addRuntime, enableGlobalPolicy, fundedHarness, USD } from './funded-fixture.js';

/**
 * 81.8 credit state from the real ledger (spec 2793 R-CR-5, R-CR-6). Faults
 * detected: spend or remaining credit that disagrees with admission, a cap
 * shown to an owner holding add-on credit or a paid owner, and "never
 * expires" claimed without add-on grants.
 */
const DAY = new Date('2026-12-08T10:00:00.000Z');

describe('credit state', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await enableGlobalPolicy(db);
    setFreeAiPolicyGate({ enabled: async (_flag, owner) => owner === 'user_free' });
    await seedFigmaFreeAiPolicy(db, DAY);
  });
  afterEach(async () => { setFreeAiPolicyGate(null); await destroyTestPlatformDb(db); });

  it('matches what admission spent and caps a free owner without add-on credit', async () => {
    const h = fundedHarness(db, { now: DAY });
    const identity = await addRuntime(db, 'user_free', 'free', DAY);
    await h.spend(await h.credential(identity), 600_000);
    const state = CreditStateSchema.parse(await readCreditState(db, { ownerId: 'user_free', free: true, at: DAY }));
    expect(state).toMatchObject({
      promotionalGrantedMicrousd: 5 * USD, promotionalRemainingMicrousd: 4_400_000, addonRemainingMicrousd: 0,
      addonNeverExpires: false, dailyCapMicrousd: USD, spentTodayMicrousd: 600_000, resetAt: '2026-12-09T00:00:00.000Z',
    });
    const outsideCohort = await readCreditState(db, { ownerId: 'user_outside', free: true, at: DAY });
    expect(outsideCohort.dailyCapMicrousd).toBeNull();
  });

  it('lifts the cap with add-on credit and reports that it never expires', async () => {
    const h = fundedHarness(db, { now: DAY });
    const identity = await addRuntime(db, 'user_free', 'free', DAY);
    await h.repo.grantCredit({ entryId: 'addon:state-1', identity, kind: 'addon_grant', amountMicrousd: 10 * USD, sourceReference: 'checkout' });
    const state = await readCreditState(db, { ownerId: 'user_free', free: true, at: DAY });
    expect(state).toMatchObject({ addonRemainingMicrousd: 10 * USD, addonNeverExpires: true, dailyCapMicrousd: null });
  });

  it('never reports a cap for a paid owner', async () => {
    await addRuntime(db, 'user_paid', 'customer', DAY);
    expect((await readCreditState(db, { ownerId: 'user_paid', free: false, at: DAY })).dailyCapMicrousd).toBeNull();
  });
});
