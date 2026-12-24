import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../packages/platform/src/main.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { ensureGuardianState } from '../../packages/platform/src/database/onboarding-guardian.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { stubOrchestrator } from './proxy-routing-test-utils.js';

// Fault detected: the Guardian internal API mounted in createApp without its
// real auth (central service token, per-handle HMAC token), e.g. a dropped or
// stubbed verifyInternalToken, or central routes open when the token is unset.

const SERVICE_TOKEN = 'guardian-wiring-service-token-0123456789';
const PLATFORM_SECRET = 'guardian-wiring-platform-secret-0123456789';
const USER = 'user_guardian_wiring';

describe('guardian internal API through createApp', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await insertUserMachine(db, {
      machineId: 'm-wiring', clerkUserId: USER, handle: 'wiring', status: 'running',
      publicIPv4: '203.0.113.20', provisionedAt: '2026-12-01T09:00:00.000Z',
    });
    await ensureGuardianState(db, { clerkUserId: USER, now: new Date(), handle: 'wiring' });
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  function app(env: Record<string, string | undefined> = { GUARDIAN_SERVICE_TOKEN: SERVICE_TOKEN }, platformSecret: string | undefined = PLATFORM_SECRET) {
    return createApp({ db, env, platformSecret, orchestrator: stubOrchestrator() });
  }
  const get = (target: ReturnType<typeof app>, path: string, headers: Record<string, string> = {}) =>
    target.request(path, { headers });

  it('central routes require the exact GUARDIAN_SERVICE_TOKEN', async () => {
    const target = app();
    expect((await get(target, '/internal/guardian/stall-rules')).status).toBe(401);
    expect((await get(target, '/internal/guardian/stall-rules', { authorization: `Bearer ${'x'.repeat(40)}` })).status).toBe(401);
    // The per-handle VPS token is not a central credential.
    const vpsToken = buildPlatformVerificationToken('wiring', PLATFORM_SECRET);
    expect((await get(target, '/internal/guardian/users', { authorization: `Bearer ${vpsToken}` })).status).toBe(401);
    const ok = await get(target, '/internal/guardian/stall-rules', { authorization: `Bearer ${SERVICE_TOKEN}` });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
  });

  it('central routes answer 503 when GUARDIAN_SERVICE_TOKEN is unset or too short', async () => {
    expect((await get(app({}), '/internal/guardian/stall-rules', { authorization: `Bearer ${SERVICE_TOKEN}` })).status).toBe(503);
    expect((await get(app({ GUARDIAN_SERVICE_TOKEN: 'short' }), '/internal/guardian/users', { authorization: 'Bearer short' })).status).toBe(503);
  });

  it('VPS routes accept the real per-handle HMAC token and refuse others', async () => {
    const target = app();
    const token = buildPlatformVerificationToken('wiring', PLATFORM_SECRET);
    const ok = await get(target, '/internal/guardian/window', { 'x-matrix-handle': 'wiring', authorization: `Bearer ${token}` });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ windowEndsAt: expect.any(String) });
    // Another handle's token, the central token and a token signed with another secret are all refused.
    const otherHandle = buildPlatformVerificationToken('someone-else', PLATFORM_SECRET);
    for (const bearer of [otherHandle, SERVICE_TOKEN, buildPlatformVerificationToken('wiring', 'another-secret-0123456789-abcdef')]) {
      expect((await get(target, '/internal/guardian/window', { 'x-matrix-handle': 'wiring', authorization: `Bearer ${bearer}` })).status).toBe(401);
    }
    expect((await get(target, '/internal/guardian/window', { 'x-matrix-handle': 'wiring' })).status).toBe(401);
    // A valid token for a handle with no active machine has no owner.
    const orphan = buildPlatformVerificationToken('nobody', PLATFORM_SECRET);
    expect((await get(target, '/internal/guardian/window', { 'x-matrix-handle': 'nobody', authorization: `Bearer ${orphan}` })).status).toBe(403);
  });

  it('VPS routes answer 503 without a platform secret', async () => {
    const token = buildPlatformVerificationToken('wiring', PLATFORM_SECRET);
    const res = await get(app({ GUARDIAN_SERVICE_TOKEN: SERVICE_TOKEN }, ''), '/internal/guardian/window', { 'x-matrix-handle': 'wiring', authorization: `Bearer ${token}` });
    expect(res.status).toBe(503);
  });
});
