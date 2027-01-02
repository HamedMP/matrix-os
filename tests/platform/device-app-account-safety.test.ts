import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { createDeviceAppGrants } from '../../packages/platform/src/device-app-grants.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createApp } from '../../packages/platform/src/main.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

const JWT_SECRET = 'test-secret-at-least-32-characters-long';
const signingKey = Buffer.from('device-app-webhook-signing-key-1234567890');
const MINUTE = 60_000;

/** Made-up Clerk events, signed as Clerk signs them, on the real routes and database. */
describe('what ends the month-long sign-in from the Matrix account (spec 2803)', () => {
  let db: PlatformDB;
  let app: ReturnType<typeof createApp>;
  let grants: ReturnType<typeof createDeviceAppGrants>;
  const revokeSession = vi.fn(async () => undefined);

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    revokeSession.mockClear();
    vi.stubEnv('PLATFORM_JWT_SECRET', JWT_SECRET);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
    app = createApp({
      db, orchestrator: stubOrchestrator(), platformSecret: 'platform-secret-123',
      clerkAuth: createClerkAuth({ revokeSession, verifyToken: async (token) => {
        if (token === 'clerk-alice') return { sub: 'user_alice', sid: 'sess_laptop' };
        throw new Error('invalid clerk token');
      } }),
      accountDeletion: { service: { schedule: vi.fn(async () => ({ status: 'scheduled' })) } } as never,
      env: { ...process.env, CLERK_USER_WEBHOOK_SIGNING_SECRET: `whsec_${signingKey.toString('base64')}`,
        ACCOUNT_DELETION_SECRET: 'device-app-webhook-test-secret-123456' },
    });
    grants = createDeviceAppGrants({ db, jwtSecret: JWT_SECRET, env: {} });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await destroyTestPlatformDb(db);
  });

  let sent = 0;
  async function clerk(type: string, data: Record<string, unknown>, at = Date.now()) {
    const id = `evt_${++sent}`, body = JSON.stringify({ type, object: 'event', timestamp: at, data });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', signingKey).update(`${id}.${timestamp}.${body}`).digest('base64');
    const response = await app.request('/webhooks/clerk/users', { method: 'POST', body,
      headers: { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': `v1,${signature}` } });
    expect(response.status).toBe(200);
  }
  const session = (id: string, user = 'user_alice') => ({ id, user_id: user, object: 'session' });
  const works = async (token: string) => (await grants.authorize(`Bearer ${token}`)).kind === 'allowed';

  it('ends when a session is ended from another device', async () => {
    const mine = await grants.issue('user_alice'), other = await grants.issue('user_bob');
    await clerk('session.revoked', session('sess_phone'));
    expect([await works(mine.accessToken), await works(other.accessToken)]).toEqual([false, true]);
    expect(await grants.renew(mine.renewalToken, 'n'.repeat(43))).toBeNull();
  });

  it('goes on after signing out of Matrix, which ends the session at Clerk too', async () => {
    const mine = await grants.issue('user_alice');
    const out = await app.request('/api/auth/app-session', { method: 'DELETE', headers: { authorization: 'Bearer clerk-alice' } });
    expect(out.status).toBe(200);
    expect(revokeSession).toHaveBeenCalledWith('sess_laptop');
    await clerk('session.revoked', session('sess_laptop'));
    await clerk('session.revoked', session('sess_laptop'));
    expect(await works(mine.accessToken)).toBe(true);
  });

  it('goes on when a session is signed out at Clerk or runs out', async () => {
    const mine = await grants.issue('user_alice');
    for (const type of ['session.ended', 'session.removed', 'session.created']) await clerk(type, session(`sess_${type.slice(8)}`));
    expect(await works(mine.accessToken)).toBe(true);
  });

  it('ends when the password changes, and a sign-in after that goes on', async () => {
    const before = await grants.issue('user_alice');
    const changed = Date.now() + 1;
    const after = await createDeviceAppGrants({ db, jwtSecret: JWT_SECRET, env: {}, now: () => changed + MINUTE }).issue('user_alice');
    const user = { id: 'user_alice', banned: false, locked: false, password_last_updated_at: changed };
    await clerk('user.updated', user);
    await clerk('user.updated', { ...user, first_name: 'Alice' });
    const left = await grants.list('user_alice');
    expect(left).toHaveLength(1);
    expect(left[0]!.expiresAt).toBe(after.grantExpiresAt);
    expect(await works(before.accessToken)).toBe(false);
  });

  it('goes on when something else in the account changes', async () => {
    const mine = await grants.issue('user_alice');
    for (const password of [Date.now() - MINUTE, null, undefined, 'yesterday']) {
      await clerk('user.updated', { id: 'user_alice', first_name: 'Alice', password_last_updated_at: password });
    }
    expect(await works(mine.accessToken)).toBe(true);
  });

  it('leaves a sign-in alone that is newer than the event, when Clerk sends it late', async () => {
    const mine = await grants.issue('user_alice');
    await clerk('session.revoked', session('sess_phone'), Date.now() - 5 * MINUTE);
    expect(await works(mine.accessToken)).toBe(true);
  });

  it('takes back a yes that the app has not picked up yet', async () => {
    const code = (device: string, client: string | null) => ({ device_code: device, user_code: device, clerk_user_id: 'user_alice',
      runtime_slot: null, runtime_handle: null, expires_at: Date.now() + MINUTE, last_polled_at: null, created_at: Date.now() - MINUTE, app_client: client });
    await db.executor.insertInto('device_codes').values([code('BCDFGHJK', 'matrix-make'), code('KJHGFDCB', null)]).execute();
    await clerk('session.revoked', session('sess_phone'));
    expect(await db.executor.selectFrom('device_codes').select('device_code').execute()).toEqual([{ device_code: 'KJHGFDCB' }]);
  });
});
