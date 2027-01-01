import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { eraseOwnerPlatformData } from '../../packages/platform/src/account-deletion/cleanup-data.js';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { insertUserMachine, type NewUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createDeviceAppGrants, DEVICE_APP_MAX_PER_PERSON, endDeviceAppsOfAccount } from '../../packages/platform/src/device-app-grants.js';
import { createApp } from '../../packages/platform/src/main.js';
import { registerPlatformWebSocketUpgradeHandler } from '../../packages/platform/src/platform-websocket-upgrade.js';
import { createPlatformSubstrateRegistry } from '../../packages/platform/src/substrates/platform-substrates.js';
import { verifySyncJwt } from '../../packages/platform/src/sync-jwt.js';
import { createMetalWakeRig, OWNER as RIG_OWNER } from './metal-wake-rig.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

const JWT_SECRET = 'test-secret-at-least-32-characters-long';
const DAY = 24 * 60 * 60_000;
const SCOPE = 'computers-and-chats';
const APP_HOST = { host: 'app.matrix-os.com' };
const VM = '/vm/alice/~runtime/owned-0a1b2c3d';
const secret = () => randomBytes(32).toString('base64url');

function machine(overrides: Partial<NewUserMachine> = {}): NewUserMachine {
  return {
    machineId: '4f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f', clerkUserId: 'user_alice', handle: 'alice',
    runtimeSlot: 'owned-0a1b2c3d', provisioningClass: 'owned', substrate: 'owned', status: 'running',
    privateAddress: '0123456789abcdef.m.example.net', lastSeenAt: new Date().toISOString(),
    provisionedAt: '2026-11-01T00:00:00.000Z', ...overrides,
  };
}

