import { sql } from 'kysely';
import { lockBillingOwner } from '../../../packages/platform/src/billing/owner-lock.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { backfillCampaignFromLedger, campaignLedgerEntryId, claimCampaign } from '../../../packages/platform/src/growth/campaign-claim.js';
import { createCampaign, getCampaign, patchCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';
import { createAiFundedRelayRoutes } from '../../../packages/platform/src/ai-funded-policy-routes.js';
import { FREE_MANAGED_MODEL_ID } from '../../../packages/platform/src/free-tier/funded-policy.js';
import { seedFigmaFreeAiPolicy } from '../../../packages/platform/src/growth/campaign-seed.js';
import { addRuntime, enableGlobalPolicy, fundedHarness, USD } from './funded-fixture.js';
import { claimFreeStarterIfConfigured, getLiveFreeAiPolicy, patchFreeAiPolicy, setFreeAiPolicyGate } from '../../../packages/platform/src/growth/free-ai-policy.js';

/**
 * Authoritative promotion campaigns (spec 2793 R-CR-1..3, ENG-275). Faults
 * detected: concurrent claims passing the budget or the claim cap, an owner
 * claiming twice from two runtimes, a paused or exhausted campaign still
 * writing the ledger, a refused claim leaving a ledger entry behind, and a
 * backfill that grants or double counts.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');

async function setup(db: PlatformDB, input: { amount?: number; maxClaims?: number; budget?: number } = {}) {
  await enableGlobalPolicy(db);
  await createCampaign(db, {
    campaignId: 'starter-test', audience: 'free', amountMicrousd: input.amount ?? 5 * USD,
    budgetMicrousd: input.budget ?? 1_000 * USD, maxClaims: input.maxClaims ?? 100, creditTtlDays: null, updatedBy: 'test', at: T0,
  });
}

async function ledgerFor(db: PlatformDB, owner: string) {
  return db.executor.selectFrom('ai_funded_credit_ledger').select(['entry_id', 'amount_microusd', 'expires_at'])
    .where('owner_id', '=', owner).where('source_reference', '=', 'starter-test').execute();
}

describe('campaign claims', () => {
  let db: PlatformDB;
  let grant: ReturnType<typeof fundedHarness>['repo']['grantCreditInTransaction'];
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    grant = fundedHarness(db, { now: T0 }).repo.grantCreditInTransaction;
  });
  afterEach(async () => { setFreeAiPolicyGate(null); await destroyTestPlatformDb(db); });

  it('grants once per owner across runtimes, idempotent on retry', async () => {
    await setup(db);
    const a = await addRuntime(db, 'user_ava', 'free', T0);
    const b = await addRuntime(db, 'user_ava', 'customer', T0, '2');
    expect(await claimCampaign(db, { campaignId: 'starter-test', identity: a, at: T0, grant })).toMatchObject({ kind: 'claimed', amountMicrousd: 5 * USD });
    expect((await claimCampaign(db, { campaignId: 'starter-test', identity: a, at: T0, grant })).kind).toBe('already_claimed');
    expect((await claimCampaign(db, { campaignId: 'starter-test', identity: b, at: T0, grant })).kind).toBe('already_claimed');
    expect(await ledgerFor(db, 'user_ava')).toEqual([
      { entry_id: campaignLedgerEntryId('starter-test', 'user_ava'), amount_microusd: expect.anything(), expires_at: null },
    ]);
    expect(await getCampaign(db, 'starter-test')).toMatchObject({ claimedCount: 1, claimedMicrousd: 5 * USD });
  });

  it('never exceeds the claim cap or budget under concurrent claims, and refused claims write nothing', async () => {
    await setup(db, { maxClaims: 7, budget: 1_000 * USD });
    const identities = [];
    for (let index = 0; index < 12; index += 1) identities.push(await addRuntime(db, `user_c${index}`, 'free', T0));
    const results = await Promise.all(identities.map((identity) =>
      claimCampaign(db, { campaignId: 'starter-test', identity, at: T0, grant })));
    expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(7);
    expect(results.filter((result) => result.kind === 'exhausted')).toHaveLength(5);
    const ledger = await db.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
      .where('source_reference', '=', 'starter-test').execute();
    expect(ledger).toHaveLength(7);
    expect(await getCampaign(db, 'starter-test')).toMatchObject({ claimedCount: 7, claimedMicrousd: 35 * USD });
  });

  it('stops at the budget even when the claim cap has room', async () => {
    await setup(db, { amount: 10 * USD, budget: 25 * USD, maxClaims: 100 });
    const results = [];
    for (let index = 0; index < 4; index += 1) {
      results.push(await claimCampaign(db, { campaignId: 'starter-test', identity: await addRuntime(db, `user_b${index}`, 'free', T0), at: T0, grant }));
    }
    expect(results.map((result) => result.kind)).toEqual(['claimed', 'claimed', 'exhausted', 'exhausted']);
  });

  it('refuses a paused campaign without touching the ledger, then claims after resume', async () => {
    await setup(db);
    const identity = await addRuntime(db, 'user_p', 'free', T0);
    const paused = await patchCampaign(db, { campaignId: 'starter-test', patch: { baseRevision: 1, state: 'paused' }, updatedBy: 'ops', at: T0 });
    expect(paused.kind).toBe('ok');
    expect((await claimCampaign(db, { campaignId: 'starter-test', identity, at: T0, grant })).kind).toBe('inactive');
    expect(await ledgerFor(db, 'user_p')).toHaveLength(0);
    expect((await patchCampaign(db, { campaignId: 'starter-test', patch: { baseRevision: 1, state: 'active' }, updatedBy: 'ops', at: T0 })).kind).toBe('conflict');
    await patchCampaign(db, { campaignId: 'starter-test', patch: { baseRevision: 2, state: 'active' }, updatedBy: 'ops', at: T0 });
    expect((await claimCampaign(db, { campaignId: 'starter-test', identity, at: T0, grant })).kind).toBe('claimed');
  });

  it('refuses lowering the budget below what is claimed', async () => {
    await setup(db);
    await claimCampaign(db, { campaignId: 'starter-test', identity: await addRuntime(db, 'user_l', 'free', T0), at: T0, grant });
    expect((await patchCampaign(db, { campaignId: 'starter-test', patch: { baseRevision: 1, budgetMicrousd: 1 }, updatedBy: 'ops', at: T0 })).kind).toBe('invalid');
  });

  it('backfills env grants as claims once, without granting', async () => {
    await setup(db);
    const identity = await addRuntime(db, 'user_env', 'customer', T0);
    // A grant the env campaign made before campaigns existed.
    await grant(db, { entryId: campaignLedgerEntryId('starter-test', 'user_env'), identity, kind: 'promotional_grant',
      amountMicrousd: 5 * USD, sourceReference: 'starter-test', expiresAt: null }, T0.toISOString());
    expect(await backfillCampaignFromLedger(db, 'starter-test')).toBe(1);
    expect(await backfillCampaignFromLedger(db, 'starter-test')).toBe(0);
    expect(await getCampaign(db, 'starter-test')).toMatchObject({ claimedCount: 1, claimedMicrousd: 5 * USD });
    expect((await claimCampaign(db, { campaignId: 'starter-test', identity, at: T0, grant })).kind).toBe('already_claimed');
    expect(await ledgerFor(db, 'user_env')).toHaveLength(1);
  });

  it('guards the free claim even when the stored starter points to a paid campaign', async () => {
    await enableGlobalPolicy(db);
    await createCampaign(db, { campaignId: 'starter-test', audience: 'paid', amountMicrousd: 5 * USD,
      budgetMicrousd: 5 * USD, maxClaims: 1, updatedBy: 'test', at: T0 });
    await db.executor.updateTable('growth_free_ai_policy').set({ starter_campaign_id: 'starter-test' }).execute();
    setFreeAiPolicyGate({ enabled: async () => true });
    const identity = await addRuntime(db, 'user_free', 'free', T0);
    expect(await db.transaction(async (trx) => {
      const { starterCampaignId } = await getLiveFreeAiPolicy(trx.executor, identity.ownerId);
      return claimFreeStarterIfConfigured(trx, { identity, at: T0, grant, starterCampaignId });
    })).toEqual({ kind: 'inactive' });
    expect(await ledgerFor(db, 'user_free')).toHaveLength(0);
    expect(await getCampaign(db, 'starter-test')).toMatchObject({ claimedCount: 0 });
  });

  it('counts historical credit on campaign creation and replays its recorded amount and expiry', async () => {
    await enableGlobalPolicy(db);
    const identity = await addRuntime(db, 'user_legacy', 'customer', T0);
    const expiresAt = new Date(T0.getTime() + 86_400_000).toISOString();
    const entryId = campaignLedgerEntryId('starter-test', identity.ownerId);
    await grant(db, { entryId, identity, kind: 'promotional_grant', amountMicrousd: 2 * USD,
      sourceReference: 'starter-test', expiresAt }, T0.toISOString());
    await setup(db, { maxClaims: 1 });
    const replay = await claimCampaign(db, { campaignId: 'starter-test', identity, at: T0, grant });
    expect(replay).toEqual({ kind: 'already_claimed', ledgerEntryId: entryId });
    expect(await getCampaign(db, 'starter-test')).toMatchObject({ claimedCount: 1, claimedMicrousd: 2 * USD });
    const next = await addRuntime(db, 'user_next', 'free', T0);
    expect(await claimCampaign(db, { campaignId: 'starter-test', identity: next, at: T0, grant })).toEqual({ kind: 'exhausted' });
    expect(await ledgerFor(db, 'user_legacy')).toHaveLength(1);
  });

  it('accounts for historical grants before saving the starter policy', async () => {
    await setup(db, { maxClaims: 1 });
    const identity = await addRuntime(db, 'user_migrated', 'customer', T0);
    await grant(db, { entryId: campaignLedgerEntryId('starter-test', identity.ownerId), identity, kind: 'promotional_grant',
      amountMicrousd: 2 * USD, sourceReference: 'starter-test', expiresAt: null }, T0.toISOString());
    await patchFreeAiPolicy(db, { baseRevision: 1, starterCampaignId: 'starter-test', updatedBy: 'operator', at: T0 });
    expect(await getCampaign(db, 'starter-test')).toMatchObject({ claimedCount: 1, claimedMicrousd: 2 * USD });
  });

  it('applies the credit lifetime when a campaign sets one', async () => {
    await enableGlobalPolicy(db);
    await createCampaign(db, { campaignId: 'starter-test', audience: 'paid', amountMicrousd: 10 * USD, budgetMicrousd: 100 * USD,
      maxClaims: 10, creditTtlDays: 30, updatedBy: 'test', at: T0 });
    await claimCampaign(db, { campaignId: 'starter-test', identity: await addRuntime(db, 'user_t', 'customer', T0), at: T0, grant });
    const [entry] = await ledgerFor(db, 'user_t');
    expect(new Date(entry!.expires_at!).toISOString()).toBe(new Date(T0.getTime() + 30 * 86_400_000).toISOString());
  });
});

describe.skipIf(!freeTierPostgresUrl)('campaign claims against real Postgres', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('growth_campaigns', 2); });
  afterAll(async () => { await scoped?.close(); });

  it('gives exactly the claim cap under 120 concurrent claims across two pools', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await setup(a, { maxClaims: 50, budget: 10_000 * USD });
    const identities = [];
    for (let index = 0; index < 120; index += 1) identities.push(await addRuntime(a, `user_r${index}`, 'free', T0));
    const grantA = fundedHarness(a, { now: T0 }).repo.grantCreditInTransaction;
    const grantB = fundedHarness(b, { now: T0 }).repo.grantCreditInTransaction;
    const results = await Promise.all(identities.map((identity, index) =>
      claimCampaign(index % 2 ? a : b, { campaignId: 'starter-test', identity, at: T0, grant: index % 2 ? grantA : grantB })));
    expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(50);
    const campaign = await getCampaign(a, 'starter-test');
    expect(campaign).toMatchObject({ claimedCount: 50, claimedMicrousd: 250 * USD });
    const ledger = await a.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
      .where('source_reference', '=', 'starter-test').execute();
    expect(ledger).toHaveLength(50);
  });

  it('gives one claim to one owner racing from two pools', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await createCampaign(a, { campaignId: 'race-one', audience: 'free', amountMicrousd: 5 * USD, budgetMicrousd: 100 * USD,
      maxClaims: 10, creditTtlDays: null, updatedBy: 'test', at: T0 });
    const identity = await addRuntime(a, 'user_twice', 'free', T0);
    const grantA = fundedHarness(a, { now: T0 }).repo.grantCreditInTransaction;
    const grantB = fundedHarness(b, { now: T0 }).repo.grantCreditInTransaction;
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
      claimCampaign(index % 2 ? a : b, { campaignId: 'race-one', identity, at: T0, grant: index % 2 ? grantA : grantB })));
    expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(1);
    expect(await getCampaign(a, 'race-one')).toMatchObject({ claimedCount: 1 });
  });

  it('rechecks Free eligibility after waiting for a billing change under the owner lock', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await enableGlobalPolicy(a);
    const campaignId = 'free-eligibility-race';
    await createCampaign(a, { campaignId, audience: 'free', amountMicrousd: USD, budgetMicrousd: USD,
      maxClaims: 1, updatedBy: 'test', at: T0 });
    const identity = await addRuntime(a, 'user_upgrade', 'free', T0);
    const grant = fundedHarness(b, { now: T0 }).repo.grantCreditInTransaction;
    let claim: ReturnType<typeof claimCampaign> | undefined;
    await a.transaction(async trx => {
      await lockBillingOwner(trx, identity.ownerId);
      await trx.executor.updateTable('billing_entitlements').set({ source: 'stripe' })
        .where('clerk_user_id', '=', identity.ownerId).execute();
      claim = claimCampaign(b, { campaignId, identity, at: T0, grant });
      await vi.waitFor(async () => {
        await sql`SELECT pg_stat_clear_snapshot()`.execute(trx.executor);
        const waiting = await sql`SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
          AND application_name = 'growth_campaigns-1'`.execute(trx.executor);
        expect(waiting.rows).toHaveLength(1);
      });
    });
    expect(await claim).toEqual({ kind: 'inactive' });
    expect(await getCampaign(a, campaignId)).toMatchObject({ claimedCount: 0, claimedMicrousd: 0 });
    expect(await a.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
      .where('source_reference', '=', campaignId).execute()).toEqual([]);
  });

  it('retries backfill when a ledger grant disappears and cascades later claim erasure', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await enableGlobalPolicy(a);
    const campaignId = 'erasure-race';
    await createCampaign(a, { campaignId, audience: 'free', amountMicrousd: 5 * USD,
      budgetMicrousd: 100 * USD, maxClaims: 10, updatedBy: 'test', at: T0 });
    const grant = fundedHarness(a, { now: T0 }).repo.grantCreditInTransaction;
    const gone = campaignLedgerEntryId(campaignId, 'user_gone');
    const retained = campaignLedgerEntryId(campaignId, 'user_retained');
    for (const [ownerId, entryId] of [['user_gone', gone], ['user_retained', retained]] as const) {
      const identity = await addRuntime(a, ownerId, 'customer', T0);
      await grant(a, { entryId, identity, kind: 'promotional_grant', amountMicrousd: 5 * USD,
        sourceReference: campaignId, expiresAt: null }, T0.toISOString());
    }
    let backfill: Promise<number> | undefined;
    let completed = false;
    await a.transaction(async (trx) => {
      await trx.executor.deleteFrom('ai_funded_credit_ledger').where('entry_id', '=', gone).execute();
      backfill = backfillCampaignFromLedger(b, campaignId);
      void backfill.then(() => { completed = true; }, () => { completed = true; });
      // The old implementation inserts both claims immediately. With the FK,
      // backfill waits for this delete before retrying against the surviving rows.
      await vi.waitFor(async () => {
        await sql`SELECT pg_stat_clear_snapshot()`.execute(trx.executor);
        const blocked = await sql<{ blocked: boolean }>`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity
            WHERE application_name = 'growth_campaigns-1' AND wait_event_type = 'Lock'
              AND query LIKE '%INSERT INTO ai_funded_promotion_claims%') AS blocked
        `.execute(trx.executor);
        expect(completed || blocked.rows[0]?.blocked).toBe(true);
      });
    });
    expect(await backfill).toBe(1);
    const claims = a.executor.selectFrom('ai_funded_promotion_claims').select('ledger_entry_id')
      .where('campaign_id', '=', campaignId);
    expect(await claims.execute()).toEqual([{ ledger_entry_id: retained }]);
    await a.executor.deleteFrom('ai_funded_credit_ledger').where('entry_id', '=', retained).execute();
    expect(await claims.execute()).toEqual([]);
    expect(await getCampaign(a, campaignId)).toMatchObject({ claimedCount: 1, claimedMicrousd: 5 * USD });
  });
});

describe.skipIf(!freeTierPostgresUrl)('mounted funded authorization across fixed expiry', () => {
  it.each(['owner', 'daily spend', 'daily spend usage'])('uses purchased credit after waiting on the %s lock', async (lock) => {
    const scoped = await createScopedPlatformDbs('campaign_expiry', 2);
    try {
      const [writer, relay] = scoped.pools as [PlatformDB, PlatformDB];
      const expiry = new Date(+T0 + 1_000);
      const clock = { now: T0 };
      const campaignId = 'fixed-starter';
      await enableGlobalPolicy(writer);
      await seedFigmaFreeAiPolicy(writer, T0, { enabled: true, campaignId, amountMicrousd: USD, expiresAt: expiry.toISOString() });
      setFreeAiPolicyGate({ enabled: async () => true });
      const h = fundedHarness(relay, clock);
      const identity = await addRuntime(writer, 'user_buyer', 'free', T0);
      await h.repo.grantCredit({ entryId: 'addon:buyer', identity, kind: 'addon_grant', amountMicrousd: USD, sourceReference: 'checkout' });
      const credential = await h.credential(identity);
      const relayControlToken = 'test-control-token-mounted-campaign';
      const routes = createAiFundedRelayRoutes({ relayControlToken, repository: h.repo });
      const usage = lock === 'daily spend usage';
      const authorize = (requestId: string) => routes.request('/authorize', {
        method: 'POST', headers: { authorization: `Bearer ${relayControlToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ credential: credential.token, requestId, modelId: FREE_MANAGED_MODEL_ID,
          maxCostMicrousd: usage ? 2 * USD : USD / 4, ...(usage ? { billingMode: 'usage' } : {}) }),
      });
      const history = () => writer.executor.selectFrom('ai_funded_promotion_claims').selectAll().where('campaign_id', '=', campaignId).execute();
      if (usage) await h.repo.getRuntimeFundingSummary(identity);
      const original = lock === 'daily spend' ? await (await authorize('original')).json() : null;
      const receipts = await history();
      expect(receipts).toHaveLength(lock === 'owner' ? 0 : 1);
      let pending: ReturnType<typeof authorize> | undefined;
      await writer.transaction(async trx => {
        if (lock === 'owner') await lockBillingOwner(trx, identity.ownerId);
        else await sql`SELECT pg_advisory_xact_lock(hashtextextended('matrix:free-tier:daily-funded-spend', 0))`.execute(trx.executor);
        pending = authorize('delayed');
        await vi.waitFor(async () => {
          await sql`SELECT pg_stat_clear_snapshot()`.execute(trx.executor);
          const waiting = await sql`SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
            AND application_name = 'campaign_expiry-1'`.execute(trx.executor);
          expect(waiting.rows).toHaveLength(1);
        }, { timeout: 3500 });
        clock.now = expiry;
      });
      expect((await pending)?.status).toBe(200);
      const reservations = await writer.executor.selectFrom('ai_funded_usage_reservations')
        .select(['request_id', 'addon_reserved_microusd', 'promotional_reserved_microusd']).orderBy('request_id').execute();
      expect.soft(reservations.map(row => [row.request_id, Number(row.addon_reserved_microusd), Number(row.promotional_reserved_microusd)]))
        .toEqual(original ? [['delayed', USD / 4, 0], ['original', 0, USD / 4]] : [['delayed', usage ? USD : USD / 4, 0]]);
      expect.soft(await history()).toEqual(receipts);
      if (original) {
        expect(await (await authorize('original')).json()).toEqual(original);
        expect(await claimCampaign(writer, { campaignId, identity, at: expiry, grant: h.repo.grantCreditInTransaction }))
          .toEqual({ kind: 'already_claimed', ledgerEntryId: receipts[0]!.ledger_entry_id });
        const ids = { reservationId: original.reservation.reservationId, tokenId: credential.tokenId };
        await h.repo.startReservation(ids);
        await h.repo.settleReservation({ ...ids, actualCostMicrousd: USD / 4 });
      }
    } finally {
      setFreeAiPolicyGate(null);
      await scoped.close();
    }
  });
});
