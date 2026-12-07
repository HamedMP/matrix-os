import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { HostdCreateVmRequest } from '@matrix-os/contracts';
import { getUserMachine, insertUserMachine, upsertHostBundleRelease, type PlatformDB } from '../../packages/platform/src/db.js';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { loadCustomerVpsCloudInitTemplate } from '../../packages/platform/src/customer-vps-cloud-init.js';
import { CustomerVpsError } from '../../packages/platform/src/customer-vps-errors.js';
import { createCustomerVpsRoutes } from '../../packages/platform/src/customer-vps-routes.js';
import { upsertBillingEntitlement } from '../../packages/platform/src/database/billing-entitlements.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { readFreeTierCapacity } from '../../packages/platform/src/free-tier/invites.js';
import type { HostdClient } from '../../packages/platform/src/substrates/hostd-client.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createMetalProvisioner } from '../../packages/platform/src/substrates/metal-provisioner.js';
import { createTestConfig, useCustomerVpsFixture } from './customer-vps-service-test-helper.js';

/**
 * `/vps/preview/provision` with `substrate` (spec 2712, ENG-629), through the
 * customer VPS service and the real metal provisioner against a fake hostd.
 * Faults detected: a metal request that still creates a Hetzner server, a
 * preview that moves substrate on rerun, a refusal the workflow cannot tell
 * apart from a real failure (so it would not fall back), and previews that
 * leak into the free tier's counts.
 */

const GOLDEN = 'matrix-os-host-2026.11.30-1';
const NOW = new Date('2026-04-26T12:00:00.000Z');
const OWNER = 'user_previewowner';
const METAL_ID = '3c9a1e57-0b6d-4f8e-a2c4-5d6e7f8091a2';

function hostd(memoryAvailableMiB: number) {
  const createVm = vi.fn(async (_spec: HostdCreateVmRequest) => ({ id: 'vm_000000000000000000000001', privateIPv4: '10.78.0.11' }));
  const unused = async () => { throw new Error('unexpected hostd call'); };
  return {
    createVm,
    client: {
      capacity: async () => ({ memoryAvailableMiB, poolFreeBytes: 1024 ** 4, runningVms: 3, suspendedVms: 0,
        thinPool: { dataPercent: 5, metadataPercent: 2 } }),
      createVm, listVms: async () => [], destroy: async () => undefined,
      getVm: unused, resume: unused, suspend: unused, stop: unused, setPolicy: unused,
    } as unknown as HostdClient,
  };
}

