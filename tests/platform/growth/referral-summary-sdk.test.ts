import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGrowthClient } from '../../../packages/ui/src/growth/growth-client.js';
import { createApiTokenRepository } from '../../../packages/platform/src/api-tokens/repository.js';
import { issueApiAccessJwt } from '../../../packages/platform/src/api-tokens/exchange.js';
import { createClerkAuth } from '../../../packages/platform/src/clerk-auth.js';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { getFreeAiPolicy, setFreeAiPolicyGate } from '../../../packages/platform/src/growth/free-ai-policy.js';
import { createApp } from '../../../packages/platform/src/main.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';
import { stubOrchestrator } from '../proxy-routing-test-utils.js';

const SECRET = 'referral-sdk-disposable-test-secret';
const OWNER_A = 'user_referral_ava';
const OWNER_B = 'user_referral_bob';
const OWNER_FRIEND = 'user_referral_friend';
const SUMMARY_PATH = '/api/v1/growth.referrals.get';
const LEGACY_SUMMARY_PATH = '/api/growth/referral';

describe('platform referral summary SDK', () => {
  let db: PlatformDB;
  let fixtureApp: ReturnType<typeof createApp> | undefined;

  beforeEach(async () => { ({ db } = await createTestPlatformDb({ serializeTransactions: true })); });
  afterEach(async () => {
    try {
      await fixtureApp?.shutdownStore?.();
    } finally {
      fixtureApp = undefined;
      setFreeAiPolicyGate(null);
      await destroyTestPlatformDb(db);
    }
  });

  function app(flags = 'all') {
    fixtureApp = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: SECRET,
      env: { NODE_ENV: 'test', MATRIX_FLAGS: flags, PLATFORM_SECRET: SECRET, PLATFORM_JWT_SECRET: SECRET },
      clerkAuth: createClerkAuth({ verifyToken: async (token) => {
        if (token !== OWNER_A && token !== OWNER_B && token !== OWNER_FRIEND) throw new Error('Invalid test session');
        return { sub: token };
      } }),
    });
    return fixtureApp;
  }

  function call(target: ReturnType<typeof app>, path: string, token?: string, body?: unknown) {
    return target.request(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { host: 'app.matrix-os.com', 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  async function start() {
    const target = app();
    await vi.waitFor(async () => expect((await getFreeAiPolicy(db.executor)).starterCampaignId).toBe('free-starter'));
    return target;
  }

  it('uses the owner session and existing referral code and progress without spending credit', async () => {
    const target = await start();
    const legacy = await call(target, LEGACY_SUMMARY_PATH, OWNER_A);
    expect(legacy.status).toBe(200);
    const { code } = await legacy.json();
    const attached = await call(target, `${LEGACY_SUMMARY_PATH}/attach`, OWNER_FRIEND, { code });
    expect(await attached.json()).toEqual({ state: 'attached' });

    const ava = await call(target, SUMMARY_PATH, OWNER_A, {});
    expect(ava.status).toBe(200);
    expect(ava.headers.get('cache-control')).toBe('no-store');
    const mine = await ava.json();
    expect(mine).toEqual({ ok: true, result: await (await call(target, LEGACY_SUMMARY_PATH, OWNER_A)).json() });
    expect(mine.result).toMatchObject({ code, invited: 1, joined: 0, earnedMicrousd: 0, friendMicrousd: 5_000_000 });

    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      const request = new Request(url, init);
      return target.request(request);
    });
    const client = createGrowthClient({ baseUrl: 'https://app.matrix-os.com', fetchImpl, getToken: async () => OWNER_A });
    expect(await client.getReferral()).toEqual(mine.result);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl).toHaveBeenCalledWith(`https://app.matrix-os.com${SUMMARY_PATH}`, expect.objectContaining({
      method: 'POST', credentials: 'same-origin', signal: expect.any(AbortSignal),
    }));

    const bob = await call(target, SUMMARY_PATH, OWNER_B, {});
    expect(bob.status).toBe(200);
    const other = await bob.json();
    expect(other.result).toMatchObject({ invited: 0, joined: 0, earnedMicrousd: 0 });
    expect(other.result.code).not.toBe(code);
    expect(await db.executor.selectFrom('growth_referral_codes').select('clerk_user_id').orderBy('clerk_user_id').execute())
      .toEqual([{ clerk_user_id: OWNER_A }, { clerk_user_id: OWNER_B }]);
    expect(await db.executor.selectFrom('ai_funded_promotion_claims').select('ledger_entry_id').execute()).toEqual([]);
    expect(await db.executor.selectFrom('ai_funded_credit_ledger').select('entry_id').execute()).toEqual([]);
  });

  it('refuses anonymous callers, API tokens and body-selected owners before issuing a code', async () => {
    const target = await start();
    const { token } = await createApiTokenRepository(db).create(OWNER_A, {
      name: 'referral fixture', bundle: 'read_only', computers: 'all', expiresInDays: 30,
    }, 'test');
    const issued = await issueApiAccessJwt({ secret: SECRET, owner: OWNER_A, token });
    if (!issued) throw new Error('Test access token was not issued');
    expect((await call(target, SUMMARY_PATH, undefined, {})).status).toBe(401);
    expect((await call(target, SUMMARY_PATH, issued.accessToken, {})).status).toBe(403);
    expect((await call(target, SUMMARY_PATH, OWNER_B, { ownerId: OWNER_A })).status).toBe(400);
    expect(await db.executor.selectFrom('growth_referral_codes').select('code').execute()).toEqual([]);
  });

  it('shares the per-owner rate limit across the SDK and legacy routes', async () => {
    const target = await start();
    for (let count = 0; count < 10; count += 1) {
      expect((await call(target, LEGACY_SUMMARY_PATH, OWNER_A)).status).toBe(200);
    }
    const blocked = await call(target, SUMMARY_PATH, OWNER_A, {});
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ ok: false, error: { code: 'busy' } });
    expect((await call(target, SUMMARY_PATH, OWNER_B, {})).status).toBe(200);
  });

  it('leaves the summary closed when the growth umbrella is disabled', async () => {
    const response = await call(app('all,-studio_v2_growth'), SUMMARY_PATH, OWNER_A, {});
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await db.executor.selectFrom('growth_referral_codes').select('code').execute()).toEqual([]);
  });
});
