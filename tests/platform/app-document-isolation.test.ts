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
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { JWT_SECRET, stubOrchestrator } from './proxy-routing-test-utils.js';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('gives an app page the real origin only for a native app session without an owner login', async () => {
  const home = await mkdtemp(join(tmpdir(), 'document-isolation-'));
  const { db } = await createTestPlatformDb();
  const platformSecret = 'fictional-isolation-platform-secret';
  const token = buildPlatformVerificationToken('alice', platformSecret);
  for (const [name, value] of Object.entries({
    PLATFORM_JWT_SECRET: JWT_SECRET, PLATFORM_SECRET: platformSecret, MATRIX_HANDLE: 'alice', MATRIX_USER_ID: 'user_alice', MATRIX_AUTH_TOKEN: token,
  })) vi.stubEnv(name, value);
  await mkdir(join(home, 'apps', 'notes', 'assets'), { recursive: true });
  await writeFile(join(home, 'apps', 'notes', 'matrix.json'), JSON.stringify({ name: 'Notes', slug: 'notes', runtime: 'static', version: '1.0.0', runtimeVersion: '1.0.0', scope: 'personal', listingTrust: 'first_party' }));
  for (const [path, body] of [['index.html', '<p>Notes</p>'], ['assets/page.html', '<p>Asset</p>'], ['assets/app.js', '1']] as const) {
    await writeFile(join(home, 'apps', 'notes', path), body);
  }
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
    const startSession = async (headers: Record<string, string>) => {
      const minted = await platform.request('/vm/alice/api/apps/notes/session-token', { method: 'POST', headers: { host: 'app.matrix-os.com', 'content-type': 'application/json', ...headers }, body: '{}' });
      const launch = await open((await minted.json() as { launchUrl: string }).launchUrl);
      expect(launch.status).toBe(302);
      return launch.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
    };
    const appSession = await startSession({ authorization: 'Bearer valid' });
    const { token: syncToken } = await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: 'user_alice', handle: 'alice', gatewayUrl: 'https://app.matrix-os.com' });
    expect(await csp('/apps/notes/', await startSession({ authorization: `Bearer ${syncToken}` }))).not.toContain('sandbox');
    // A web page's own request carries its Origin through the platform, whatever else it sends.
    for (const credential of [{ cookie: '__session=valid' }, { authorization: 'Bearer valid' }]) {
      expect(await csp('/apps/notes/', await startSession({ ...credential, origin: 'https://app.matrix-os.com' }))).toContain('sandbox allow-scripts');
    }

    // Electron app partition and Native Mobile WebView.
    expect(await csp('/apps/notes/', appSession)).not.toContain('sandbox');
    expect(await csp('/apps/notes/', `${appSession}; __client_uat=0`)).not.toContain('sandbox');
    // Signed-in browser tab, on both hosted routes.
    expect(await csp('/apps/notes/', `${appSession}; __session=valid`)).toContain('sandbox allow-scripts');
    expect(await csp('/vm/alice/apps/notes/', `${appSession}; __session=valid`)).toContain('sandbox allow-scripts');
    // A login that can be renewed.
    expect(await csp('/apps/notes/', `${appSession}; __session=expired`)).toContain('sandbox allow-scripts');
    expect(await csp('/apps/notes/', `${appSession}; __client_uat_x=1790000000`)).toContain('sandbox allow-scripts');

    // In that browser the platform alone adds the sandbox, so the gateway must never answer 304.
    const script = '/apps/notes/assets/app.js';
    const validators = { 'if-none-match': (await open(script, { cookie: appSession })).headers.get('etag')!, 'sec-fetch-dest': 'script' };
    expect((await open(script, { cookie: appSession, ...validators })).status).toBe(304);
    expect((await open(script, { cookie: `${appSession}; __session=expired`, ...validators })).status).toBe(200);

    // An upstream can send one unasked; a policy added to it would replace the stored document's own.
    const unasked = new Response(null, { status: 304, headers: { etag: '"stored"' } });
    vi.mocked(fetch).mockResolvedValueOnce(unasked);
    const refused = await open('/apps/notes/', { cookie: `${appSession}; __session=expired` });
    expect(refused.status).toBe(502);
    expect(refused.headers.get('content-security-policy')).toBeNull();
    expect(refused.headers.get('cache-control')).toContain('no-store');

    // Retirement reaches browsers that the platform can no longer route, with the gateway's exact answer.
    const retirement = await gateway.request('https://gateway.invalid/apps/notes/sw.js', { headers: { 'service-worker': 'script' } });
    const retirementScript = await retirement.text();
    expect(retirementScript).toContain('registration.unregister()');
    vi.mocked(fetch).mockClear();
    for (const prefix of ['', '/vm/alice', '/vm/nobody', '/vm/alice/~runtime/review']) {
      for (const path of ['/apps/notes/sw.js', '/apps/notes/assets/sw.js?v=1', '/%61pps/notes/sw.js', '/modules/fixture/sw.js', '/files/apps/notes/sw.js',
        '/api/files/blob?path=apps/notes/sw.js', '/api/files/media?path=apps/notes/sw.js', '/api/file-previews/notes/sw.js']) {
        for (const cookie of ['', '__session=expired']) {
          const response = await open(prefix + path, { cookie, 'service-worker': 'script' });
          expect(response.status, prefix + path).toBe(200);
          expect(await response.text()).toBe(retirementScript);
          for (const name of ['content-type', 'cache-control', 'cdn-cache-control', 'cloudflare-cdn-cache-control', 'x-content-type-options']) {
            expect(response.headers.get(name), name).toBe(retirement.headers.get(name));
          }
          // Owner files never had a wider scope.
          expect(response.headers.get('service-worker-allowed'), path).toBe(/^\/(?:api\/)?file/.test(path) ? null : '/');
        }
      }
    }
    // The worker's HTTP cache reset needs no identity and clears nothing else.
    for (const cookie of ['', '__session=expired', '__session=valid']) {
      const reset = await open('/http-cache-reset.txt', { cookie });
      expect(reset.status).toBe(204);
      expect(reset.headers.get('clear-site-data')).toBe('"cache"');
      expect(reset.headers.get('cache-control')).toBe('private, no-store');
      expect(reset.headers.get('cdn-cache-control')).toBe('no-store');
      expect(reset.headers.get('set-cookie')).toBeNull();
    }
    expect(fetch).not.toHaveBeenCalled();
    const shellWorker = await (await open('/service-worker.js', { 'service-worker': 'script' })).text();
    expect(shellWorker).toContain('cacheFirst');
    for (const [path, headers] of [['/apps/notes/sw.js', {}], ['/vm/alice/service-worker.js', { 'service-worker': 'script' }]] as const) {
      expect(await (await open(path, headers)).text(), path).not.toContain('registration.unregister()');
    }

    // Documents and the retirement script below assets/ stay uncached; real assets keep the immutable policy.
    for (const prefix of ['', '/vm/alice']) {
      const cookie = `${appSession}; __session=valid`;
      const document = await open(`${prefix}/apps/notes/assets/page.html`, { cookie });
      const worker = await open(`${prefix}/apps/notes/assets/app.js`, { cookie, 'service-worker': 'script' });
      for (const response of [document, worker]) {
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('private, no-store');
        expect(response.headers.get('cdn-cache-control')).toBe('no-store');
      }
      expect(document.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
      expect(await worker.text()).toContain('registration.unregister()');
      expect(worker.headers.get('service-worker-allowed')).toBe('/');
      // Outside assets/ the platform forwards the gateway's decision, for shared caches too.
      const page = await open(`${prefix}/apps/notes/`, { cookie });
      expect(page.headers.get('cache-control')).toBe('private, no-store');
      expect(page.headers.get('cdn-cache-control')).toBe('no-store');
      expect(page.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');
      const asset = await open(`${prefix}/apps/notes/assets/app.js`, { cookie });
      expect(asset.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
      // A stored asset must not answer a worker script request for the same URL.
      expect(asset.headers.get('vary')).toContain('Service-Worker');
    }
  } finally {
    await manager.shutdownAll(); await destroyTestPlatformDb(db); await rm(home, { recursive: true, force: true });
  }
});