describe('an app signed in for a month (spec 2803)', () => {
  let db: PlatformDB;
  let app: ReturnType<typeof createApp>;
  let fetchMock: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    vi.stubEnv('PLATFORM_JWT_SECRET', JWT_SECRET);
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'pk_test_device_app');
    fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));
    app = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret-123',
      clerkAuth: createClerkAuth({ verifyToken: async (token) => {
        if (token === 'clerk-alice') return { sub: 'user_alice' };
        if (token === 'clerk-bob') return { sub: 'user_bob' };
        throw new Error('invalid clerk token');
      } }),
      substrateRegistry: createPlatformSubstrateRegistry(db, {}, { owned: { hostSuffix: 'm.example.net', access: { clientId: 'id', clientSecret: 'secret' } } }),
      env: { ...process.env, MATRIX_PAID_BETA_ENTITLEMENT_STATUS: 'active' },
    });
    await insertUserMachine(db, machine());
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await destroyTestPlatformDb(db);
  });

  const send = (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) => app.request(path, {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const ask = (body: unknown) => send('/api/auth/device/code', 'POST', body);

  async function approve(userCode: string, extra: Record<string, string> = {}) {
    const page = await app.request(`/auth/device?user_code=${userCode}`);
    const csrf = /device_csrf=([^;]+)/.exec(page.headers.get('set-cookie') ?? '')?.[1] ?? '';
    const response = await app.request('/auth/device/approve', {
      method: 'POST',
      headers: { authorization: 'Bearer clerk-alice', cookie: `device_csrf=${csrf}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ userCode, csrf, ...extra }).toString(),
    });
    return { page: await page.text(), response };
  }
  async function signIn() {
    const code = await (await ask({ clientId: 'matrix-make', scope: SCOPE })).json();
    const { page, response } = await approve(code.userCode);
    expect(response.status).toBe(200);
    const answer = await send('/api/auth/device/token', 'POST', { deviceCode: code.deviceCode });
    expect(answer.status).toBe(200);
    return { page, code, approved: await response.text(), login: await answer.json() as {
      accessToken: string; expiresAt: number; renewalToken: string; grantExpiresAt: number; scope: string; userId: string; handle: string } };
  }
  const reach = (token: string, path: string, method = 'GET', headers: Record<string, string> = {}) =>
    app.request(path, { method, headers: { ...APP_HOST, authorization: `Bearer ${token}`, ...headers }, ...(method === 'POST' ? { body: '{}' } : {}) });

  it('asks on a page that names Matrix Make and shows the code, then lasts 30 days', async () => {
    const started = Date.now();
    const { page, code, approved, login } = await signIn();
    expect(code.scope).toBe(SCOPE);
    expect(page).toContain('Sign in to Matrix Make');
    expect(page).toContain(`<span class="code">${code.userCode}</span>`);
    expect(page).toContain('Allow for 30 days');
    expect(page).not.toContain('Matrix CLI');
    expect(approved).toContain('Matrix Make is signed in');
    expect(login).toMatchObject({ scope: SCOPE, userId: 'user_alice', handle: 'alice' });
    expect(login.grantExpiresAt - started).toBeGreaterThanOrEqual(30 * DAY);
    expect(login.grantExpiresAt - started).toBeLessThan(30 * DAY + 60_000);
    expect(login.expiresAt - started).toBeLessThanOrEqual(15 * 60_000 + 60_000);
  });

  it('stores no token, only its hash', async () => {
    const { login } = await signIn();
    const rows = await db.executor.selectFrom('device_app_grants').selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(login.renewalToken);
    expect(JSON.stringify(rows)).not.toContain(login.accessToken);
  });

  it('leaves the CLI and the released Matrix Make with their one-day sign-in', async () => {
    for (const clientId of ['matrixos-cli', 'matrix-make']) {
      const code = await (await ask({ clientId })).json();
      expect(code).not.toHaveProperty('scope');
      const { page, response } = await approve(code.userCode);
      expect(page).toContain('Matrix CLI');
      expect(response.status).toBe(200);
      const login = await (await send('/api/auth/device/token', 'POST', { deviceCode: code.deviceCode })).json();
      expect(login).not.toHaveProperty('renewalToken');
      await expect(verifySyncJwt(login.accessToken, { secret: JWT_SECRET })).resolves.toMatchObject({ sub: 'user_alice' });
    }
    expect(await db.executor.selectFrom('device_app_grants').selectAll().execute()).toEqual([]);
  });

  it.each([
    { clientId: 'matrixos-cli', scope: SCOPE }, { clientId: 'matrix-make', scope: 'everything' }, { clientId: 'matrix-make', scope: [SCOPE] },
  ])('refuses a sign-in it does not know: %j', async (body) => {
    expect((await ask(body)).status).toBe(400);
  });

  it('does not bind an app to a computer chosen on the page', async () => {
    const code = await (await ask({ clientId: 'matrix-make', scope: SCOPE })).json();
    expect((await approve(code.userCode, { runtimeSlot: 'owned-0a1b2c3d' })).response.status).toBe(404);
  });

  const ALLOWED: [string, string][] = [
    ['POST', '/api/terminal/run'],
    ['GET', '/api/chat-navigation?version=1&limit=1000&lifecycle=archived'],
    ['GET', '/api/chats?limit=100&lifecycle=active'],
    ['GET', '/api/workspace/projects?visibility=active'],
    ['GET', '/api/chats/chat_abc-1?limit=50&messageVersion=2'],
    ['POST', '/api/chats/chat_abc-1/turns'],
    ['POST', '/api/chats/chat_abc-1/runs/run_9/cancel'],
  ];
  it.each(ALLOWED)('reaches %s %s on an own computer and names its scope there', async (method, path) => {
    const { login } = await signIn();
    fetchMock.mockClear();
    const response = await reach(login.accessToken, `${VM}${path}`, method, { 'x-matrix-app-scope': 'forged' });
    expect(response.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(url).toBe(`https://0123456789abcdef.m.example.net${path}`);
    expect(headers.get('x-matrix-app-scope')).toBe(SCOPE);
    expect(headers.get('x-platform-user-id')).toBe('user_alice');
    expect(JSON.stringify([...headers])).not.toContain(login.accessToken);
  });

  it.each([
    ['GET', `${VM}/`], ['GET', `${VM}/api/files/list`], ['GET', `${VM}/api/auth/ws-token`], ['POST', `${VM}/api/chats`],
    ['DELETE', `${VM}/api/chats/chat_abc`], ['GET', `${VM}/api/terminal/run`], ['POST', `${VM}/api/chats/chat_abc/runs/run_9/approvals/a1`],
    ['POST', `${VM}/api/chats/chat_abc%2F..%2Fx/turns`], ['GET', `${VM}/ws/forward`], ['GET', `${VM}/ws/terminal/tab`],
  ])('is refused everywhere else on a computer: %s %s', async (method, path) => {
    const { login } = await signIn();
    fetchMock.mockClear();
    expect((await reach(login.accessToken, path, method)).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/me'], ['GET', '/api/auth/ws-token'], ['POST', '/api/auth/runtime-selection'], ['GET', '/api/chats'],
    ['GET', '/api/integrations'], ['GET', '/api/auth/device/apps'], ['GET', '/api/account/delete'], ['POST', '/api/auth/app-session'],
  ])('is no sign-in for the rest of the platform: %s %s', async (method, path) => {
    const { login } = await signIn();
    fetchMock.mockClear();
    const status = (await reach(login.accessToken, path, method, { 'content-type': 'application/json' })).status;
    expect([401, 403, 404, 503]).toContain(status);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(verifySyncJwt(login.accessToken, { secret: JWT_SECRET })).rejects.toThrow();
  });

  it('works only in the Authorization header', async () => {
    const { login } = await signIn();
    fetchMock.mockClear();
    for (const headers of [{ cookie: `matrix_app_session=${login.accessToken}` }, { cookie: `__session=${login.accessToken}` }]) {
      await app.request(`${VM}/api/chats`, { headers: { ...APP_HOST, ...headers } });
    }
    await app.request(`${VM}/api/chats?token=${login.accessToken}`, { headers: APP_HOST });
    // A browser without a sign-in gets the sign-in page; the computer is never asked.
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('m.example.net'))).toEqual([]);
  });

  it('lists and reaches own computers, not ones other people shared or own', async () => {
    await insertUserMachine(db, machine({ machineId: '5f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f', clerkUserId: 'user_bob', handle: 'bob', runtimeSlot: 'owned-bbbbbbbb' }));
    await insertUserMachine(db, machine({ machineId: '6f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f', clerkUserId: 'user_bob', handle: 'pr-77', runtimeSlot: 'pr-77',
      provisioningClass: 'preview', substrate: undefined, publicIPv4: '203.0.113.9', accessClerkUserIds: ['user_alice'] }));
    const { login } = await signIn();
    const list = await (await reach(login.accessToken, '/api/auth/computers?include=owned')).json();
    expect(list.items.map((item: { handle: string }) => item.handle)).toEqual(['alice']);
    const shared = await (await reach('clerk-alice', '/api/auth/computers?include=owned')).json();
    expect(shared.items.map((item: { handle: string }) => item.handle).sort()).toEqual(['alice', 'pr-77']);
    for (const path of ['/vm/bob/~runtime/owned-bbbbbbbb/api/chats', '/vm/pr-77/~runtime/pr-77/api/chats']) {
      expect((await reach(login.accessToken, path)).status).toBe(404);
    }
  });

  it('renews quietly, also when the answer got lost, and never past the 30 days', async () => {
    const { login } = await signIn();
    const next = secret();
    const pair = { renewalToken: login.renewalToken, nextRenewalToken: next };
    const first = await send('/api/auth/device/renew', 'POST', pair);
    expect(first.status).toBe(200);
    const again = await send('/api/auth/device/renew', 'POST', pair);
    expect(again.status).toBe(200);
    const renewed = await again.json();
    expect(renewed.grantExpiresAt).toBe(login.grantExpiresAt);
    expect(renewed).not.toHaveProperty('renewalToken');
    expect((await reach(renewed.accessToken, `${VM}/api/chats`)).status).toBe(200);
    expect((await send('/api/auth/device/renew', 'POST', { renewalToken: next, nextRenewalToken: secret() })).status).toBe(200);
  });

  it('ends the sign-in when a replaced renewal token comes back with another successor', async () => {
    const { login } = await signIn();
    const next = secret();
    const renewed = await (await send('/api/auth/device/renew', 'POST', { renewalToken: login.renewalToken, nextRenewalToken: next })).json();
    const reused = await send('/api/auth/device/renew', 'POST', { renewalToken: login.renewalToken, nextRenewalToken: secret() });
    expect(reused.status).toBe(401);
    expect(await reused.json()).toEqual({ error: 'sign_in_ended' });
    expect((await send('/api/auth/device/renew', 'POST', { renewalToken: next, nextRenewalToken: secret() })).status).toBe(401);
    expect((await reach(renewed.accessToken, `${VM}/api/chats`)).status).toBe(401);
  });

  it('ends the sign-in when two renewals with different successors race', async () => {
    const { login } = await signIn();
    const answers = await Promise.all([secret(), secret()].map((nextRenewalToken) =>
      send('/api/auth/device/renew', 'POST', { renewalToken: login.renewalToken, nextRenewalToken })));
    expect(answers.map((answer) => answer.status)).toContain(401);
    expect(await db.executor.selectFrom('device_app_grants').selectAll().execute()).toEqual([]);
  });

  it('refuses malformed and oversized renewals', async () => {
    const same = secret();
    for (const body of [{}, { renewalToken: 'x', nextRenewalToken: secret() }, { renewalToken: same, nextRenewalToken: same }]) {
      expect((await send('/api/auth/device/renew', 'POST', body)).status).toBe(400);
    }
    expect((await send('/api/auth/device/renew', 'POST', { pad: 'x'.repeat(2000) })).status).toBe(413);
  });

  it('ends at once when the app signs out', async () => {
    const { login } = await signIn();
    expect((await send('/api/auth/device/sign-out', 'POST', { renewalToken: login.renewalToken })).status).toBe(200);
    expect((await reach(login.accessToken, '/api/auth/computers?include=owned')).status).toBe(401);
    expect((await reach(login.accessToken, `${VM}/api/terminal/run`, 'POST')).status).toBe(401);
  });

  it('lets the person see and end it, and nobody else', async () => {
    const { login } = await signIn();
    const list = (token: string) => send('/api/auth/device/apps', 'GET', undefined, { authorization: `Bearer ${token}` });
    const { apps } = await (await list('clerk-alice')).json();
    expect(apps).toEqual([{ id: expect.any(String), clientId: 'matrix-make', createdAt: expect.any(Number), lastUsedAt: expect.any(Number), expiresAt: login.grantExpiresAt }]);
    expect((await (await list('clerk-bob')).json()).apps).toEqual([]);
    const end = (headers: Record<string, string>) => send(`/api/auth/device/apps/${apps[0].id}`, 'DELETE', undefined, headers);
    expect((await end({ cookie: '__session=clerk-alice' })).status).toBe(401);
    await end({ authorization: 'Bearer clerk-bob' });
    expect((await reach(login.accessToken, `${VM}/api/chats`)).status).toBe(200);
    expect((await end({ authorization: 'Bearer clerk-alice' })).status).toBe(200);
    expect((await reach(login.accessToken, `${VM}/api/chats`)).status).toBe(401);
    expect((await (await list('clerk-alice')).json()).apps).toEqual([]);
  });

  it('serves the connected apps page on the app address, which cannot be framed', async () => {
    const page = await app.request('/auth/device/apps', { headers: APP_HOST });
    expect(page.status).toBe(200);
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(await page.text()).toContain('Connected apps');
  });

  it('ends with the account', async () => {
    const closed = await signIn();
    await endDeviceAppsOfAccount(db, 'user_alice');
    expect((await reach(closed.login.accessToken, `${VM}/api/chats`)).status).toBe(401);
    const erased = await signIn();
    await db.executor.updateTable('user_machines').set({ status: 'deleted', deleted_at: new Date().toISOString() }).execute();
    await eraseOwnerPlatformData(db, 'user_alice');
    expect((await reach(erased.login.accessToken, '/api/auth/computers?include=owned')).status).toBe(401);
    expect(await db.executor.selectFrom('device_app_grants').selectAll().execute()).toEqual([]);
  });

  it('runs out after 15 minutes without a renewal and after 30 days with them', async () => {
    let now = Date.now();
    const grants = createDeviceAppGrants({ db, jwtSecret: JWT_SECRET, env: {}, now: () => now });
    const login = await grants.issue('user_alice');
    const allowed = async (token: string) => (await grants.authorize(`Bearer ${token}`)).kind;
    expect(await allowed(login.accessToken)).toBe('allowed');
    now += 16 * 60_000;
    expect(await allowed(login.accessToken)).toBe('refused');
    now = login.grantExpiresAt - 60_000;
    const last = await grants.renew(login.renewalToken, secret());
    expect(last!.expiresAt).toBeLessThanOrEqual(login.grantExpiresAt);
    now = login.grantExpiresAt + 1;
    expect(await allowed(last!.accessToken)).toBe('refused');
    expect(await grants.list('user_alice')).toEqual([]);
  });

  it('keeps the newest sign-ins when a person has too many', async () => {
    let now = Date.now();
    const grants = createDeviceAppGrants({ db, jwtSecret: JWT_SECRET, env: {}, now: () => now += 1000 });
    const first = await grants.issue('user_alice');
    for (let i = 0; i < DEVICE_APP_MAX_PER_PERSON; i += 1) await grants.issue('user_alice');
    expect(await grants.list('user_alice')).toHaveLength(DEVICE_APP_MAX_PER_PERSON);
    expect((await grants.authorize(`Bearer ${first.accessToken}`)).kind).toBe('refused');
  });
});

describe('the connection of an app signed in for a month', () => {
  let db: PlatformDB;
  let rig: Awaited<ReturnType<typeof createMetalWakeRig>>;
  let server: Server;
  let origin: string;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    rig = await createMetalWakeRig(db);
    await db.executor.updateTable('user_machines').set({ status: 'running' }).where('machine_id', '=', rig.machineId).execute();
    server = createServer();
    const decision = { runtimeProxyAllowed: true } as never;
    registerPlatformWebSocketUpgradeHandler({
      server, app: { capturePlatformEvent: vi.fn() }, db, clerkAuth: createClerkAuth({ verifyToken: async () => { throw new Error('invalid'); } }),
      env: {}, platformSecret: 'platform-secret-123', platformJwtSecret: JWT_SECRET, legacyContainerRoutingEnabled: false, codeServerPort: 8080,
      getRuntimeEntitlementDecision: () => decision, getRuntimeEntitlementDecisionForUser: async () => decision,
      substrates: rig.substrates, deviceAppCheckMs: 50,
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rig.close();
    await destroyTestPlatformDb(db);
  });

  function connect(path: string, token: string): Promise<WebSocket | number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${origin}${path}`, { headers: { host: 'app.matrix-os.com', authorization: `Bearer ${token}`, 'x-matrix-app-scope': 'forged' } });
      sockets.push(ws);
      ws.once('open', () => resolve(ws));
      ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.once('error', reject);
    });
  }

  it('opens only the one it needs, and closes soon after the sign-in ends', async () => {
    const grants = createDeviceAppGrants({ db, jwtSecret: JWT_SECRET, env: {} });
    const login = await grants.issue(RIG_OWNER);
    expect(await connect('/vm/alice/ws/terminal', login.accessToken)).toBe(403);
    expect(await connect('/ws/forward', login.accessToken)).toBe(401);
    const stranger = await grants.issue('user_stranger');
    expect(await connect('/vm/alice/ws/forward', stranger.accessToken)).toBe(404);
    const open = await connect('/vm/alice/ws/forward', login.accessToken);
    expect(open).toBeInstanceOf(WebSocket);
    const upgrade = rig.ingress.requests.find((request) => request.upgrade)!;
    expect(upgrade.headers['x-matrix-app-scope']).toBe(SCOPE);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((open as WebSocket).readyState).toBe(WebSocket.OPEN);
    const closed = new Promise<void>((resolve) => (open as WebSocket).once('close', () => resolve()));
    await grants.signOut(login.renewalToken);
    await closed;
    expect(await connect('/vm/alice/ws/forward', login.accessToken)).toBe(401);
  });
});