describe('customer VPS preview provisioning on metal', () => {
  let db: PlatformDB;
  const { createService } = useCustomerVpsFixture((value) => { db = value!; });

  async function metalPreviews(memoryAvailableMiB = 400_000, previewMaxActive = 8) {
    await upsertHostBundleRelease(db, {
      version: GOLDEN, gitCommit: '1234567', buildTime: NOW.toISOString(),
      bundleKey: `system-bundles/${GOLDEN}/matrix-host-bundle.tar.gz`, checksumKey: null,
      sha256: 'e'.repeat(64), size: 100, createdAt: NOW.toISOString(),
    });
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'ams-1', name: 'ams-1', apiUrl: 'https://ams-1.metal.example.test:8443', ingressHost: 'ams-1.metal.example.test',
      status: 'active', memoryCapacityMib: 589824, admissionCeilingMib: 573440,
    });
    const fake = hostd(memoryAvailableMiB);
    const provisioner = createMetalProvisioner({
      db, hosts: createMetalHostsRepository(db.kysely), clientFor: () => fake.client, goldenVersion: GOLDEN,
      config: createTestConfig(), cloudInitTemplate: await loadCustomerVpsCloudInitTemplate(), now: () => NOW,
      machineIdFactory: () => METAL_ID, previewMaxActive,
      tokenFactory: () => ({ token: 'registration-token', hash: hashRegistrationToken('registration-token'),
        expiresAt: '2099-01-01T00:00:00.000Z' }),
      postgresPasswordFactory: () => 'postgres-secret', log: () => undefined,
    });
    return { provisioner, fake };
  }

  it('places a metal preview without touching Hetzner and reports its substrate', async () => {
    const { provisioner, fake } = await metalPreviews();
    const { service, hetzner } = createService({ metalPreviews: provisioner } as never);

    const response = await service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4200', runtimeSlot: 'pr-4200', accessClerkUserIds: ['user_reviewer'], substrate: 'metal',
    });

    expect(response).toMatchObject({ machineId: METAL_ID, status: 'provisioning', substrate: 'metal' });
    expect(hetzner.createServer).not.toHaveBeenCalled();
    expect(fake.createVm).toHaveBeenCalledOnce();
    await expect(getUserMachine(db, METAL_ID)).resolves.toMatchObject({
      substrate: 'metal', provisioningClass: 'preview', accessClerkUserIds: ['user_reviewer'],
    });
  });

  it('keeps an existing Hetzner preview on Hetzner when a rerun asks for metal', async () => {
    const { provisioner, fake } = await metalPreviews();
    const { service, hetzner } = createService({ metalPreviews: provisioner } as never);
    const first = await service.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4201', runtimeSlot: 'pr-4201' });

    const rerun = await service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4201', runtimeSlot: 'pr-4201', substrate: 'metal',
    });

    expect(first).toMatchObject({ substrate: 'hetzner' });
    expect(rerun).toMatchObject({ machineId: first.machineId, substrate: 'hetzner' });
    expect(hetzner.createServer).toHaveBeenCalledOnce();
    expect(fake.createVm).not.toHaveBeenCalled();
  });

  it('keeps an existing metal preview on metal when a rerun asks for Hetzner', async () => {
    const { provisioner, fake } = await metalPreviews();
    const { service, hetzner } = createService({ metalPreviews: provisioner } as never);
    await service.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4202', runtimeSlot: 'pr-4202', substrate: 'metal' });

    const rerun = await service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4202', runtimeSlot: 'pr-4202', accessClerkUserIds: ['user_b'],
    });

    expect(rerun).toMatchObject({ machineId: METAL_ID, substrate: 'metal' });
    expect(hetzner.createServer).not.toHaveBeenCalled();
    expect(fake.createVm).toHaveBeenCalledOnce();
    expect((await getUserMachine(db, METAL_ID))?.accessClerkUserIds).toEqual(['user_b']);
  });

  it('refuses a snapshot test request for an existing metal preview instead of returning the ordinary VM', async () => {
    const { provisioner } = await metalPreviews();
    const { service, hetzner } = createService({ metalPreviews: provisioner } as never);
    await service.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4210', runtimeSlot: 'pr-4210', substrate: 'metal' });

    await expect(service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4210', runtimeSlot: 'pr-4210', testSnapshotId: '10000000-0000-4000-8000-000000000001',
    })).rejects.toMatchObject({ status: 409, code: 'snapshot_clone_rejected' });
    expect(hetzner.createServer).not.toHaveBeenCalled();
  });

  it('answers metal_capacity when metal is full, so the workflow can fall back', async () => {
    const { provisioner } = await metalPreviews(16384 + 1024);
    const { service, hetzner } = createService({ metalPreviews: provisioner } as never);

    await expect(service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4203', runtimeSlot: 'pr-4203', substrate: 'metal',
    })).rejects.toMatchObject({ status: 503, code: 'metal_capacity' });
    expect(hetzner.createServer).not.toHaveBeenCalled();
  });

  it('uses the provisioner bound after startup builds the metal runtime', async () => {
    const { provisioner, fake } = await metalPreviews();
    const { service } = createService();
    service.setMetalPreviewProvisioner?.(provisioner);

    await expect(service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4209', runtimeSlot: 'pr-4209', substrate: 'metal',
    })).resolves.toMatchObject({ machineId: METAL_ID, substrate: 'metal' });
    expect(fake.createVm).toHaveBeenCalledOnce();
  });

  it('answers metal_unavailable when metal is not configured', async () => {
    const { service } = createService();

    await expect(service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4204', runtimeSlot: 'pr-4204', substrate: 'metal',
    })).rejects.toMatchObject({ status: 503, code: 'metal_unavailable' });
  });

  it('refuses a free owner and keeps previews out of the free-tier counts', async () => {
    const { provisioner } = await metalPreviews();
    const { service } = createService({ metalPreviews: provisioner } as never);
    await upsertBillingEntitlement(db, buildFreeEntitlement('user_freeowner', NOW));

    await expect(service.provisionPreview({
      clerkUserId: 'user_freeowner', handle: 'pr-4205', runtimeSlot: 'pr-4205', substrate: 'metal',
    })).rejects.toMatchObject({ status: 409, code: 'invalid_state' });

    // Defense in depth: even a preview row that predates this guard is not a running free runtime.
    await insertUserMachine(db, {
      machineId: METAL_ID, clerkUserId: 'user_freeowner', handle: 'pr-4206', runtimeSlot: 'pr-4206',
      substrate: 'metal', generation: 1, metalHostId: 'ams-1', metalVmId: 'vm_000000000000000000000009',
      provisioningClass: 'preview', status: 'running', provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
    });
    const capacity = await readFreeTierCapacity(db, { maxRuntimes: 10, inviteRequired: false } as never, NOW);
    expect(capacity).toMatchObject({ runtimes: 1, running: 0 });
  });

  it('maps the owner preview limit to the same quota error as Hetzner', async () => {
    const { provisioner } = await metalPreviews();
    const { service } = createService({ metalPreviews: provisioner, config: createTestConfig({ previewProvisioningLimit: 1 }) } as never);
    await service.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4207', runtimeSlot: 'pr-4207' });

    await expect(service.provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4208', runtimeSlot: 'pr-4208', substrate: 'metal',
    })).rejects.toMatchObject({ status: 429, code: 'quota_exceeded' });
  });
});

