import { createHash } from 'node:crypto';
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from '@matrix-os/contracts';
import { RABBIT_TEMPLATE_SESSION_HEADER, type RabbitTemplateSessionTuple } from '@matrix-os/contracts/rabbits';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createClerkAuth } from '../../packages/platform/src/clerk-auth.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createApp } from '../../packages/platform/src/main.js';
import { buildPlatformSyncVerificationToken, buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { attachRabbitTemplateSessionProof, createRabbitTemplateSessionRoutes } from '../../packages/platform/src/rabbit-template-sessions.js';
import type { AppDomainIdentity } from '../../packages/platform/src/session-routing-identity.js';
import { buildForwardedProxyHeaders } from '../../packages/platform/src/session-routing-proxy.js';
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

const secret = 'platform-secret-only-for-rabbit-fixture-tests';
const now = 1_800_000_000_000;
const clock = () => now;
const machine = {
  handle: 'rabbit-tests', machineId: '4a246173-924a-4c36-b7cd-ea993a5a491a', runtimeSlot: 'primary',
  clerkUserId: 'user_rabbit_tests', status: 'running' as const, runtimeTokenEpoch: 5,
  publicIPv4: '203.0.113.20', imageVersion: 'dev', serverType: 'cpx22', hetznerServerId: 105,
};
const sibling = { ...machine, runtimeSlot: 'owned-f899f1d3', machineId: 'db659b04-6376-4b9d-a8af-24182664a8a6', hetznerServerId: 106 };
const browser: AppDomainIdentity = { handle: machine.handle, userId: machine.clerkUserId, source: 'auth',
  sessionProvenance: 'clerk-browser', verifiedHumanBrowserExpiresAt: now / 1000 + 30 };
const device: AppDomainIdentity = { handle: machine.handle, userId: machine.clerkUserId, runtimeSlot: machine.runtimeSlot,
  source: 'auth', sessionProvenance: 'clerk-device', sessionExpiresAt: now / 1000 + 100,
  verifiedHumanDevice: { client: 'matrix-os-desktop', expiresAt: now / 1000 + 100 } };
const file = new Blob(['schemaVersion: 1\nname: 🎁  \n']);
const importUrl = 'http://runtime.test/api/rabbits/templates/import-file?clientRequestId=req_a%2B1';

async function routed(identity = browser, upstream = importUrl, rawBody: Blob | undefined = file, method = 'POST') {
  const headers = buildForwardedProxyHeaders({ [RABBIT_TEMPLATE_SESSION_HEADER]: 'untrusted' });
  await attachRabbitTemplateSessionProof(headers, { method, upstream, body: rawBody, identity, machine, platformSecret: secret, now: clock });
  return headers.get(RABBIT_TEMPLATE_SESSION_HEADER);
}

describe('rabbit template session proof on the internal platform route', () => {
  let db: PlatformDB;
  let tuple: RabbitTemplateSessionTuple;
  beforeAll(async () => {
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, { ...machine, provisionedAt: new Date().toISOString() });
    await insertUserMachine(db, { ...sibling, provisionedAt: new Date().toISOString() });
    tuple = { ownerId: machine.clerkUserId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot,
      method: 'POST', path: new URL(importUrl).pathname, query: new URL(importUrl).search,
      bodySha256: createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex') };
  }, 30_000);
  afterAll(async () => { if (db) await destroyTestPlatformDb(db); });

  function verify(proof: string | null, expected = tuple, options: { token?: string; slot?: string; time?: number } = {}) {
    const app = createRabbitTemplateSessionRoutes({ db, platformSecret: secret, now: () => options.time ?? now });
    const headers = new Headers({
      authorization: `Bearer ${options.token ?? buildPlatformSyncVerificationToken(machine, secret, machine.runtimeTokenEpoch)}`,
      'content-type': 'application/json',
    });
    if (proof) headers.set(RABBIT_TEMPLATE_SESSION_HEADER, proof);
    return app.request(`/internal/containers/${machine.handle}/rabbit-template-sessions/verify?runtimeSlot=${options.slot ?? machine.runtimeSlot}`,
      { method: 'POST', headers, body: JSON.stringify(expected) });
  }

  it('authenticates the matching machine and binds the raw body, forwarded query and shorter browser expiry', async () => {
    const reply = await verify(await routed());
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toContain('no-store');
    expect(await reply.json()).toEqual({ verified: { ...tuple, expiresAt: now + 30_000 } });
  });

  it('accepts a positively proven native session on its selected slot with capped expiry', async () => {
    const reply = await verify(await routed(device));
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ verified: { ...tuple, expiresAt: now + 60_000 } });
  });

  it('strips injected proofs and leaves service, CLI, preview actors and nonmatching paths without proof', async () => {
    for (const identity of [
      { ...browser, sessionProvenance: undefined, verifiedSyncBearer: true },
      { ...device, verifiedHumanDevice: undefined },
      { ...device, runtimeSlot: sibling.runtimeSlot },
      { ...browser, userId: 'other_owner' },
      { ...browser, source: 'static-route' as const },
      { ...browser, verifiedHumanBrowserExpiresAt: now / 1000 },
    ]) expect(await routed(identity)).toBeNull();
    expect(await routed(browser, `${importUrl}/extra`, file, 'PATCH')).toBeNull();
    expect(await (await verify('untrusted')).status).toBe(403);
  });

  it('rejects a proof for altered query, bytes, operation, machine, expiry or bearer epoch', async () => {
    const proof = await routed();
    const attempts = [
      verify(proof, { ...tuple, query: '?clientRequestId=req_a+1' }),
      verify(proof, { ...tuple, bodySha256: '0'.repeat(64) }),
      verify(proof, { ...tuple, path: '/api/rabbits/templates/import-link' }),
      verify(proof, { ...tuple, machineId: sibling.machineId }),
      verify(proof, tuple, { time: now + 30_000 }),
      verify(proof, tuple, { token: buildPlatformSyncVerificationToken(machine, secret, 4) }),
      verify(proof, tuple, { token: buildPlatformVerificationToken(machine.handle, secret) }),
      verify(proof, tuple, { slot: sibling.runtimeSlot, token: buildPlatformSyncVerificationToken(sibling, secret, 5) }),
    ];
    expect((await Promise.all(attempts)).map((reply) => reply.status)).toEqual(Array(8).fill(403));
  });

  it('binds the GET export to the hash of empty bytes', async () => {
    const path = '/api/rabbits/bot_matrixrabbit/template';
    const proof = await routed(browser, `http://runtime.test${path}`, undefined, 'GET');
    const expected = { ...tuple, method: 'GET' as const, path, query: '', bodySha256: createHash('sha256').digest('hex') };
    expect((await verify(proof, expected)).status).toBe(200);
  });

  it('returns a non-cacheable REST 401 for unsigned or expired template requests on a selected runtime', async () => {
    vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'pk_test_rabbit_fixture');
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: secret,
      clerkAuth: createClerkAuth({ verifyToken: async () => { throw new Error('Expired test session'); } }) });
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response('<p>Sign in</p>', { headers: { 'content-type': 'text/html' } }));
    const prefix = `/vm/${machine.handle}/~runtime/primary`;
    const exportPath = '/api/rabbits/bot_matrixrabbit/template';
    const routes = [
      ['GET', exportPath],
      ['POST', `${exportPath}/publish`],
      ['POST', `${tuple.path}${tuple.query}`],
      ['POST', '/api/rabbits/templates/import-link'],
    ] as const;
    try {
      for (const cookie of ['', '__session=expired-browser-session']) {
        const headers = { host: 'app.matrix-os.com', accept: 'application/json', cookie };
        for (const routePrefix of [prefix, '']) {
          for (const [method, path] of routes) {
            const response = await app.request(`${routePrefix}${path}`, { method, headers });
            expect(response.status, `${method} ${routePrefix}${path}`).toBe(401);
            expect(response.headers.get('cache-control')).toContain('no-store');
            expect(await response.json()).toEqual({ error: 'Unauthorized' });
          }
        }
      }
      expect(upstream).not.toHaveBeenCalled();

      for (const [method, path] of [
        ['GET', '/'],
        ['GET', `${exportPath}/extra`],
        ['POST', exportPath],
      ]) {
        const response = await app.request(`${prefix}${path}`, { method, headers: { host: 'app.matrix-os.com' } });
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toContain('text/html');
      }
    } finally {
      upstream.mockRestore();
      await app.shutdownPostHog();
      vi.unstubAllEnvs();
    }
  });

  it('verifies the bound browser machine for transfer and draft calls before forwarding runtime credentials', async () => {
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: secret,
      clerkAuth: createClerkAuth({ verifyToken: async token => {
        if (token !== 'browser-owner') throw new Error('Invalid test token');
        return { sub: machine.clerkUserId, sid: 'sess_fixture', exp: Math.floor(Date.now() / 1000) + 35 };
      } }) });
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ upstream: 'fixture' }));
    const scope = { ownerId: machine.clerkUserId, machineId: machine.machineId, runtimeSlot: machine.runtimeSlot };
    const target = encodeChatExpectedTargetHeader(scope);
    const prefix = `/vm/${machine.handle}/~runtime/${machine.runtimeSlot}`;
    const send = (path: string, method: string, expected: string) => app.request(`${prefix}${path}`, { method, headers: {
      host: 'app.matrix-os.com', authorization: 'Bearer browser-owner', [CHAT_EXPECTED_TARGET_HEADER]: expected,
      cookie: 'matrix_app_session__another-computer=ambient-session',
    } });
    try {
      for (const [path, method] of [
        [tuple.path, 'POST'],
        ['/api/v1/rabbits.drafts.update', 'POST'],
        ['/api/v1/rabbits.life_events.list', 'POST'],
        ['/api/system/info', 'GET'],
      ]) {
        for (const wrong of [{ ...scope, ownerId: 'other_owner' }, { ...scope, machineId: sibling.machineId }, { ...scope, runtimeSlot: sibling.runtimeSlot }]) {
          expect((await send(path!, method!, encodeChatExpectedTargetHeader(wrong))).status).toBe(403);
        }
      }
      const cookieOnly = await app.request(`${prefix}/api/system/info`, { headers: {
        host: 'app.matrix-os.com', cookie: '__session=browser-owner', [CHAT_EXPECTED_TARGET_HEADER]: target,
      } });
      expect(cookieOnly.status).toBe(403);
      expect(upstream).not.toHaveBeenCalled();
      const verified = await send('/api/system/info', 'GET', target);
      expect(verified.headers.get(CHAT_EXPECTED_TARGET_HEADER)).toBe(target);
      expect(verified.headers.get('cache-control')).toContain('no-store');
      const reply = await send(`${tuple.path}${tuple.query}`, 'POST', target);
      expect(reply.status).toBe(200);
      const headers = new Headers(upstream.mock.lastCall?.[1]?.headers);
      expect(headers.get('authorization')).toBeTruthy();
      expect(headers.get('authorization')).not.toBe('Bearer browser-owner');
      expect(headers.has('cookie')).toBe(false);
      expect(headers.has(CHAT_EXPECTED_TARGET_HEADER)).toBe(false);
      expect(headers.get(RABBIT_TEMPLATE_SESSION_HEADER)).toBeTruthy();
    } finally {
      upstream.mockRestore();
      await app.shutdownPostHog();
    }
  });

  it('mints through the real selected-runtime and implicit routes and verifies through the platform mount', async () => {
    const jwtSecret = 'synthetic-signed-routing-secret-for-rabbit-fixture';
    vi.stubEnv('PLATFORM_JWT_SECRET', jwtSecret);
    const app = createApp({ db, orchestrator: stubOrchestrator(), platformSecret: secret,
      clerkAuth: createClerkAuth({ verifyToken: async token => {
        if (token !== 'browser-owner') throw new Error('Invalid test token');
        return { sub: machine.clerkUserId, sid: 'sess_fixture', exp: Math.floor(Date.now() / 1000) + 35 };
      } }) });
    const received = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ upstream: 'fixture' }));
    const send = async (prefix: string, token: string) => {
      received.mockClear();
      const response = await app.request(`${prefix}${tuple.path}${tuple.query}`, {
        method: 'POST', headers: { host: 'app.matrix-os.com', authorization: `Bearer ${token}`,
          [RABBIT_TEMPLATE_SESSION_HEADER]: 'untrusted' }, body: file,
      });
      expect(response.status).toBe(200);
      expect(received).toHaveBeenCalledOnce();
      const [upstream, forwarded] = received.mock.calls[0]!;
      expect(new URL(String(upstream)).search).toBe(tuple.query);
      return new Headers(forwarded?.headers).get(RABBIT_TEMPLATE_SESSION_HEADER);
    };
    try {
      for (const prefix of [`/vm/${machine.handle}/~runtime/primary`, '']) {
        const proof = await send(prefix, 'browser-owner');
        expect(proof).toBeTruthy();
        const response = await app.request(`/internal/containers/${machine.handle}/rabbit-template-sessions/verify?runtimeSlot=primary`, {
          method: 'POST', headers: { authorization: `Bearer ${buildPlatformSyncVerificationToken(machine, secret, 5)}`,
            [RABBIT_TEMPLATE_SESSION_HEADER]: proof!, 'content-type': 'application/json' }, body: JSON.stringify(tuple),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ verified: tuple });
      }
      const runtimeSession = { secret: jwtSecret, clerkUserId: machine.clerkUserId, handle: machine.handle,
        gatewayUrl: 'https://app.matrix-os.com', runtimeSlot: 'primary', expiresInSec: 300 };
      const service = await issueSyncJwt(runtimeSession);
      expect(await send(`/vm/${machine.handle}/~runtime/primary`, service.token)).toBeNull();
      const native = await issueSyncJwt({ ...runtimeSession, sessionProvenance: 'clerk-device',
        client: 'matrix-os-desktop', verified_human_device: true });
      expect(await send(`/vm/${machine.handle}/~runtime/primary`, native.token)).toBeTruthy();
    } finally {
      received.mockRestore();
      await app.shutdownPostHog();
      vi.unstubAllEnvs();
    }
  });
});
