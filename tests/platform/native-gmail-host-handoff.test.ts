import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNativeGmailLaunchRoutes, createNativeGmailRoutes } from '../../packages/gateway/src/integrations/native-gmail/routes.js';
import { createApp } from '../../packages/platform/src/main.js';
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { cleanupProxyRoutingTest, JWT_SECRET, setupProxyRoutingTest, stubOrchestrator } from './proxy-routing-test-utils.js';

const state = 'g'.repeat(43);
const callback = '/api/integrations/gmail/oauth/callback';
const proof = 'ab'.repeat(32);
const proofCookie = `__Host-matrix-gmail-${createHash('sha256').update(state).digest('hex').slice(0, 32)}=${proof}`;

describe('Gmail browser handoff across API and app hosts', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    db = await setupProxyRoutingTest();
    process.env.PLATFORM_JWT_SECRET = JWT_SECRET;
    await insertUserMachine(db, {
      machineId: '9f05824c-8d0a-4d83-9cb4-b312d43ff138', clerkUserId: 'user_alice', handle: 'alice',
      runtimeSlot: 'primary', status: 'running', hetznerServerId: 123482, publicIPv4: '203.0.113.33',
      imageVersion: 'matrix-os-host-fixture', serverType: 'cpx22', provisionedAt: '2026-05-31T12:00:00.000Z',
    });
  });
  afterEach(async () => { await cleanupProxyRoutingTest(db); });

  function setup() {
    const oauth = {
      start: vi.fn(),
      authorization: vi.fn(async () => ({
        url: `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent(`https://api.matrix-os.com${callback}`)}&state=${state}`,
        browserProof: proof,
      })),
      complete: vi.fn(async () => ({ connectionId: 'connection', accountLabel: 'Gmail' })),
      cancel: vi.fn(async () => {}), refresh: vi.fn(async () => {}), revoke: vi.fn(async () => true),
    };
    const resolveUserId = async (c: { get(key: string): unknown }) => c.get('platformUserId') as string | null;
    const app = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret',
      env: { PLATFORM_JWT_SECRET: JWT_SECRET, MATRIX_API_ORIGIN: 'https://api.matrix-os.com' },
      gmailLaunchRoutes: createNativeGmailLaunchRoutes({ oauth, resolveUserId }),
      integrationRoutes: createNativeGmailRoutes({
        db: { getUserById: vi.fn(), updatePipedreamExternalId: vi.fn(), getConnectedService: vi.fn() },
        oauth, resolveUserId,
      }),
    });
    return { app, oauth };
  }

  it('authenticates on the app host and completes the API callback with the same host-only proof', async () => {
    const { app, oauth } = setup();
    // A browser opened by the runtime has no Authorization header on this navigation.
    const launch = await app.request(`https://api.matrix-os.com/auth/gmail?state=${state}&owner=other`, { headers: { host: 'api.matrix-os.com' } });
    expect(launch.status).toBe(302);
    expect(launch.headers.get('location')).toBe(`https://app.matrix-os.com/auth/gmail?state=${state}`);
    expect(launch.headers.get('cache-control')).toBe('no-store');
    expect(launch.headers.get('referrer-policy')).toBe('no-referrer');
    expect(launch.headers.get('set-cookie')).toBeNull();
    expect(oauth.authorization).not.toHaveBeenCalled();

    const session = await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: 'user_alice', handle: 'alice', gatewayUrl: 'https://app.matrix-os.com', sessionProvenance: 'clerk-browser' });
    const authorized = await app.request(launch.headers.get('location')!, {
      headers: { host: 'app.matrix-os.com', cookie: `matrix_app_session=${encodeURIComponent(session.token)}` },
    });
    expect(authorized.status).toBe(302);
    expect(oauth.authorization).toHaveBeenCalledWith(state, { userId: 'user_alice' });
    expect(new URL(authorized.headers.get('location')!).searchParams.get('redirect_uri')).toBe(`https://api.matrix-os.com${callback}`);
    const cookie = authorized.headers.get('set-cookie')!;
    expect(cookie).toContain(proofCookie);
    expect(cookie).toContain('HttpOnly'); expect(cookie).toContain('Secure'); expect(cookie).toContain('SameSite=Lax');
    expect(cookie).not.toMatch(/domain=/i);

    const returned = await app.request(`https://api.matrix-os.com${callback}?state=${state}&code=google-code&scope=mail&authuser=0`, {
      headers: { host: 'api.matrix-os.com' },
    });
    expect(returned.status).toBe(302);
    expect(returned.headers.get('location')).toBe(`https://app.matrix-os.com${callback}?state=${state}&code=google-code`);
    expect(returned.headers.get('referrer-policy')).toBe('no-referrer');
    expect(oauth.complete).not.toHaveBeenCalled();
    const completed = await app.request(returned.headers.get('location')!, { headers: { host: 'app.matrix-os.com', cookie: proofCookie } });
    expect(completed.status).toBe(200); expect(await completed.text()).toContain('Gmail connected');
    expect(oauth.complete).toHaveBeenCalledExactlyOnceWith(state, 'google-code', proof);
  });

  it('preserves cancellation and still rejects callbacks without the browser proof', async () => {
    const { app, oauth } = setup();
    const returned = await app.request(`https://api.matrix-os.com${callback}?state=${state}&error=access_denied`, { headers: { host: 'api.matrix-os.com' } });
    expect(returned.status).toBe(302);
    const target = returned.headers.get('location')!;
    expect((await app.request(target, { headers: { host: 'app.matrix-os.com' } })).status).toBe(403);
    expect(oauth.cancel).not.toHaveBeenCalled();
    expect((await app.request(target, { headers: { host: 'app.matrix-os.com', cookie: proofCookie } })).status).toBe(400);
    expect(oauth.cancel).toHaveBeenCalledExactlyOnceWith(state, proof);
    expect(oauth.complete).not.toHaveBeenCalled();
  });

  it('rejects malformed handoffs without reflecting their values or consuming OAuth state', async () => {
    const { app, oauth } = setup();
    for (const path of [
      '/auth/gmail?state=bad', `/auth/gmail?state=${state}&state=${state}`,
      `${callback}?state=${state}`, `${callback}?state=${state}&code=a&error=denied`,
      `${callback}?state=${state}&code=a&code=b`, `${callback}?state=${state}&code=bad%0Acode`,
      `${callback}?state=${state}&error=${'e'.repeat(129)}`,
    ]) {
      const response = await app.request(`https://api.matrix-os.com${path}`, { headers: { host: 'api.matrix-os.com' } });
      expect(response.status, path).toBe(400); expect(response.headers.get('location')).toBeNull();
      expect(await response.text()).not.toContain(state);
    }
    expect(oauth.authorization).not.toHaveBeenCalled(); expect(oauth.complete).not.toHaveBeenCalled();
  });

  it('does not trust an unverified forwarded host or redirect unrelated routes', async () => {
    const { app } = setup();
    for (const [path, method] of [[`/auth/gmail?state=${state}`, 'POST'], ['/auth/gmail/extra', 'GET'], ['/health', 'GET']]) {
      const response = await app.request(`https://api.matrix-os.com${path}`, { method, headers: { host: 'api.matrix-os.com' } });
      expect(response.headers.get('location')).toBeNull();
    }
    const forged = await app.request(`https://untrusted.example/auth/gmail?state=${state}`, {
      headers: { host: 'untrusted.example', 'x-forwarded-host': 'api.matrix-os.com' },
    });
    expect(forged.status).toBe(401); expect(forged.headers.get('location')).toBeNull();
  });

  it('preserves completion for a browser proof already established on the API host', async () => {
    const { app, oauth } = setup();
    const response = await app.request(`https://api.matrix-os.com${callback}?state=${state}&code=google-code`, {
      headers: { host: 'api.matrix-os.com', cookie: proofCookie },
    });
    expect(response.status).toBe(200);
    expect(oauth.complete).toHaveBeenCalledExactlyOnceWith(state, 'google-code', proof);
  });
});
