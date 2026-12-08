import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { createCampaignOperatorRoutes } from '../../../packages/platform/src/growth/campaign-operator-routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Campaign operator API (spec 2793 §8). Faults detected: access without the
 * operator secret, a stale edit silently overwriting a newer one, an invalid
 * body reaching the database, and a policy pointing at a missing campaign.
 */
const SECRET = 'o'.repeat(32);

describe('campaign operator routes', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  const app = (enabled = true) => createCampaignOperatorRoutes({ db, operatorSecret: SECRET, gates: { umbrellaOn: true, enabled: async () => enabled } });
  const call = (path: string, init: RequestInit = {}, a = app()) => a.request(path, {
    ...init, headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = { campaignId: 'spring', audience: 'free', amountMicrousd: 5_000_000, budgetMicrousd: 50_000_000, maxClaims: 10 };

  it('needs the operator secret, and stays usable with the switch off so the policy can be cleared', async () => {
    expect((await app().request('/campaigns')).status).toBe(401);
    expect((await call('/campaigns', {}, app(false))).status).toBe(200);
  });

  it('creates, then answers 409 with the current row on a stale patch', async () => {
    expect((await call('/campaigns', { method: 'POST', body: JSON.stringify(body) })).status).toBe(201);
    expect((await call('/campaigns/spring', { method: 'PATCH', body: JSON.stringify({ baseRevision: 1, state: 'paused' }) })).status).toBe(200);
    const stale = await call('/campaigns/spring', { method: 'PATCH', body: JSON.stringify({ baseRevision: 1, maxClaims: 20 }) });
    expect(stale.status).toBe(409);
    expect((await stale.json()).current).toMatchObject({ state: 'paused', maxClaims: 10, revision: 2 });
  });

  it('rejects invalid bodies and a policy naming a missing campaign', async () => {
    expect((await call('/campaigns', { method: 'POST', body: JSON.stringify({ ...body, amountMicrousd: -1 }) })).status).toBe(400);
    expect((await call('/free-ai-policy', { method: 'PATCH', body: JSON.stringify({ baseRevision: 1, starterCampaignId: 'nope' }) })).status).toBe(400);
    await call('/campaigns', { method: 'POST', body: JSON.stringify(body) });
    const set = await call('/free-ai-policy', { method: 'PATCH', body: JSON.stringify({ baseRevision: 1, starterCampaignId: 'spring', dailyOwnerCapMicrousd: 1_000_000 }) });
    expect(await set.json()).toEqual({ starterCampaignId: 'spring', dailyOwnerCapMicrousd: 1_000_000, revision: 2 });
  });

  it('refuses to save a paid or referral campaign as the free starter', async () => {
    for (const audience of ['paid', 'referral']) {
      expect((await call('/campaigns', { method: 'POST', body: JSON.stringify({ ...body, campaignId: audience, audience }) })).status).toBe(201);
      expect((await call('/free-ai-policy', {
        method: 'PATCH', body: JSON.stringify({ baseRevision: 1, starterCampaignId: audience }),
      })).status).toBe(400);
    }
    expect(await (await call('/free-ai-policy')).json()).toMatchObject({ starterCampaignId: null, revision: 1 });
  });
});
