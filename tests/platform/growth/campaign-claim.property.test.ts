import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { AiFundedPolicyError } from '../../../packages/platform/src/ai-funded-policy-errors.js';
import { claimCampaign } from '../../../packages/platform/src/growth/campaign-claim.js';
import { createCampaign, getCampaign, patchCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { addRuntime, enableGlobalPolicy, fundedHarness, USD } from './funded-fixture.js';

/**
 * Model-based test of campaign claims against the invariants of
 * specs/2793-launch-growth/models/CampaignClaims.tla: random interleavings of
 * claims (from several runtimes per owner, with referral reasons) and
 * pause/resume never exceed the budget or the claim cap, keep the counters equal
 * to the claim rows, and give each (owner, reason) at most one ledger entry.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');
const OWNERS = ['user_p0', 'user_p1', 'user_p2', 'user_p3'];

type Command = { kind: 'claim'; owner: number; runtime: number; reason: string } | { kind: 'toggle' };

describe('campaign claims (model-based)', () => {
  let db: PlatformDB;
  const identities: Array<Array<{ ownerId: string; machineId: string; runtimeSlot: string }>> = [];
  let grant: ReturnType<typeof fundedHarness>['repo']['grantCreditInTransaction'];
  let run = 0;

  beforeAll(async () => {
    // PGlite has one SQL session: advisory locks would be re-entrant across
    // "concurrent" transactions. A size-one pool serialises them like Postgres
    // row and advisory locks do; real races run in campaign-claim.test.ts.
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    await enableGlobalPolicy(db);
    grant = fundedHarness(db, { now: T0 }).repo.grantCreditInTransaction;
    for (const owner of OWNERS) {
      identities.push([await addRuntime(db, owner, 'customer', T0), await addRuntime(db, owner, 'customer', T0, '2')]);
    }
  });
  afterAll(async () => { await destroyTestPlatformDb(db); });

  const command: fc.Arbitrary<Command> = fc.oneof(
    { weight: 6, arbitrary: fc.record({
      kind: fc.constant('claim' as const), owner: fc.nat(OWNERS.length - 1), runtime: fc.nat(1),
      reason: fc.constantFrom('', 'referee_a', 'referee_b'),
    }) },
    { weight: 1, arbitrary: fc.constant({ kind: 'toggle' as const }) },
  );

  it('keeps the CampaignClaims invariants for random command sequences', async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.array(command, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 6 }),
      fc.integer({ min: 1, max: 5 }), fc.integer({ min: 1, max: 4 }),
      async (batches, maxClaims, budgetClaims) => {
        run += 1;
        const campaignId = `prop-${run}`;
        await createCampaign(db, { campaignId, audience: 'referral', amountMicrousd: 5 * USD,
          budgetMicrousd: budgetClaims * 5 * USD, maxClaims, creditTtlDays: null, updatedBy: 'test', at: T0 });
        for (const batch of batches) {
          // Each batch runs concurrently, like requests racing on one platform.
          await Promise.all(batch.map(async (step) => {
            if (step.kind === 'toggle') {
              const current = (await getCampaign(db, campaignId))!;
              await patchCampaign(db, { campaignId, patch: { baseRevision: current.revision, state: current.state === 'active' ? 'paused' : 'active' }, updatedBy: 'test', at: T0 });
              return;
            }
            // A runtime without a funded policy is refused by the ledger grant; the
            // whole claim rolls back, which the invariants below must still see.
            await claimCampaign(db, { campaignId, identity: identities[step.owner]![step.runtime]!, reasonKey: step.reason, at: T0, grant })
              .catch((error: unknown) => {
                if (!(error instanceof AiFundedPolicyError && error.code === 'access_disabled')) throw error;
              });
          }));
          const campaign = (await getCampaign(db, campaignId))!;
          const claims = await db.executor.selectFrom('ai_funded_promotion_claims').select(['ledger_entry_id'])
            .where('campaign_id', '=', campaignId).execute();
          const ledger = await db.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
            .where('source_reference', '=', campaignId).execute();
          expect(campaign.claimedCount).toBeLessThanOrEqual(maxClaims);
          expect(campaign.claimedMicrousd).toBeLessThanOrEqual(budgetClaims * 5 * USD);
          expect(campaign.claimedCount).toBe(claims.length);
          expect(campaign.claimedMicrousd).toBe(claims.length * 5 * USD);
          expect(new Set(ledger.map((row) => row.entry_id))).toEqual(new Set(claims.map((row) => row.ledger_entry_id)));
        }
      },
    ), { numRuns: 25 });
  }, 120_000);
});
