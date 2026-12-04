import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { createApp } from '../../packages/platform/src/main.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { cleanupProxyRoutingTest, JWT_SECRET, setupProxyRoutingTest, stubOrchestrator } from './proxy-routing-test-utils.js';

const headers = { host: 'app.matrix-os.com' };

describe.each(['google-workspace', 'linear'])('Matrix %s launcher routing', family => {
  const launch = `/api/integrations/${family}/oauth/authorize`;
  const callback = `/api/integrations/${family}/oauth/callback`;
  const target = `${launch}?state=${'a'.repeat(43)}`;
  let db: PlatformDB;
  beforeEach(async () => { db = await setupProxyRoutingTest(); });
  afterEach(async () => { await cleanupProxyRoutingTest(db); });

  function fixture() {
    const authorize = vi.fn();
    const completed = vi.fn();
    const integrationRoutes = new Hono()
      .get(`/${family}/oauth/authorize`, c => { authorize(); return c.json({ owner: c.get('platformUserId') }); })
      .get(`/${family}/oauth/callback`, c => { completed(); return c.json({ checkedStoredProof: true }); });
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret', integrationRoutes,
      env: { MATRIX_LEGACY_CONTAINER_ROUTING_ENABLED: 'false', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_matrix' },
      clerkAuth: createClerkAuth({ verifyToken: async token => {
        if (token !== 'clerk-fixture') throw new Error('invalid token');
        return { sub: 'user_alice' };
      } }) });
    return { app, authorize, completed };
  }

  it('resumes an exact owner sign-in target opened by a desktop browser', async () => {
    process.env.PLATFORM_JWT_SECRET = JWT_SECRET;
    await insertUserMachine(db, {
      machineId: '9f05824c-8d0a-4d83-9cb4-b312d43ff138', clerkUserId: 'user_alice', handle: 'alice',
      runtimeSlot: 'primary', status: 'running', hetznerServerId: 123482, publicIPv4: '203.0.113.33',
      imageVersion: 'matrix-os-host-fixture', serverType: 'cpx22', provisionedAt: '2026-05-31T12:00:00.000Z',
    });
    const { app, authorize } = fixture();
    const start = await app.request(target, { headers });
    expect(start.status).toBe(200);
    expect(await start.text()).toContain(`var redirectTarget = ${JSON.stringify(target)};`);
    expect(authorize).not.toHaveBeenCalled();
    expect((await app.request(`${target}&state=duplicate`, { headers })).status).toBe(401);
    const authorization = 'Bearer clerk-fixture';
    const exchange = await app.request('/api/auth/app-session', { method: 'POST',
      headers: { ...headers, authorization, 'content-type': 'application/json' }, body: JSON.stringify({ redirectTo: target }) });
    expect(exchange.status).toBe(200);
    const exchanged = await exchange.json();
    expect(exchanged).toEqual({ redirectTo: target });
    const resumed = await app.request(exchanged.redirectTo, { headers: { ...headers, authorization } });
    expect(await resumed.json()).toEqual({ owner: 'user_alice' });
    expect(authorize).toHaveBeenCalledOnce();
  });

  it('dispatches only the exact public GET callback', async () => {
    const { app, completed } = fixture();
    expect((await app.request(`${callback}?code=example`, { headers })).status).toBe(200);
    expect((await app.request(callback, { method: 'POST', headers })).status).toBe(401);
    expect((await app.request(`${callback}/extra`, { headers })).status).toBe(401);
    expect(completed).toHaveBeenCalledOnce();
  });
});
