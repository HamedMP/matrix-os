import { describe, expect, it } from 'vitest';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createCustomerVpsTlsRoutes } from '../../packages/platform/src/customer-vps-tls-routes.js';
import { loadCustomerVpsPins, replaceMachineTlsPin } from '../../packages/platform/src/database/user-machine-tls.js';
import { buildPlatformRuntimeVerificationToken, buildPlatformSyncVerificationToken, buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { useCustomerVpsFixture } from './customer-vps-service-test-helper.js';

const secret = 'platform-secret-for-tls-pin-tests';
const [A, B, C] = ['a', 'b', 'c'].map((value) => value.repeat(64)) as [string, string, string];
const id = '6a0c4f8e-3b1d-4f2a-9c7e-1d2b3c4d5e6f';
const otherId = '7b0c4f8e-3b1d-4f2a-9c7e-1d2b3c4d5e6f';
const identity = { handle: 'pinned', machineId: id, runtimeSlot: 'primary' };
const ip = '8.8.4.4';

describe('customer VPS TLS pin enrollment', () => {
  let db: PlatformDB;
  useCustomerVpsFixture((value) => { db = value!; });
  const insert = (overrides: Partial<Parameters<typeof insertUserMachine>[1]> = {}) => insertUserMachine(db, {
    ...identity, clerkUserId: 'user_pinned', status: 'running', publicIPv4: ip, runtimeTokenEpoch: 2,
    provisionedAt: '2026-12-01T00:00:00.000Z', ...overrides,
  });
  const put = async (phase: string, spkiSha256: string, token = buildPlatformSyncVerificationToken(identity, secret, 2), machineId = id) =>
    (await createCustomerVpsTlsRoutes({ db, platformSecret: secret }).request(`/${machineId}/tls-pin`, {
      method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ phase, spkiSha256 }),
    })).status;

  it('enrolls once, then rotates with both keys accepted until promotion', async () => {
    await insert();
    expect(await loadCustomerVpsPins(db, ip)).toEqual([]);
    expect([await put('enroll', A), await put('enroll', A), await put('enroll', B)]).toEqual([200, 200, 409]);
    expect(await put('promote', B)).toBe(409);
    expect(await put('stage', B)).toBe(200);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([A, B]);
    expect(await put('promote', C)).toBe(409);
    expect([await put('promote', B), await put('promote', B)]).toEqual([200, 200]);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([B]);
  });

  it('refuses every credential that is not this machine\'s current sync token', async () => {
    await insert();
    for (const token of [buildPlatformVerificationToken('pinned', secret), buildPlatformRuntimeVerificationToken(identity, secret, 2),
      buildPlatformSyncVerificationToken(identity, secret, 1), buildPlatformSyncVerificationToken({ ...identity, machineId: otherId }, secret, 2), secret, '']) {
      expect(await put('enroll', A, token)).toBe(401);
    }
    expect(await put('enroll', A, undefined, otherId)).toBe(401);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([]);
  });

  it('rejects malformed pins and phases', async () => {
    await insert();
    expect([await put('enroll', 'A'.repeat(64)), await put('reset', A), await put('enroll', A, undefined, 'nope')]).toEqual([400, 400, 400]);
  });

  it('drops the old key when a machine registers again, and ignores deleted machines', async () => {
    await insert();
    await put('enroll', A); await put('stage', B);
    await replaceMachineTlsPin(db, id, C);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([C]);
    await replaceMachineTlsPin(db, id, null);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([]);
  });

  it('accepts no key for an address two active machines claim', async () => {
    await insert(); await put('enroll', A);
    await insert({ machineId: otherId, clerkUserId: 'user_other', handle: 'other' });
    expect(await loadCustomerVpsPins(db, ip)).toEqual([]);
  });
});
