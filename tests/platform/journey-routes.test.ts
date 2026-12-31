import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createJourneyRoutes,
  createJourneyUserResolver,
} from '../../packages/platform/src/journey-routes.js';
import { CustomerVpsError } from '../../packages/platform/src/customer-vps-errors.js';
import { issueSyncJwt } from '../../packages/platform/src/sync-jwt.js';
import {
  getOnboardingFirstRun,
  claimCheckoutAttempt,
  insertUserMachine,
  upsertOnboardingFirstRun,
  upsertBillingOverride,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import {
  admitPrebillingIntent,
  authorizePrebillingIntent,
  createPrebillingIntent,
  markPrebillingPreparationFailed,
} from '../../packages/platform/src/prebilling-provisioning-store.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';
import { ensureGuardianState, getGuardianState } from '../../packages/platform/src/database/onboarding-guardian.js';

const SECRET = 'test-platform-jwt-secret-at-least-32-chars-long';
const APP_ORIGIN = 'https://app.matrix-os.com';

describe('platform/journey-routes', () => {
  let db: PlatformDB;
  beforeEach(async () => { ({ db } = await createTestPlatformDb()); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  function routes(overrides: Partial<Parameters<typeof createJourneyRoutes>[0]> = {}) {
    return createJourneyRoutes({
      db,
      resolveUserId: async () => 'user_123',
      provisionRuntime: vi.fn(async () => {}),
      // Per-handle verifier: accept the fixed token only for handle "alice".
      verifyInternalToken: (handle: string, token: string | undefined) =>
        handle === 'alice' && token === 'token-for-alice',
      // Handle "alice" is owned by user_123.
      resolveHandleOwner: async (handle: string) => (handle === 'alice' ? 'user_123' : null),
      appOrigin: APP_ORIGIN,
      maxProvisionAttempts: 3,
      now: () => new Date('2026-06-11T12:00:00.000Z'),
      ...overrides,
    });
  }

  describe('GET /api/journey', () => {
    it('401 when unauthenticated', async () => {
      const app = routes({ resolveUserId: async () => null });
      const res = await app.request('/api/journey');
      expect(res.status).toBe(401);
    });

    it('200 with phase + no-store for an authenticated user', async () => {
      const app = routes();
      const res = await app.request('/api/journey');
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = await res.json();
      expect(body.phase).toBe('plan_required');
      expect(body.nextAction.kind).toBe('open_plans');
    });

    it('validates runtimeSlot and derives progress for that slot', async () => {
      await upsertBillingOverride(db, {
        id: 'override-active', clerkUserId: 'user_123', planSlug: 'internal', status: 'active',
        maxRuntimeSlots: 2, includedRuntimeSlots: 2, addonRuntimeSlots: 0,
        defaultServerType: 'cpx32', allowedServerTypes: ['cpx32'], reason: 'test', createdBy: 'test',
        expiresAt: null, revokedAt: null, createdAt: '2026-06-11T00:00:00.000Z',
      });
      await insertUserMachine(db, {
        machineId: 'm-secondary', clerkUserId: 'user_123', handle: 'alice', runtimeSlot: 'studio',
        status: 'provisioning', provisionedAt: '2026-06-11T11:59:00.000Z',
      });
      const app = routes();

      const response = await app.request('/api/journey?runtimeSlot=studio');
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        phase: 'provisioning',
        progress: { stage: 'creating_server' },
      });

      const invalid = await app.request('/api/journey?runtimeSlot=Bad%20Slot!');
      expect(invalid.status).toBe(400);
      await expect(invalid.json()).resolves.toEqual({ error: 'Invalid request' });
      expect((await app.request('/api/journey?runtimeSlot=studio-')).status).toBe(400);
    });

    it('lets a running connected server through without a plan when it is asked about by its slot', async () => {
      const slot = 'owned-0a1b2c3d';
      await insertUserMachine(db, {
        machineId: 'm-primary', clerkUserId: 'user_123', handle: 'alice', runtimeSlot: 'primary',
        status: 'running', publicIPv4: '203.0.113.10', provisionedAt: '2026-06-01T00:00:00.000Z',
      });
      // Connected servers have no subscription of their own (spec 2707).
      await insertUserMachine(db, {
        machineId: '4f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f', clerkUserId: 'user_123', handle: 'alice', runtimeSlot: slot,
        provisioningClass: 'owned', substrate: 'owned', status: 'running',
        privateAddress: '0123456789abcdef.m.example.net', lastSeenAt: '2026-06-11T11:59:30.000Z',
        provisionedAt: '2026-06-10T00:00:00.000Z',
      });
      await upsertOnboardingFirstRun(db, { clerkUserId: 'user_123', completedAt: '2026-06-02T00:00:00.000Z', goal: null, source: 'gateway_ws' });
      const app = routes();

      const connected = await app.request(`/api/journey?runtimeSlot=${slot}`);
      expect(connected.status).toBe(200);
      expect(await connected.json()).toMatchObject({ phase: 'ready', nextAction: { kind: 'open_shell' } });
      // The account's own answer is unchanged: without a plan it still asks for one.
      expect((await (await app.request('/api/journey')).json()).phase).toBe('plan_required');
    });

    it('503 when a journey dependency fails (no phase guessing)', async () => {
      const app = routes({ resolveReadiness: async () => { throw new Error('readiness down'); } });
      const res = await app.request('/api/journey');
      expect(res.status).toBe(503);
      expect((await res.json()).error).toBe('journey_unavailable');
    });

    it('returns the identical contract for a sync-JWT bearer caller (CLI / native desktop path)', async () => {
      // The desktop app and CLI present a platform sync JWT, not a Clerk
      // session. The resolver must resolve it to the same clerkUserId, yielding
      // an identical journey contract.
      const { token } = await issueSyncJwt({
        secret: SECRET, clerkUserId: 'user_123', handle: 'alice', gatewayUrl: 'https://app.matrix-os.com',
      });
      const resolver = createJourneyUserResolver({ syncJwtSecret: SECRET });
      const app = routes({ resolveUserId: resolver });
      const res = await app.request('/api/journey', { headers: { authorization: `Bearer ${token}` } });
      expect(res.status).toBe(200);
      expect((await res.json()).phase).toBe('plan_required');
    });

    it('rejects a sync JWT signed with the wrong secret', async () => {
      const { token } = await issueSyncJwt({
        secret: 'a-different-secret-also-at-least-32-characters', clerkUserId: 'user_123', handle: 'alice', gatewayUrl: 'x',
      });
      const resolver = createJourneyUserResolver({ syncJwtSecret: SECRET });
      const app = routes({ resolveUserId: resolver });
      const res = await app.request('/api/journey', { headers: { authorization: `Bearer ${token}` } });
      expect(res.status).toBe(401);
    });
  });

  describe('POST /api/journey/retry-provision', () => {
    it('401 when unauthenticated', async () => {
      const app = routes({ resolveUserId: async () => null });
      const res = await app.request('/api/journey/retry-provision', { method: 'POST' });
      expect(res.status).toBe(401);
    });

    it('503 when provisioning is unavailable', async () => {
      const app = routes({ provisionRuntime: undefined });
      const res = await app.request('/api/journey/retry-provision', { method: 'POST' });
      expect(res.status).toBe(503);
    });

    it('converges on an in-flight machine without calling provision again', async () => {
      const provisionRuntime = vi.fn(async () => {});
      await insertUserMachine(db, {
        machineId: 'm-live', clerkUserId: 'user_123', handle: 'alice', status: 'provisioning',
        provisionedAt: '2026-06-11T11:59:00.000Z',
      });
      const app = routes({ provisionRuntime });
      const res = await app.request('/api/journey/retry-provision', { method: 'POST' });
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe('in_progress');
      expect(provisionRuntime).not.toHaveBeenCalled();
    });

    it('starts provisioning when there is no live machine', async () => {
      const provisionRuntime = vi.fn(async () => {});
      const app = routes({ provisionRuntime });
      const res = await app.request('/api/journey/retry-provision', { method: 'POST' });
      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe('started');
      expect(provisionRuntime).toHaveBeenCalledWith('user_123', 'primary');
    });

    it('retries the checkout-bound intent instead of starting legacy post-payment provisioning', async () => {
      await claimCheckoutAttempt(db, {
        id: 'checkout-1', clerkUserId: 'user_123', runtimeSlot: 'primary',
        planSlug: 'matrix_builder', billingInterval: 'monthly', regionSlug: 'region_fsn1',
        serverType: 'cpx32', developerTools: ['codex'], createdAt: '2026-06-11T11:55:00.000Z',
      });
      await createPrebillingIntent(db, {
        id: 'intent-1', checkoutAttemptId: 'checkout-1', clerkUserId: 'user_123', runtimeSlot: 'primary',
        planSlug: 'matrix_builder', billingInterval: 'monthly', regionSlug: 'region_fsn1',
        serverType: 'cpx32', developerTools: ['codex'], createdAt: '2026-06-11T11:55:00.000Z',
      });
      await admitPrebillingIntent(db, {
        intentId: 'intent-1', stripeSessionId: 'cs_1', stripeSessionExpiresAt: '2026-06-11T12:30:00.000Z',
        maxActive: 1,
        now: '2026-06-11T11:56:00.000Z',
      });
      await db.transaction((trx) => authorizePrebillingIntent(trx, {
        intentId: 'intent-1', clerkUserId: 'user_123', runtimeSlot: 'primary',
        now: '2026-06-11T11:57:00.000Z',
      }));
      await markPrebillingPreparationFailed(db, {
        intentId: 'intent-1', now: '2026-06-11T11:58:00.000Z', errorCode: 'provider_timeout',
      });
      const provisionRuntime = vi.fn(async () => {});
      const resumePrebillingPreparation = vi.fn(async () => true);
      const app = routes({ provisionRuntime, resumePrebillingPreparation });

      const res = await app.request('/api/journey/retry-provision', { method: 'POST' });

      expect(res.status).toBe(200);
      expect((await res.json()).status).toBe('started');
      expect(resumePrebillingPreparation).toHaveBeenCalledWith({
        intentId: 'intent-1', clerkUserId: 'user_123',
      });
      expect(provisionRuntime).not.toHaveBeenCalled();
    });

    it('maps billing_required to 402', async () => {
      const app = routes({
        provisionRuntime: async () => { throw new CustomerVpsError(402, 'billing_required', 'x'); },
      });
      const res = await app.request('/api/journey/retry-provision', { method: 'POST' });
      expect(res.status).toBe(402);
      expect((await res.json()).error).toBe('billing_required');
    });

    it('maps retry_exhausted to 409', async () => {
      const app = routes({
        provisionRuntime: async () => { throw new CustomerVpsError(409, 'retry_exhausted', 'x'); },
      });
      const res = await app.request('/api/journey/retry-provision', { method: 'POST' });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe('retry_exhausted');
    });

    it('400 on an invalid runtimeSlot', async () => {
      const app = routes();
      const res = await app.request('/api/journey/retry-provision', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runtimeSlot: 'Bad Slot!' }),
      });
      expect(res.status).toBe(400);
    });
  });

  describe('POST /internal/first-run', () => {
    const validBody = {
      clerkUserId: 'user_123', handle: 'alice', completedAt: '2026-06-11T11:00:00.000Z',
      goal: 'coding', steps: { api_key: 'skipped' }, source: 'gateway_ws',
    };

    it('401 without a valid internal token', async () => {
      const app = routes();
      const res = await app.request('/internal/first-run', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(validBody),
      });
      expect(res.status).toBe(401);
    });

    it('204 and upserts with a valid per-handle token', async () => {
      const app = routes();
      const res = await app.request('/internal/first-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer token-for-alice', 'x-matrix-handle': 'alice' },
        body: JSON.stringify(validBody),
      });
      expect(res.status).toBe(204);
      const row = await getOnboardingFirstRun(db, 'user_123');
      expect(row?.goal).toBe('coding');
      expect(row?.steps).toEqual({ api_key: 'skipped' });
    });

    it('401 when the token does not match the claimed handle', async () => {
      const app = routes();
      const res = await app.request('/internal/first-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer token-for-alice', 'x-matrix-handle': 'mallory' },
        body: JSON.stringify({ ...validBody, handle: 'mallory' }),
      });
      expect(res.status).toBe(401);
    });

    it('422 on an invalid body', async () => {
      const app = routes();
      const res = await app.request('/internal/first-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer token-for-alice', 'x-matrix-handle': 'alice' },
        body: JSON.stringify({ clerkUserId: 'user_123' }),
      });
      expect(res.status).toBe(422);
    });

    it('422 when the authenticated handle does not own the reported completion', async () => {
      const app = routes();
      const res = await app.request('/internal/first-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer token-for-alice', 'x-matrix-handle': 'alice' },
        body: JSON.stringify({ ...validBody, handle: 'someone-else' }),
      });
      expect(res.status).toBe(422);
    });

    it('403 when the submitted clerkUserId is not the handle owner (no journey hijack)', async () => {
      const app = routes();
      const res = await app.request('/internal/first-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer token-for-alice', 'x-matrix-handle': 'alice' },
        body: JSON.stringify({ ...validBody, clerkUserId: 'user_victim' }),
      });
      expect(res.status).toBe(403);
      expect(await getOnboardingFirstRun(db, 'user_victim')).toBeUndefined();
    });
  });

  describe('POST /internal/guardian/milestone', () => {
    const validBody = { handle: 'alice', clerkUserId: 'user_123', milestone: 'first_chat_ok', at: '2026-06-11T11:30:00.000Z' };
    const send = (app: ReturnType<typeof routes>, body: unknown, handle = 'alice') => app.request('/internal/guardian/milestone', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer token-for-alice', 'x-matrix-handle': handle },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

    it('204 and records first_chat_ok for the handle owner', async () => {
      await ensureGuardianState(db, { clerkUserId: 'user_123', now: new Date('2026-06-11T10:00:00.000Z') });
      const res = await send(routes(), validBody);
      expect(res.status).toBe(204);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect((await getGuardianState(db, 'user_123'))?.firstChatOkAt).toBe('2026-06-11T11:30:00.000Z');
    });

    it('stores server time for a reported time far in the future', async () => {
      await ensureGuardianState(db, { clerkUserId: 'user_123', now: new Date('2026-06-11T10:00:00.000Z') });
      expect((await send(routes(), { ...validBody, at: '2026-06-11T12:05:01.000Z' })).status).toBe(204);
      expect((await getGuardianState(db, 'user_123'))?.firstChatOkAt).toBe('2026-06-11T12:00:00.000Z');
    });

    it('stores server time for a reported time before the window started', async () => {
      await ensureGuardianState(db, { clerkUserId: 'user_123', now: new Date('2026-06-11T10:00:00.000Z') });
      expect((await send(routes(), { ...validBody, at: '2026-06-11T09:59:59.000Z' })).status).toBe(204);
      expect((await getGuardianState(db, 'user_123'))?.firstChatOkAt).toBe('2026-06-11T12:00:00.000Z');
    });

    it('accepts a reported time within the 5 minute skew', async () => {
      await ensureGuardianState(db, { clerkUserId: 'user_123', now: new Date('2026-06-11T10:00:00.000Z') });
      expect((await send(routes(), { ...validBody, at: '2026-06-11T12:04:00.000Z' })).status).toBe(204);
      expect((await getGuardianState(db, 'user_123'))?.firstChatOkAt).toBe('2026-06-11T12:04:00.000Z');
    });

    it('204 no-op for an owner the guardian does not track', async () => {
      const res = await send(routes(), validBody);
      expect(res.status).toBe(204);
      expect(await getGuardianState(db, 'user_123')).toBeUndefined();
    });

    it('401 without a valid per-handle token', async () => {
      const res = await routes().request('/internal/guardian/milestone', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(validBody),
      });
      expect(res.status).toBe(401);
    });

    it('awaits an async verifier, so an owned computer is accepted and a refused token is not', async () => {
      // Greptile review (#4020): owned computers present a machine-specific token
      // that only the async database-backed verifier can match.
      await ensureGuardianState(db, { clerkUserId: 'user_123', now: new Date('2026-06-11T10:00:00.000Z') });
      const app = routes({ verifyInternalToken: async (handle, token) => handle === 'alice' && token === 'owned-token' });
      expect((await send(app, validBody)).status).toBe(401);
      expect((await getGuardianState(db, 'user_123'))?.firstChatOkAt).toBeNull();
      const owned = await app.request('/internal/guardian/milestone', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer owned-token', 'x-matrix-handle': 'alice' },
        body: JSON.stringify(validBody),
      });
      expect(owned.status).toBe(204);
      expect((await getGuardianState(db, 'user_123'))?.firstChatOkAt).toBe('2026-06-11T11:30:00.000Z');
    });

    it('403 when the clerkUserId is not the handle owner', async () => {
      await ensureGuardianState(db, { clerkUserId: 'user_victim', now: new Date('2026-06-11T10:00:00.000Z') });
      const res = await send(routes(), { ...validBody, clerkUserId: 'user_victim' });
      expect(res.status).toBe(403);
      expect((await getGuardianState(db, 'user_victim'))?.firstChatOkAt).toBeNull();
    });

    it('422 on an unknown milestone, a handle mismatch or a non-Clerk user id', async () => {
      expect((await send(routes(), { ...validBody, milestone: 'paid' })).status).toBe(422);
      expect((await send(routes(), { ...validBody, handle: 'someone-else' })).status).toBe(422);
      expect((await send(routes({ resolveHandleOwner: async () => 'not-a-clerk-id' }), { ...validBody, clerkUserId: 'not-a-clerk-id' })).status).toBe(422);
    });

    it('413 for a body over 4 KB', async () => {
      const res = await send(routes(), JSON.stringify({ ...validBody, pad: 'x'.repeat(4096) }));
      expect(res.status).toBe(413);
    });

    it('503 with a generic error when the store fails', async () => {
      const broken = { ...db, executor: new Proxy({}, { get() { throw new Error('connection refused at /secret/path'); } }) };
      const res = await send(routes({ db: broken as PlatformDB }), validBody);
      expect(res.status).toBe(503);
      expect(JSON.stringify(await res.json())).not.toContain('secret');
    });
  });
});
