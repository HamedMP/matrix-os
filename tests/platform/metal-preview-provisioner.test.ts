import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostdCapacityResponse, HostdCreateVmRequest } from '@matrix-os/contracts';
import {
  getActiveUserMachineByClerkId,
  getUserMachine,
  insertUserMachine,
  upsertHostBundleRelease,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { loadCustomerVpsCloudInitTemplate } from '../../packages/platform/src/customer-vps-cloud-init.js';
import { HostdError, type HostdClient } from '../../packages/platform/src/substrates/hostd-client.js';
import {
  createMetalHostsRepository,
  type MetalHost,
  type MetalHostInput,
} from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import {
  createMetalProvisioner,
  METAL_VM_SHAPES,
} from '../../packages/platform/src/substrates/metal-provisioner.js';
import { upsertBillingEntitlement } from '../../packages/platform/src/database/billing-entitlements.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { enqueueMetalVmDeletion } from '../../packages/platform/src/substrates/metal-vm-deletions.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';
import { createTestConfig } from './customer-vps-service-test-helper.js';

/**
 * Metal previews (spec 2712, ENG-629): a `preview-vps` PR preview placed on a
 * metal host. Faults detected: a preview created without its platform row or
 * with the free-tier shape, a preview that ignores the platform-wide cap or
 * the free-user headroom reserve, a preview counted against (or billed as) the
 * free tier, and reruns that create a second VM instead of reconciling access.
 */

const GiB = 1024 ** 3;
const NOW = new Date('2026-12-01T12:00:00.000Z');
const GOLDEN = 'matrix-os-host-2026.11.30-1';
const OWNER = 'user_previewowner';
const HOST_RESERVE_MIB = 16384; // memoryCapacityMib - admissionCeilingMib below
const MACHINE_IDS = [
  '7b1d5a9f-4c2e-4a3b-8d8f-2e3c4d5e6f70',
  '7b1d5a9f-4c2e-4a3b-8d8f-2e3c4d5e6f71',
  '7b1d5a9f-4c2e-4a3b-8d8f-2e3c4d5e6f72',
];

function hostInput(id: string, overrides: Partial<MetalHostInput> = {}): MetalHostInput {
  return {
    id, name: id,
    apiUrl: `https://${id}.metal.example.test:8443`,
    ingressHost: `${id}.metal.example.test`,
    status: 'active',
    memoryCapacityMib: 589824,
    admissionCeilingMib: 589824 - HOST_RESERVE_MIB,
    ...overrides,
  };
}

interface FakeHost {
  client: HostdClient;
  createVm: ReturnType<typeof vi.fn>;
}

function fakeHost(capacity: Partial<HostdCapacityResponse>, onCreate?: (spec: HostdCreateVmRequest) => Promise<void>): FakeHost {
  let vm = 0;
  const createVm = vi.fn(async (spec: HostdCreateVmRequest) => {
    await onCreate?.(spec);
    vm += 1;
    return { id: `vm_${String(vm).padStart(24, '0')}`, privateIPv4: `10.78.0.${10 + vm}` };
  });
  const unused = async () => { throw new Error('unexpected hostd call'); };
  return {
    createVm,
    client: {
      capacity: async () => ({ memoryAvailableMiB: 0, poolFreeBytes: 1024 * GiB, runningVms: 3, suspendedVms: 0,
        thinPool: { dataPercent: 5, metadataPercent: 2 }, ...capacity }),
      createVm, listVms: async () => [], destroy: async () => undefined,
      getVm: unused, resume: unused, suspend: unused, stop: unused, setPolicy: unused,
    } as unknown as HostdClient,
  };
}

describe('metal preview provisioning', () => {
  let db: PlatformDB;
  let template: string;
  const fakes = new Map<string, FakeHost>();

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await upsertHostBundleRelease(db, {
      version: GOLDEN, gitCommit: '1234567', buildTime: NOW.toISOString(),
      bundleKey: `system-bundles/${GOLDEN}/matrix-host-bundle.tar.gz`, checksumKey: null,
      sha256: 'e'.repeat(64), size: 100, createdAt: NOW.toISOString(),
    });
    template = await loadCustomerVpsCloudInitTemplate();
    fakes.clear();
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  async function addHost(id: string, capacity: Partial<HostdCapacityResponse>, onCreate?: (spec: HostdCreateVmRequest) => Promise<void>) {
    await createMetalHostsRepository(db.kysely).upsert(hostInput(id));
    const fake = fakeHost(capacity, onCreate);
    fakes.set(id, fake);
    return fake;
  }

  function provisioner(options: { previewMaxActive?: number; previewHeadroomReserveMiB?: number } = {}) {
    const ids = [...MACHINE_IDS];
    return createMetalProvisioner({
      db,
      hosts: createMetalHostsRepository(db.kysely),
      clientFor: (host: Pick<MetalHost, 'id'>) => fakes.get(host.id)!.client,
      goldenVersion: GOLDEN,
      config: createTestConfig(),
      cloudInitTemplate: template,
      now: () => NOW,
      sleep: async () => undefined,
      machineIdFactory: () => ids.shift()!,
      tokenFactory: () => ({ token: 'registration-token', hash: hashRegistrationToken('registration-token'),
        expiresAt: '2026-12-01T13:00:00.000Z' }),
      postgresPasswordFactory: () => 'postgres-secret',
      ...options,
      log: () => undefined,
    });
  }

  /** Headroom above the preview ceiling plus the reserve the test provisioner keeps. */
  const ROOMY = { memoryAvailableMiB: HOST_RESERVE_MIB + 12288 + 131072 + 1024 };

  it('records a preview-class metal row with its access list before hostd creates the larger preview VM', async () => {
    let rowAtCreate: Awaited<ReturnType<typeof getUserMachine>>;
    const host = await addHost('ams-1', ROOMY, async () => {
      rowAtCreate = await getUserMachine(db, MACHINE_IDS[0]!);
    });

    const result = await provisioner().provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4100', accessClerkUserIds: ['user_reviewer'], ownerPreviewLimit: 10,
    });

    expect(result).toEqual({ machineId: MACHINE_IDS[0] });
    expect(rowAtCreate!).toMatchObject({
      substrate: 'metal', provisioningClass: 'preview', handle: 'pr-4100', runtimeSlot: 'pr-4100',
      status: 'provisioning', accessClerkUserIds: ['user_reviewer'], metalHostId: 'ams-1',
    });
    const spec = host.createVm.mock.calls[0]![0] as HostdCreateVmRequest;
    expect(spec).toMatchObject({ tier: 'paid', bootMiB: 4096, maxMiB: 12288, diskGiB: 60, handle: 'pr-4100' });
    expect(METAL_VM_SHAPES.preview).toMatchObject({ bootMiB: 4096, maxMiB: 12288, diskGiB: 60 });
    // The guest is told it is a preview, so it gets the preview runtime env.
    expect(spec.userData).toContain('pr-4100');
    const row = await getUserMachine(db, MACHINE_IDS[0]!);
    expect(row).toMatchObject({ metalVmId: 'vm_000000000000000000000001', privateAddress: '10.78.0.11' });
  });

  it('boots a metal preview as a preview environment with Claude Code and Codex, unlike a free VM', async () => {
    const host = await addHost('ams-1', ROOMY);
    const metal = provisioner();

    await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4111', accessClerkUserIds: [], ownerPreviewLimit: 10 });
    await metal.provision({ clerkUserId: 'user_freeowner', handle: 'freeowner', tier: 'free' });

    const [preview, free] = host.createVm.mock.calls.map(([spec]) => (spec as HostdCreateVmRequest).userData);
    // MATRIX_PREVIEW_RUNTIME=true: local test mode on, never treated as a customer computer.
    expect(preview).toMatch(/^\s*MATRIX_PREVIEW_RUNTIME=true$/m);
    expect(free).not.toContain('MATRIX_PREVIEW_RUNTIME');
    const tools = /MATRIX_DEVELOPER_TOOLS='([^']*)'/.exec(preview!)?.[1] ?? '';
    expect(tools.split(' ')).toEqual(expect.arrayContaining(['claude-code', 'codex']));
    expect(await getUserMachine(db, MACHINE_IDS[0]!)).toMatchObject({
      provisioningClass: 'preview', developerTools: expect.arrayContaining(['claude-code', 'codex']),
    });
  });

  it('returns the same preview on rerun and replaces its access list without a second VM', async () => {
    const host = await addHost('ams-1', ROOMY);
    const metal = provisioner();
    await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4101', accessClerkUserIds: ['user_a'], ownerPreviewLimit: 10 });

    const again = await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4101', accessClerkUserIds: ['user_b'], ownerPreviewLimit: 10 });

    expect(again).toEqual({ machineId: MACHINE_IDS[0] });
    expect(host.createVm).toHaveBeenCalledTimes(1);
    expect((await getUserMachine(db, MACHINE_IDS[0]!))?.accessClerkUserIds).toEqual(['user_b']);
  });

  it('refuses a new preview at the platform-wide cap without writing a row', async () => {
    const host = await addHost('ams-1', ROOMY);
    const metal = provisioner({ previewMaxActive: 1 });
    await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4102', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    const refused = await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4103', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    expect(refused).toEqual({ error: 'busy' });
    expect(host.createVm).toHaveBeenCalledTimes(1);
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'pr-4103')).toBeUndefined();
  });

  // Concurrent admission across platform instances is proven on real Postgres
  // connections in metal-preview-admission-postgres.test.ts (PGlite shares one session).

  it('keeps the free-user headroom reserve: a host short of it takes no preview', async () => {
    const host = await addHost('ams-1', { memoryAvailableMiB: HOST_RESERVE_MIB + 12288 + 131072 - 1 });

    const refused = await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4106', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    expect(refused).toEqual({ error: 'busy' });
    expect(host.createVm).not.toHaveBeenCalled();
    // The same host still has room for a free VM (2 GiB boot).
    const free = await provisioner().provision({ clerkUserId: 'user_freeowner', handle: 'freeowner', tier: 'free' });
    expect(free).toHaveProperty('machineId');
  });

  it('keeps the free-user reserve against committed VM ceilings, not only free memory now, so concurrent previews cannot both pass', async () => {
    // Plenty of physical memory free, but the host's admission ceiling is mostly committed.
    const host = await addHost('ams-1', { memoryAvailableMiB: 589824 });
    await createMetalHostsRepository(db.kysely).upsert(hostInput('ams-1', {
      admissionCeilingMib: 131072 + 12288 + 12288 + 8192 - 1,
    }));
    await insertUserMachine(db, {
      machineId: MACHINE_IDS[2]!, clerkUserId: 'user_freeowner', handle: 'freeowner', runtimeSlot: 'primary',
      substrate: 'metal', generation: 1, metalHostId: 'ams-1', metalVmId: 'vm_free000000000000000000',
      provisioningClass: 'customer', status: 'running', provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
    });
    const metal = provisioner();

    const first = await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4112', accessClerkUserIds: [], ownerPreviewLimit: 10 });
    const second = await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4113', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    // free 8 GiB + one 12 GiB preview fit above the 128 GiB reserve; a second 12 GiB ceiling would not.
    expect(first).toEqual({ machineId: MACHINE_IDS[0] });
    expect(second).toEqual({ error: 'busy' });
    expect(host.createVm).toHaveBeenCalledTimes(1);
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'pr-4113')).toBeUndefined();
  });

  it('stops counting a failed VM once its teardown completed, but counts it while teardown is pending', async () => {
    const host = await addHost('ams-1', { memoryAvailableMiB: 589824 });
    await createMetalHostsRepository(db.kysely).upsert(hostInput('ams-1', { admissionCeilingMib: 131072 + 12288 + 12288 - 1 }));
    await insertUserMachine(db, {
      machineId: MACHINE_IDS[2]!, clerkUserId: 'user_otherowner', handle: 'pr-4115', runtimeSlot: 'pr-4115',
      substrate: 'metal', generation: 1, metalHostId: 'ams-1', metalVmId: 'vm_dead000000000000000000',
      provisioningClass: 'preview', status: 'failed', provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
    });
    await enqueueMetalVmDeletion(db, { metalHostId: 'ams-1', machineId: MACHINE_IDS[2]!, generation: 1,
      metalVmId: 'vm_dead000000000000000000', reason: 'create_failed', now: NOW });
    const metal = provisioner();

    // Teardown still pending: the dead VM's 12 GiB ceiling plus a new 12 GiB one would cut into the reserve.
    expect(await metal.provisionPreview({ clerkUserId: OWNER, handle: 'pr-4116', accessClerkUserIds: [], ownerPreviewLimit: 10 }))
      .toEqual({ error: 'busy' });

    await db.executor.updateTable('metal_vm_deletions').set({ completed_at: NOW.toISOString() })
      .where('machine_id', '=', MACHINE_IDS[2]!).execute();
    expect(await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4116', accessClerkUserIds: [], ownerPreviewLimit: 10 }))
      .toEqual({ machineId: MACHINE_IDS[0] });
    expect(host.createVm).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['deleted (PR closed)', 'running', 'delete'],
    ['retired by a rebuild', 'failed', 'failed_retry_retire'],
  ] as const)('keeps counting a %s preview until its VM teardown completes', async (_label, status, reason) => {
    const host = await addHost('ams-1', { memoryAvailableMiB: 589824 });
    await createMetalHostsRepository(db.kysely).upsert(hostInput('ams-1', { admissionCeilingMib: 131072 + 12288 + 12288 - 1 }));
    await insertUserMachine(db, {
      machineId: MACHINE_IDS[2]!, clerkUserId: 'user_otherowner', handle: 'pr-4118', runtimeSlot: 'pr-4118',
      substrate: 'metal', generation: 1, metalHostId: 'ams-1', metalVmId: 'vm_gone000000000000000000',
      provisioningClass: 'preview', status, provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
      deletedAt: NOW.toISOString(),
    });
    await enqueueMetalVmDeletion(db, { metalHostId: 'ams-1', machineId: MACHINE_IDS[2]!, generation: 1,
      metalVmId: 'vm_gone000000000000000000', reason, now: NOW });

    // The soft-deleted row's VM still runs until the drainer destroys it.
    expect(await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4119', accessClerkUserIds: [], ownerPreviewLimit: 10 }))
      .toEqual({ error: 'busy' });

    await db.executor.updateTable('metal_vm_deletions').set({ completed_at: NOW.toISOString() })
      .where('machine_id', '=', MACHINE_IDS[2]!).execute();
    expect(await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4119', accessClerkUserIds: [], ownerPreviewLimit: 10 }))
      .toEqual({ machineId: MACHINE_IDS[0] });
    expect(host.createVm).toHaveBeenCalledTimes(1);
  });

  it('tries the next host when the most-free host has no committed headroom left', async () => {
    // ams-1 has the most free memory now, but its admission ceiling is fully committed.
    const full = await addHost('ams-1', { memoryAvailableMiB: 589824 });
    await createMetalHostsRepository(db.kysely).upsert(hostInput('ams-1', { admissionCeilingMib: 131072 + 12288 + 8192 - 1 }));
    await insertUserMachine(db, {
      machineId: MACHINE_IDS[2]!, clerkUserId: 'user_freeowner', handle: 'freeowner', runtimeSlot: 'primary',
      substrate: 'metal', generation: 1, metalHostId: 'ams-1', metalVmId: 'vm_free000000000000000000',
      provisioningClass: 'customer', status: 'running', provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
    });
    const spare = await addHost('ams-2', ROOMY);

    const result = await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4117', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    expect(result).toEqual({ machineId: MACHINE_IDS[0] });
    expect(full.createVm).not.toHaveBeenCalled();
    expect(spare.createVm).toHaveBeenCalledTimes(1);
    expect(await getUserMachine(db, MACHINE_IDS[0]!)).toMatchObject({ metalHostId: 'ams-2' });
  });

  it('does not move an admitted preview to another host when hostd refuses it for capacity', async () => {
    const refusing = await addHost('ams-1', { ...ROOMY, memoryAvailableMiB: ROOMY.memoryAvailableMiB + 1 });
    refusing.createVm.mockRejectedValueOnce(new HostdError('capacity'));
    const other = await addHost('ams-2', ROOMY);

    const result = await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4114', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    expect(result).toEqual({ error: 'busy' });
    expect(other.createVm).not.toHaveBeenCalled();
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'pr-4114')).toBeUndefined();
  });

  it('refuses an owner who holds a free entitlement, so a preview is never billed or counted as free', async () => {
    const host = await addHost('ams-1', ROOMY);
    await upsertBillingEntitlement(db, buildFreeEntitlement(OWNER, NOW));

    const refused = await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4107', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    expect(refused).toEqual({ error: 'free_owner' });
    expect(host.createVm).not.toHaveBeenCalled();
  });

  it('rebuilds a failed preview even after it ran, queuing the old VM teardown, because previews are disposable', async () => {
    const host = await addHost('ams-1', ROOMY);
    await insertUserMachine(db, {
      machineId: MACHINE_IDS[2]!, clerkUserId: OWNER, handle: 'pr-4108', runtimeSlot: 'pr-4108',
      substrate: 'metal', generation: 1, metalHostId: 'ams-1', metalVmId: 'vm_old0000000000000000000',
      provisioningClass: 'preview', status: 'failed', attempt: 1, lastSeenAt: NOW.toISOString(),
      provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
    });

    const rebuilt = await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'pr-4108', accessClerkUserIds: [], ownerPreviewLimit: 10 });

    expect(rebuilt).toEqual({ machineId: MACHINE_IDS[0] });
    expect(host.createVm).toHaveBeenCalledTimes(1);
    const queued = await db.executor.selectFrom('metal_vm_deletions').select(['machine_id', 'metal_vm_id'])
      .where('machine_id', '=', MACHINE_IDS[2]!).execute();
    expect(queued).toEqual([{ machine_id: MACHINE_IDS[2], metal_vm_id: 'vm_old0000000000000000000' }]);
  });

  it('enforces the owner preview limit, which also counts the owner\'s Hetzner previews', async () => {
    const host = await addHost('ams-1', ROOMY);
    await insertUserMachine(db, {
      machineId: MACHINE_IDS[2]!, clerkUserId: OWNER, handle: 'pr-4109', runtimeSlot: 'pr-4109',
      provisioningClass: 'preview', status: 'running', hetznerServerId: 99, publicIPv4: '203.0.113.9',
      provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
    });

    const refused = await provisioner().provisionPreview({
      clerkUserId: OWNER, handle: 'pr-4110', accessClerkUserIds: [], ownerPreviewLimit: 1,
    });

    expect(refused).toEqual({ error: 'owner_limit' });
    expect(host.createVm).not.toHaveBeenCalled();
  });

  it('rejects a handle that is not a pr-<N> preview handle', async () => {
    const host = await addHost('ams-1', ROOMY);

    expect(await provisioner().provisionPreview({ clerkUserId: OWNER, handle: 'alice', accessClerkUserIds: [], ownerPreviewLimit: 10 }))
      .toEqual({ error: 'unavailable' });
    expect(host.createVm).not.toHaveBeenCalled();
  });
});
