import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('keeps an acknowledged staged key when a second rotation starts', async () => {
    await insert(); await put('enroll', A);
    expect([await put('stage', B), await put('stage', B), await put('stage', C)]).toEqual([200, 200, 409]);
    expect(await loadCustomerVpsPins(db, ip)).toEqual([A, B]);
    expect(await put('promote', B)).toBe(200);
    expect(await put('stage', C)).toBe(200);
  });

  it('answers 413 when a body without a declared length is too large', async () => {
    await insert();
    const body = new Blob(['{"phase":"', 'x'.repeat(5_000), '"}']).stream();
    const request = new Request(`http://platform/${id}/tls-pin`, { method: 'PUT', body, duplex: 'half',
      headers: { authorization: `Bearer ${buildPlatformSyncVerificationToken(identity, secret, 2)}` } } as RequestInit);
    expect((await createCustomerVpsTlsRoutes({ db, platformSecret: secret }).request(request)).status).toBe(413);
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

  it('keeps accepting the old machine\'s key at its address while a recovery routes there', async () => {
    const replacementIp = '9.9.9.9';
    await insert(); await put('enroll', A);
    // As the recovery leaves the row: routed to the old address, the replacement not yet registered.
    await db.executor.updateTable('user_machines').set({
      status: 'recovering', recovery_old_server_id: 41, recovery_old_public_ipv4: ip, public_ipv4: replacementIp,
    }).where('machine_id', '=', id).execute();
    expect(await loadCustomerVpsPins(db, ip)).toEqual([A]);
    expect(await loadCustomerVpsPins(db, replacementIp)).toEqual([]);
    await db.executor.updateTable('user_machines').set({ recovery_old_server_id: null }).where('machine_id', '=', id).execute();
    expect(await loadCustomerVpsPins(db, ip)).toEqual([]);
  });

  describe('operator reset', () => {
    afterEach(() => { vi.restoreAllMocks(); });
    const reset = async (body: string, token = secret, machineId = id, platformSecret = secret) =>
      (await createCustomerVpsTlsRoutes({ db, platformSecret }).request(`/${machineId}/tls-pin`, {
        method: 'DELETE', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body,
      })).status;
    const reason = JSON.stringify({ reason: 'key lost\nforged line' });

    it('clears both keys, records one audit line and lets the machine enroll again', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      await insert(); await put('enroll', A); await put('stage', B);
      expect(await reset(reason)).toBe(200);
      expect(await loadCustomerVpsPins(db, ip)).toEqual([]);
      expect(info).toHaveBeenCalledTimes(1);
      expect(info.mock.calls[0]!.join(' ')).toContain(id);
      expect(info.mock.calls[0]!.join(' ')).toContain('key lost\\nforged line');
      expect(await put('enroll', C)).toBe(200);
    });

    it('refuses every credential except the platform secret', async () => {
      await insert(); await put('enroll', A);
      for (const token of [buildPlatformSyncVerificationToken(identity, secret, 2), buildPlatformVerificationToken('pinned', secret),
        buildPlatformRuntimeVerificationToken(identity, secret, 2), '']) expect(await reset(reason, token)).toBe(401);
      expect(await reset(reason, '', id, '')).toBe(503);
      expect(await loadCustomerVpsPins(db, ip)).toEqual([A]);
    });

    it('needs a bounded reason and an active machine', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
      await insert(); await put('enroll', A);
      expect([await reset(''), await reset('{}'), await reset('{"reason":"  "}'), await reset(JSON.stringify({ reason: 'x'.repeat(501) })),
        await reset(reason, secret, 'nope')]).toEqual([400, 400, 400, 400, 400]);
      expect(await reset(JSON.stringify({ reason: 'x'.repeat(5_000) }))).toBe(413);
      expect(await reset(reason, secret, otherId)).toBe(404);
      expect(await loadCustomerVpsPins(db, ip)).toEqual([A]);
      expect(info).not.toHaveBeenCalled();
    });
  });
});
