import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { verifyToken } from '@clerk/backend';
import { SignJWT } from 'jose';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { createApp } from '../../packages/platform/src/main.js';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { OWNED_MACHINE_LIMIT_PER_ACCOUNT } from '@matrix-os/contracts';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

const path = '/api/auth/owned-computers';
const owner = 'user_local_fixture';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwtKey = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const clerkAuth = createClerkAuth({ verifyToken: token => verifyToken(token, { jwtKey }) });
const fixtureEnv = { NODE_ENV: 'development', MATRIX_AUTH_ALLOW_INSECURE_DEV: '1', MATRIX_PLATFORM_DEV_OWNER: owner, CLERK_JWT_KEY: jwtKey };
let db: PlatformDB;
const mounted: ReturnType<typeof createApp>[] = [];
beforeAll(async () => { ({ db } = await createTestPlatformDb()); });
afterEach(async () => { await Promise.all(mounted.splice(0).map(app => app.shutdownStore?.())); });
afterAll(async () => { if (db) await destroyTestPlatformDb(db); });
function platform(env = fixtureEnv) {
  const app = createApp({ db, clerkAuth, env, orchestrator: stubOrchestrator(), platformSecret: 'fixture-platform-secret' });
  mounted.push(app);
  return app;
}
async function headers(subject = owner) {
  const token = await new SignJWT({ sid: 'sess_fixture', nbf: Math.floor(Date.now() / 1000) - 5 })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'ins_fixture' }).setIssuer('https://clerk.studio-v2.dev')
    .setSubject(subject).setIssuedAt().setExpirationTime('5m').sign(privateKey);
  return { authorization: `Bearer ${token}` };
}
it('lists the signed dev door owner inventory when tunnel enrollment is disabled', async () => {
  for (const [subject, handle] of [[owner, 'local'], ['user_different', 'other']]) {
    const machineId = randomUUID();
    await db.transaction(async trx => {
      await insertUserMachine(trx, { machineId, clerkUserId: subject, handle, runtimeSlot: `owned-${machineId.slice(0, 8)}`,
        substrate: 'owned', provisioningClass: 'owned', status: 'running', provisionedAt: new Date().toISOString() });
      await trx.executor.insertInto('owned_machine_links').values({ machine_id: machineId, clerk_user_id: subject, display_name: handle }).execute();
    });
  }
  const response = await platform().request(path, { headers: await headers() });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.json()).toEqual({ computers: [expect.objectContaining({ name: 'local' })], limit: OWNED_MACHINE_LIMIT_PER_ACCOUNT });
});
it('requires the configured verified owner and exposes no dev write or production fallback', async () => {
  const app = platform();
  const refused: HeadersInit[] = [{}, { authorization: 'Bearer invalid' }, await headers('user_different')];
  for (const requestHeaders of refused) {
    expect((await app.request(path, { headers: requestHeaders })).status).toBe(401);
  }
  const signed = await headers();
  expect((await app.request(`${path}/00000000-0000-4000-8000-000000000001`, { method: 'DELETE', headers: signed })).ok).toBe(false);
  for (const env of [{ ...fixtureEnv, NODE_ENV: 'production' }, { ...fixtureEnv, MATRIX_AUTH_ALLOW_INSECURE_DEV: '0' }]) {
    expect((await platform(env).request(path, { headers: signed })).ok).toBe(false);
  }
});
