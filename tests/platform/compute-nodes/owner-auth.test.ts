import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createClerkAuth } from '../../../packages/platform/src/clerk-auth.js';
import { createComputeNetworkRuntime } from '../../../packages/platform/src/compute-nodes/network-runtime.js';
import { issueSyncJwt } from '../../../packages/platform/src/sync-jwt.js';
import { APP_SESSION_COOKIE } from '../../../packages/platform/src/session-cookies.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../native-platform-db-test-helper.js';

it('authorizes the same owner from Web and trusted Desktop and rejects ambient cookies or routing tokens for approval', async () => {
  const { db } = await createTestPlatformDb();
  const origin = 'https://studio.example';
  const secret = randomBytes(32).toString('hex');
  const base = { secret, clerkUserId: 'owner_a', handle: 'synthetic', gatewayUrl: origin };
  const desktop = await issueSyncJwt({ ...base, sessionProvenance: 'clerk-device', client: 'matrix-os-desktop', verified_human_device: true });
  const browser = await issueSyncJwt({ ...base, sessionProvenance: 'clerk-browser', verifiedHumanBrowser: true });
  const routing = await issueSyncJwt({ ...base, sessionProvenance: 'clerk-device' });
  const clerkAuth = createClerkAuth({ verifyToken: async token => {
    if (token !== 'synthetic-clerk-session') throw new Error('Unrecognized fixture token');
    return { sub: 'owner_a', sid: 'fixture-session', exp: Math.floor(Date.now() / 1000) + 60 };
  } });
  let runtime: Awaited<ReturnType<typeof createComputeNetworkRuntime>> = null;
  try {
    runtime = await createComputeNetworkRuntime({ db, clerkAuth, env: { NODE_ENV: "development", MATRIX_NODE_INSTALLER_SHA256: "a".repeat(64), MATRIX_COMPUTE_ENROLLMENT_ORIGIN: "http://127.0.0.1:4782", MATRIX_APP_ORIGIN: origin, PLATFORM_JWT_SECRET: secret },
      canIssue: async () => true, backgroundWorkersEnabled: false });
    const routes = runtime!.routes;
    const issue = (headers: Record<string, string>, endpoint = 'pair-codes') => routes.request(`/api/auth/compute-enrollments/${endpoint}`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ os: 'linux', transport: 'ssh', footprint: 'lightweight', browserSidecar: false, keepAwake: false }),
    });
    const fromWeb = await issue({ cookie: '__session=synthetic-clerk-session', origin, 'sec-fetch-site': 'same-origin' });
    expect(fromWeb.ok).toBe(true);
    const { userCode } = await fromWeb.json();
    expect(userCode).toEqual(expect.any(String));
    const command = await issue({ cookie: '__session=synthetic-clerk-session', origin }, 'studio/install-command');
    expect(command.status).toBe(200);
    expect(await command.json()).toMatchObject({ userCode, command: expect.stringContaining('MATRIX_PLATFORM_URL=http://127.0.0.1:4782 ') });
    const fromDesktop = await issue({ authorization: `Bearer ${desktop.token}` });
    expect(await fromDesktop.json()).toMatchObject({userCode});
    expect((await issue({ authorization: 'Bearer synthetic-clerk-session' })).ok).toBe(true);
    const cookie = `${APP_SESSION_COOKIE}=${browser.token}`;
    expect((await issue({ cookie, origin })).ok).toBe(true);
    expect((await routes.request('/api/auth/compute-nodes', { headers: { cookie } })).status).toBe(200);
    const unauthorized: Record<string, string>[] = [{ cookie }, { cookie, origin: 'https://foreign.example' }, { cookie, origin: 'http://127.0.0.1:4782' },
      { cookie, origin, 'sec-fetch-site': 'cross-site' }, { cookie, origin, authorization: 'Bearer invalid' },
      { authorization: `Bearer ${routing.token}` }, { cookie: `${APP_SESSION_COOKIE}=${desktop.token}`, origin }];
    for (const headers of unauthorized) {
      const denied = await routes.request('/api/auth/compute-enrollments/approve', { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ userCode }) });
      expect(denied.status).toBe(401);
    }
  } finally {
    await runtime?.shutdown();
    await destroyTestPlatformDb(db);
  }
});
