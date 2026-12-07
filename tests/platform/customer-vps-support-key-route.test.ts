import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { createCustomerVpsRoutes } from '../../packages/platform/src/customer-vps-routes.js';
import { CustomerVpsError } from '../../packages/platform/src/customer-vps-errors.js';
import { buildPlatformVerificationToken } from '../../packages/platform/src/platform-token.js';
import { SUPPORT_PUBLIC_KEY_FIXTURE } from './support-public-key-fixture.js';

// Fault detected: a VPS installing a support key the platform no longer
// authorizes (ENG-694), or another machine reading through this route.
const platformSecret = 'platform-secret';
const machineId = '3f0c1f5e-6f2b-4c36-9d1c-0a7c5a0f9b11';
const otherMachineId = '9f05824c-8d0a-4d83-9cb4-b312d43ff112';
const machineToken = buildPlatformVerificationToken('alice', platformSecret);

type Deps = Parameters<typeof createCustomerVpsRoutes>[0];

function createApp(options: { supportPublicKey?: string; deletedAt?: string | null; platformSecret?: string } = {}) {
  const status = vi.fn(async (id: string) => {
    if (id === machineId) return { handle: 'alice', deletedAt: options.deletedAt ?? null };
    if (id === otherMachineId) return { handle: 'bob', deletedAt: null };
    throw new CustomerVpsError(404, 'not_found', 'Machine not found');
  });
  const app = new Hono();
  app.route('/vps', createCustomerVpsRoutes({
    service: { status } as unknown as Deps['service'],
    platformSecret: options.platformSecret ?? platformSecret,
    supportPublicKey: 'supportPublicKey' in options ? options.supportPublicKey : SUPPORT_PUBLIC_KEY_FIXTURE,
  }));
  return { app, status };
}

function get(app: Hono, id: string, token?: string) {
  return app.request(`/vps/${id}/support-key`, token ? { headers: { authorization: `Bearer ${token}` } } : {});
}

describe('GET /vps/:machineId/support-key', () => {
  it('returns the currently authorized support key to the machine that asks', async () => {
    const { app } = createApp();
    const res = await get(app, machineId, machineToken);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.json()).toEqual({ publicKey: SUPPORT_PUBLIC_KEY_FIXTURE });
  });

  it('requires the machine credential and never looks the machine up without one', async () => {
    const { app, status } = createApp();
    expect((await get(app, machineId)).status).toBe(401);
    expect(status).not.toHaveBeenCalled();
    expect((await get(app, machineId, 'not-the-token')).status).toBe(401);
    expect((await get(app, machineId, platformSecret)).status).toBe(401);
  });

  it('rejects another machine credential and unknown or deleted machines alike', async () => {
    const { app } = createApp();
    expect((await get(app, otherMachineId, machineToken)).status).toBe(401);
    expect((await get(app, '00000000-0000-4000-8000-000000000000', machineToken)).status).toBe(401);
    const deleted = createApp({ deletedAt: '2026-11-01T00:00:00.000Z' });
    expect((await get(deleted.app, machineId, machineToken)).status).toBe(401);
  });

  it('validates the machine id before any lookup', async () => {
    const { app, status } = createApp();
    expect((await get(app, 'not-a-uuid', machineToken)).status).toBe(400);
    expect(status).not.toHaveBeenCalled();
  });

  it('says explicitly that no key is authorized when none is configured or it is invalid', async () => {
    for (const supportPublicKey of [undefined, '', 'ssh-rsa AAAA operator']) {
      const { app } = createApp({ supportPublicKey });
      const res = await get(app, machineId, machineToken);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ publicKey: null });
    }
  });

  it('returns a generic error when the platform secret is not configured', async () => {
    const { app } = createApp({ platformSecret: '' });
    const res = await get(app, machineId, machineToken);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toMatch(/secret|PLATFORM/i);
  });

  it('does not leak lookup failures', async () => {
    const app = new Hono();
    app.route('/vps', createCustomerVpsRoutes({
      service: { status: async () => { throw new Error('connect ECONNREFUSED postgres:5432'); } } as unknown as Deps['service'],
      platformSecret,
      supportPublicKey: SUPPORT_PUBLIC_KEY_FIXTURE,
    }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await get(app, machineId, machineToken);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('postgres');
  });
});
