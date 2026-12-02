import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../../packages/platform/src/main.js';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { insertUserMachine } from '../../packages/platform/src/db.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { registerGatewayAccessMiddleware } from '../../packages/gateway/src/server/access-middleware.js';
import { registerAppRuntimeRoutes } from '../../packages/gateway/src/server/app-runtime-routes.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { JWT_SECRET, stubOrchestrator } from './proxy-routing-test-utils.js';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('gives an app page the real origin only for a browser without an owner login', async () => {
  const home = await mkdtemp(join(tmpdir(), 'document-isolation-'));
  const { db } = await createTestPlatformDb();
  const platformSecret = 'fictional-isolation-platform-secret';
  const token = buildPlatformVerificationToken('alice', platformSecret);
  for (const [name, value] of Object.entries({
    PLATFORM_JWT_SECRET: JWT_SECRET, PLATFORM_SECRET: platformSecret, MATRIX_HANDLE: 'alice', MATRIX_USER_ID: 'user_alice', MATRIX_AUTH_TOKEN: token,
  })) vi.stubEnv(name, value);
  await mkdir(join(home, 'apps', 'notes'), { recursive: true });
  await writeFile(join(home, 'apps', 'notes', 'matrix.json'), JSON.stringify({ name: 'Notes', slug: 'notes', runtime: 'static', version: '1.0.0', runtimeVersion: '1.0.0', scope: 'personal', listingTrust: 'first_party' }));
  await writeFile(join(home, 'apps', 'notes', 'index.html'), '<p>Notes</p>');
  const gateway = new Hono();
  registerGatewayAccessMiddleware(gateway, { resolveAllowedOrigin: () => undefined, devAppAuthBypass: false, authToken: token, auth: {} });
  const manager = registerAppRuntimeRoutes(gateway, { homePath: home, appSessionMasterSecret: token, devAppAuthBypass: false, publicHost: 'app.matrix-os.com', onAppError: vi.fn() });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const target = new URL(String(url));
    return gateway.request(`https://gateway.invalid${target.pathname}${target.search}`, init);
  });
  try {
    await insertUserMachine(db, { machineId: 'fictional-machine', handle: 'alice', clerkUserId: 'user_alice', runtimeSlot: 'primary', status: 'running', publicIPv4: '203.0.113.20', provisionedAt: '2026-10-23T00:00:00.000Z' });
    const platform = createApp({ db, orchestrator: stubOrchestrator(), platformSecret, env: {},
      clerkAuth: createClerkAuth({ verifyToken: async (value) => { if (value !== 'valid') throw new Error('Invalid fixture'); return { sub: 'user_alice' }; } }) });
    const open = (path: string, headers: Record<string, string> = {}) => platform.request(path, { headers: { host: 'app.matrix-os.com', ...headers } });
    const csp = async (path: string, cookie: string, headers: Record<string, string> = {}) => {
      const response = await open(path, { cookie, ...headers });
      expect(response.status).toBe(200);
      return response.headers.get('content-security-policy');
    };
    const minted = await platform.request('/vm/alice/api/apps/notes/session-token', { method: 'POST', headers: { host: 'app.matrix-os.com', authorization: 'Bearer valid', 'content-type': 'application/json' }, body: '{}' });
    const launch = await open((await minted.json() as { launchUrl: string }).launchUrl);
    expect(launch.status).toBe(302);
    const appSession = launch.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');

    // Electron app partition and Native Mobile WebView.
    expect(await csp('/apps/notes/', appSession)).not.toContain('sandbox');
    expect(await csp('/apps/notes/', `${appSession}; __client_uat=0`)).not.toContain('sandbox');
    // Signed-in browser tab, on both hosted routes.
    expect(await csp('/apps/notes/', `${appSession}; __session=valid`)).toContain('sandbox allow-scripts');
    expect(await csp('/vm/alice/apps/notes/', `${appSession}; __session=valid`)).toContain('sandbox allow-scripts');
    // A login that can be renewed, and a caller that supplies the proof header itself.
    expect(await csp('/apps/notes/', `${appSession}; __session=expired`)).toContain('sandbox allow-scripts');
    expect(await csp('/apps/notes/', `${appSession}; __client_uat_x=1790000000`)).toContain('sandbox allow-scripts');
    expect(await csp('/apps/notes/', `${appSession}; __session=valid`, { 'x-matrix-app-session-only': 'a'.repeat(64) })).toContain('sandbox allow-scripts');
  } finally {
    await manager.shutdownAll(); await destroyTestPlatformDb(db); await rm(home, { recursive: true, force: true });
  }
});