describe('POST /vps/preview/provision substrate contract', () => {
  const platformSecret = 'p'.repeat(48);

  function app(provisionPreview: ReturnType<typeof vi.fn>) {
    const hono = new Hono();
    hono.route('/vps', createCustomerVpsRoutes({
      service: { provisionPreview } as unknown as Parameters<typeof createCustomerVpsRoutes>[0]['service'],
      platformSecret,
    }));
    return (body: unknown) => hono.request('/vps/preview/provision', {
      method: 'POST',
      headers: { authorization: `Bearer ${platformSecret}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it('passes the substrate through, defaulting to Hetzner so older workflows keep today\'s behavior', async () => {
    const provisionPreview = vi.fn().mockResolvedValue({ machineId: METAL_ID, status: 'provisioning', etaSeconds: 90, substrate: 'metal' });
    const post = app(provisionPreview);

    const metal = await post({ clerkUserId: OWNER, handle: 'pr-4300', runtimeSlot: 'pr-4300', substrate: 'metal' });
    await post({ clerkUserId: OWNER, handle: 'pr-4300', runtimeSlot: 'pr-4300' });

    expect(metal.status).toBe(202);
    expect(await metal.json()).toMatchObject({ substrate: 'metal' });
    expect(provisionPreview.mock.calls.map(([request]) => request.substrate)).toEqual(['metal', 'hetzner']);
  });

  it('rejects an unknown substrate and a metal test-snapshot request before the service', async () => {
    const provisionPreview = vi.fn();
    const post = app(provisionPreview);

    for (const body of [
      { clerkUserId: OWNER, handle: 'pr-4301', runtimeSlot: 'pr-4301', substrate: 'container' },
      { clerkUserId: OWNER, handle: 'pr-4301', runtimeSlot: 'pr-4301', substrate: 'metal',
        testSnapshotId: '10000000-0000-4000-8000-000000000001' },
    ]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'Invalid request' });
    }
    expect(provisionPreview).not.toHaveBeenCalled();
  });

  it('returns the fallback codes the workflow keys on, and no others', async () => {
    const cases: Array<[CustomerVpsError, number, Record<string, string>]> = [
      [new CustomerVpsError(503, 'metal_capacity', 'Metal preview capacity unavailable'), 503,
        { error: 'Metal preview capacity unavailable', code: 'metal_capacity' }],
      [new CustomerVpsError(503, 'metal_unavailable', 'Metal previews unavailable'), 503,
        { error: 'Metal previews unavailable', code: 'metal_unavailable' }],
      [new CustomerVpsError(429, 'quota_exceeded', 'Preview capacity unavailable'), 429,
        { error: 'Preview capacity unavailable' }],
    ];
    for (const [error, status, body] of cases) {
      const response = await app(vi.fn().mockRejectedValue(error))(
        { clerkUserId: OWNER, handle: 'pr-4302', runtimeSlot: 'pr-4302', substrate: 'metal' });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(body);
    }
  });
});
