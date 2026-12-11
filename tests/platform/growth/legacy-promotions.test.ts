import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { createAiFundedOperatorRoutes, createAiFundedRuntimeRoutes } from '../../../packages/platform/src/ai-funded-policy-routes.js';
import { buildPlatformRuntimeVerificationToken } from '../../../packages/platform/src/platform-token.js';
import { createCampaign, getCampaign, patchCampaign } from '../../../packages/platform/src/growth/campaign-repository.js';
import { campaignLedgerEntryId } from '../../../packages/platform/src/growth/campaign-claim.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { addRuntime, enableGlobalPolicy, fundedHarness } from './funded-fixture.js';

const clock = new Date('2026-12-08T09:00:00Z');
const secret = 'test-secret-for-both-funded-routes'.repeat(2);
const campaignId = 'legacy-launch';
let db: PlatformDB;
beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
afterEach(async () => { await destroyTestPlatformDb(db); });

it('preserves the legacy grant identity and fixed expiry across campaign backfill', async () => {
  await enableGlobalPolicy(db);
  const identity = await addRuntime(db, 'user_ava', 'customer', clock);
  const expiresAt = new Date(+clock + 86_400_000).toISOString();
  const ledgerClock = new Date(+clock - 1000);
  const operator = createAiFundedOperatorRoutes({ db, repository: fundedHarness(db, { now: ledgerClock }).repo,
    operatorSecret: secret, now: () => clock, promotionalGrant: { enabled: true, campaignId, amountMicrousd: 600, expiresAt } });
  const grant = () => operator.request('/runtimes/ava/promotional-grant', { method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: '{}' });
  const first = await (await grant()).json();
  expect(first).toMatchObject({ grant: { amountMicrousd: 600, expiresAt, createdAt: ledgerClock.toISOString() } });
  await createCampaign(db, { campaignId, audience: 'free', amountMicrousd: 500, maxClaims: 1, budgetMicrousd: 600,
    creditExpiresAt: expiresAt, at: clock, updatedBy: 'test' });
  expect(await (await grant()).json()).toEqual(first);
  expect(await getCampaign(db, campaignId)).toMatchObject({ claimedCount: 1, claimedMicrousd: 600 });
  expect(await db.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
    .where('source_reference', '=', campaignId).execute()).toEqual([{ entry_id: campaignLedgerEntryId(campaignId, identity.ownerId) }]);
});

it.each(['paused', 'exhausted', 'referral', 'ineligible'])('honors the %s campaign restriction at both legacy promotion writers', async (state) => {
  await enableGlobalPolicy(db);
  const identity = await addRuntime(db, 'user_ava', state === 'ineligible' ? 'customer' : 'free', clock);
  await addRuntime(db, 'user_bob', 'free', clock);
  const repository = fundedHarness(db, { now: clock }).repo;
  const expiresAt = new Date(clock.getTime() + 86_400_000).toISOString();
  const options = { db, now: () => clock, repository, promotionalGrant: { enabled: true as const, campaignId, amountMicrousd: 600, expiresAt } };
  await createCampaign(db, { campaignId, audience: state === 'referral' ? 'referral' : 'free', amountMicrousd: 500, maxClaims: 1,
    budgetMicrousd: 500, creditExpiresAt: expiresAt, at: clock, updatedBy: 'test' });
  const app = new Hono();
  app.route('/runtime/:handle', createAiFundedRuntimeRoutes({ ...options, platformSecret: secret }));
  app.route('/operator', createAiFundedOperatorRoutes({ ...options, operatorSecret: secret }));
  const post = (url: string, token: string) => app.request(url, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}',
  });
  if (state === 'paused') {
    await patchCampaign(db, { campaignId, patch: { baseRevision: 1, state: 'paused' }, at: clock, updatedBy: 'test' });
  } else if (state === 'exhausted') {
    const granted = await post('/operator/runtimes/bob/promotional-grant', secret);
    expect.soft(await granted.json()).toMatchObject({ grant: { amountMicrousd: 500, expiresAt } });
    expect.soft(await getCampaign(db, campaignId)).toMatchObject({ claimedCount: 1, claimedMicrousd: 500 });
  }
  const token = buildPlatformRuntimeVerificationToken({ ...identity, handle: 'ava' }, secret);
  const summary = await post('/runtime/ava/funding-summary?runtimeSlot=primary', token);
  expect(summary.status).toBe(200);
  const ledger = () => db.executor.selectFrom('ai_funded_credit_ledger').select('entry_id')
    .where('owner_id', '=', identity.ownerId).where('source_reference', '=', campaignId).execute();
  expect.soft(await ledger()).toEqual([]);
  expect.soft((await post('/operator/runtimes/ava/promotional-grant', secret)).status).toBe(403);
  expect(await ledger()).toEqual([]);
  if (state === 'ineligible') expect(await getCampaign(db, campaignId)).toMatchObject({ claimedCount: 0, claimedMicrousd: 0 });
});

it('refuses an operator receipt for non-expiring credit before consuming its campaign place', async () => {
  await enableGlobalPolicy(db);
  await addRuntime(db, 'user_ava', 'free', clock);
  await createCampaign(db, { campaignId, audience: 'free', amountMicrousd: 500, maxClaims: 1,
    budgetMicrousd: 500, at: clock, updatedBy: 'test' });
  const operator = createAiFundedOperatorRoutes({ db, repository: fundedHarness(db, { now: clock }).repo,
    operatorSecret: secret, now: () => clock, promotionalGrant: { enabled: true, campaignId,
      amountMicrousd: 600, expiresAt: new Date(+clock + 86_400_000).toISOString() } });
  const result = await operator.request('/runtimes/ava/promotional-grant', { method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: '{}' });
  expect.soft(result.status).toBe(403);
  expect(await getCampaign(db, campaignId)).toMatchObject({ claimedCount: 0, claimedMicrousd: 0 });
});
