import { generateKeyPairSync } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestPlatformDb, destroyTestPlatformDb, type TestPlatformDb } from './platform-db-test-helper.js';
import { createAccountDeletionRoutes } from '../../packages/platform/src/account-deletion/routes.js';
import { createConfiguredAccountDeletionRuntime } from '../../packages/platform/src/account-deletion/wiring.js';

const objects = vi.hoisted(() => ({ listObjects: vi.fn(async () => ({ keys: [], nextCursor: null })), deleteObject: vi.fn(),
  abortOwnerMultipartUploads: vi.fn(), destroy: vi.fn(), getPresignedGetUrl: vi.fn() }));
vi.mock('../../packages/platform/src/account-deletion/storage.js', async (importOriginal) => ({
  ...await importOriginal<object>(), createAccountDeletionObjectStore: () => objects }));

const nativeClientId = 'com.matrixos.mobile';
const env = { ACCOUNT_DELETION_CONFIGURED: 'true', ACCOUNT_DELETION_ENABLED: 'true', ACCOUNT_DELETION_SECRET: 's'.repeat(32),
  CLERK_SECRET_KEY: 'clerk-secret', R2_ACCESS_KEY_ID: 'test', R2_SECRET_ACCESS_KEY: 'test', APPLE_TEAM_ID: 'PX4JL74Y2K',
  APPLE_KEY_ID: 'ABCDEF1234', APPLE_SERVICES_ID: 'web.matrix', APPLE_NATIVE_CLIENT_ID: nativeClientId,
  APPLE_PRIVATE_KEY: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString() };
/** Error body shape from https://clerk.com/docs/errors/backend-api */
const refusal = (status: number, code: string) => () =>
  Response.json({ errors: [{ message: 'provider text', long_message: 'provider detail', code }] }, { status });

describe('deleting an account created with native Sign in with Apple', () => {
  let fixture: TestPlatformDb;
  let apple: { idToken: string; jwk: object };
  beforeAll(async () => {
    fixture = await createTestPlatformDb();
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    apple = { jwk: { ...await exportJWK(publicKey), kid: 'apple', alg: 'RS256' },
      idToken: await new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: 'apple' }).setIssuer('https://appleid.apple.com')
        .setAudience(nativeClientId).setSubject('apple-subject').setIssuedAt().setExpirationTime('1h').sign(privateKey) };
  });
  afterAll(async () => { await destroyTestPlatformDb(fixture?.db); });
  afterEach(() => { vi.restoreAllMocks(); });

  /** Real routes, runtime, credential capture, preflight and job; only Clerk and Apple are stood in. */
  async function start(owner: string, grants: () => Response) {
    let metadata: Record<string, unknown> = {};
    const revoked: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === 'https://appleid.apple.com/auth/token') return Response.json({ refresh_token: 'native-refresh', id_token: apple.idToken });
      if (url === 'https://appleid.apple.com/auth/keys') return Response.json({ keys: [apple.jwk] });
      if (url === 'https://appleid.apple.com/auth/revoke') {
        revoked.push(new URLSearchParams(String(init?.body)).get('token')!);
        return new Response(null, { status: 200 });
      }
      const user = `https://api.clerk.com/v1/users/${owner}`;
      if (url.startsWith(`${user}/organization_memberships`)) return Response.json({ data: [], total_count: 0 });
      if (url === `${user}/oauth_access_tokens/oauth_apple`) return grants();
      if (url === `${user}/metadata`) {
        metadata = { ...metadata, ...JSON.parse(String(init?.body)).private_metadata };
        return Response.json({});
      }
      if (url === user) return Response.json(init?.method === 'DELETE' ? { deleted: true } : { private_metadata: metadata,
        external_accounts: [{ id: 'eac_1', provider: 'oauth_apple', provider_user_id: 'apple-subject' }] });
      throw new Error('unexpected outbound request');
    });
    const runtime = (await createConfiguredAccountDeletionRuntime({ db: fixture.db, env, backgroundWorkersEnabled: false }))!;
    const app = createAccountDeletionRoutes({ service: runtime.service, verify: async () => owner, newRequestsEnabled: true,
      registerAppleAuthorization: runtime.registerAppleAuthorization });
    const post = (path: string, body: unknown) => app.request(path, { method: 'POST', body: JSON.stringify(body),
      headers: { Authorization: 'Bearer valid', 'Content-Type': 'application/json' } });
    return { runtime, revoked,
      signIn: () => post('/api/account/apple-token', { code: 'native-code' }),
      requestDeletion: () => post('/api/account/delete', { confirm: true }),
      async eraseNow() {
        await sql`UPDATE account_deletion_jobs SET due_at='2020-01-01', next_attempt_at='2020-01-01' WHERE status='scheduled'`
          .execute(fixture.db.executor);
        await runtime.service.reconcile();
        return runtime.service.get(owner);
      } };
  }

  it.each([
    // What production Clerk answers for an account made with native Sign in with Apple.
    'oauth_missing_refresh_token',
    'oauth_missing_access_token',
  ])('accepts the request when Clerk answers %s, then revokes the captured credential', async (code) => {
    const account = await start(`user_nativenotoken_${code}`, refusal(422, code));
    expect((await account.signIn()).status).toBe(200);
    const response = await account.requestDeletion();
    expect(response.status).toBe(202);
    const status = await response.json();
    expect(status).toMatchObject({ status: 'scheduled', billingStopped: true });
    expect(status).not.toHaveProperty('manualAppleRevocationRequired');
    expect(await account.eraseNow()).toMatchObject({ status: 'completed' });
    expect(account.revoked).toEqual(['native-refresh']);
  });

  it.each([
    ['oauth_token_retrieval_error', 400, 'oauth_token_retrieval_error'],
    ['external_account_not_found', 404, 'external_account_not_found'],
    ['user_private_looking_code', 422, 'other'],
  ])('accepts the request and asks for a manual check when Clerk refuses with %s', async (code, status, logged) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const account = await start(`user_nativerefused_${code}`, refusal(status, code));
    await account.signIn();
    const response = await account.requestDeletion();
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ status: 'scheduled', manualAppleRevocationRequired: true });
    expect(warn.mock.calls).toEqual([['[account-deletion] Apple grant unavailable', `status=${status}`, `code=${logged}`]]);
    expect(await account.eraseNow()).toMatchObject({ status: 'completed' });
    expect(account.revoked).toEqual(['native-refresh']);
  });

  it.each(['oauth_missing_refresh_token', 'oauth_missing_access_token'])(
    'asks for manual revocation when Clerk answers %s and no Apple credential was captured', async (code) => {
    const account = await start(`user_nativenocredential_${code}`, refusal(422, code));
    const response = await account.requestDeletion();
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ status: 'scheduled', manualAppleRevocationRequired: true });
    expect(await account.eraseNow()).toMatchObject({ status: 'completed' });
    expect(account.revoked).toEqual([]);
  });

  it('accepts a Clerk token whose documented nullable expiry is null', async () => {
    const account = await start('user_nativenullexpiry', () => Response.json([{ object: 'oauth_access_token', token: 'opaque',
      external_account_id: 'eac_1', provider_user_id: 'apple-subject', provider: 'oauth_apple', public_metadata: {}, label: null,
      expires_at: null, id_token: apple.idToken }]));
    await account.signIn();
    const response = await account.requestDeletion();
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ manualAppleRevocationRequired: true });
  });

  it.each([
    ['an outage', () => new Response('upstream connect error', { status: 503 }), 503],
    ['a token refresh in progress', refusal(409, 'resource_locked'), 409],
    ['a rate limit', refusal(429, 'rate_limit_exceeded'), 429],
    ['a rejected server key', refusal(401, 'authentication_invalid'), 401],
    ['a refusal that did not come from Clerk', () => new Response('<html>Not Found</html>', { status: 404 }), 404],
  ])('still refuses on %s, and the log names the step without owner data', async (label, grants, upstream) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const owner = `user_nativeblocked_${upstream}`;
    const account = await start(owner, grants);
    await account.signIn();
    const response = await account.requestDeletion();
    expect(response.status, label).toBe(503);
    expect(await response.json()).toEqual({ error: 'Account deletion is unavailable. Please try again.' });
    expect(log.mock.calls).toEqual([['[account-deletion] request failed', 'stage=apple_grant_lookup',
      'error=IdentityRequestError', `upstream=${upstream}`]]);
    expect(await account.runtime.service.get(owner)).toMatchObject({ status: 'none' });
  });
});
