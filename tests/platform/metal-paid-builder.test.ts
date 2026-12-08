import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostdCapacityResponse, HostdCreateVmRequest } from '@matrix-os/contracts';
import { DEFAULT_BILLING_PLAN_DEFINITIONS, loadRuntimeCatalog, resolveServerType } from '../../packages/platform/src/billing.js';
import { hashRegistrationToken } from '../../packages/platform/src/customer-vps-auth.js';
import { loadCustomerVpsCloudInitTemplate } from '../../packages/platform/src/customer-vps-cloud-init.js';
import { createCustomerVpsService } from '../../packages/platform/src/customer-vps.js';
import {
  getActiveUserMachineByClerkId,
  promoteHostBundleChannel,
  upsertHostBundleRelease,
  type PlatformDB,
} from '../../packages/platform/src/db.js';
import { HostdError, type HostdClient } from '../../packages/platform/src/substrates/hostd-client.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import {
  BUILDER_WAITING_FAILURE_CODE,
  builderRetryThroughService,
  createPaidBuilder,
} from '../../packages/platform/src/substrates/metal-paid-builder.js';
import { createMetalProvisioner } from '../../packages/platform/src/substrates/metal-provisioner.js';
import { startMetalMaintenanceWorker } from '../../packages/platform/src/substrates/metal-runtime.js';
import { createMockCustomerVpsSystemStore, createMockHetznerClient } from './customer-vps-fixtures.js';
import { activeEntitlement, createTestConfig } from './customer-vps-service-test-helper.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * A paid Studio v2 Builder on Matrix bare metal (spec 2792 LC-3, ENG-771).
 * User outcome: a Builder is a 32 GB VM on metal, and nobody pays for one that
 * cannot be built. Faults detected: a Builder built on Hetzner or with the free
 * shape, availability that writes or reserves, a paid owner with no room left
 * stranded without a place in line, a retry that builds a second VM, and an
 * owner who stopped paying being built anyway.
 */

const NOW = new Date('2026-12-08T12:00:00.000Z');
const GOLDEN = 'matrix-os-host-2026.12.01-1';
const OWNER = 'user_builder';
const ROOMY = 80_000;
// 16384 MiB stay in reserve, so 40000 MiB available is 23616 MiB of headroom: room for a free VM, not a Builder.
const TIGHT = 40_000;
const BUILDER_SERVER_TYPE = resolveServerType(
  loadRuntimeCatalog({ MATRIX_RUNTIME_CATALOG: 'studio-v2' }),
  DEFAULT_BILLING_PLAN_DEFINITIONS.find((plan) => plan.slug === 'matrix_builder')!.defaultCatalogSku,
  'region_fsn1',
)!;

function fakeHostd(initialAvailableMiB: number) {
  const state = { availableMiB: initialAvailableMiB, createError: undefined as Error | undefined };
  const capacity = vi.fn(async (): Promise<HostdCapacityResponse> => ({
    memoryAvailableMiB: state.availableMiB, poolFreeBytes: 2048 * 1024 ** 3, runningVms: 0, suspendedVms: 0,
    thinPool: { dataPercent: 20, metadataPercent: 5 },
  }));
  let vms = 0;
  const createVm = vi.fn(async (_spec: HostdCreateVmRequest) => {
    if (state.createError) throw state.createError;
    vms += 1;
    return { id: `vm_0123456789abcdef0123456${vms}`, privateIPv4: `10.77.0.${vms}` };
  });
  const unused = async () => { throw new Error('unexpected hostd call'); };
  const client = {
    capacity, createVm, listVms: async () => [], destroy: async () => undefined, getVm: unused,
    resume: unused, suspend: unused, stop: unused, setPolicy: unused,
  } as unknown as HostdClient;
  return { state, client, capacity, createVm };
}

describe('paid Builder on metal', () => {
  let db: PlatformDB;
  let template: string;
  let hostd: ReturnType<typeof fakeHostd>;
  let clock: Date;
  let machineSeq: number;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await upsertHostBundleRelease(db, {
      version: GOLDEN, gitCommit: '1234567', buildTime: NOW.toISOString(),
      bundleKey: `system-bundles/${GOLDEN}/matrix-host-bundle.tar.gz`, checksumKey: null,
      sha256: 'd'.repeat(64), size: 100, createdAt: NOW.toISOString(),
    });
    await promoteHostBundleChannel(db, 'stable', GOLDEN, NOW.toISOString());
    template = await loadCustomerVpsCloudInitTemplate();
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
      status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
    hostd = fakeHostd(ROOMY);
    clock = NOW;
    machineSeq = 0;
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  const nextId = () => `00000000-0000-4000-8000-${String(machineSeq += 1).padStart(12, '0')}`;

  function metal() {
    return createMetalProvisioner({
      db, hosts: createMetalHostsRepository(db.kysely), clientFor: () => hostd.client,
      goldenVersion: GOLDEN, config: createTestConfig(), cloudInitTemplate: template,
      now: () => clock, sleep: async () => undefined, machineIdFactory: nextId,
      tokenFactory: () => ({
        token: 'registration-token', hash: hashRegistrationToken('registration-token'), expiresAt: '2026-12-08T13:00:00.000Z',
      }),
      postgresPasswordFactory: () => 'postgres-secret', log: () => undefined,
    });
  }

  function builder(provisioner = metal()) {
    return createPaidBuilder({ db, metal: provisioner, now: () => clock, machineIdFactory: nextId, log: () => undefined });
  }

  /** The real customer VPS service, entitled to a Studio v2 Builder, with a mock Hetzner client. */
  function service(paidBuilder: ReturnType<typeof builder> | undefined, entitlement = activeEntitlement({
    clerkUserId: OWNER, defaultServerType: BUILDER_SERVER_TYPE, allowedServerTypes: [BUILDER_SERVER_TYPE, 'cpx42'],
  })) {
    const hetzner = createMockHetznerClient();
    const entitled = { current: entitlement as ReturnType<typeof activeEntitlement> | null };
    const vps = createCustomerVpsService({
      db, config: createTestConfig(), hetzner, systemStore: createMockCustomerVpsSystemStore(),
      tokenFactory: () => ({
        token: 'registration-token', hash: hashRegistrationToken('registration-token'), expiresAt: '2099-01-01T00:00:00.000Z',
      }),
      machineIdFactory: nextId, postgresPasswordFactory: () => 'postgres-secret', now: () => clock,
      resolveBillingEntitlement: async () => entitled.current,
      ...(paidBuilder ? { paidBuilder } : {}),
    });
    return { vps, hetzner, entitled };
  }

  const machines = () => db.executor.selectFrom('user_machines').selectAll().orderBy('provisioned_at').orderBy('machine_id').execute();
  const jobs = () => db.executor.selectFrom('provisioning_jobs').selectAll().execute();

  it('sells the Builder on metal in the Studio v2 catalog', () => {
    expect(BUILDER_SERVER_TYPE).toBe('metal');
  });

  describe('shape', () => {
    it('creates a paid VM that boots with 8 GiB, grows to 32 GiB and has a 240 GiB disk', async () => {
      const result = await metal().provision({ clerkUserId: OWNER, handle: 'bea', tier: 'paid', shape: 'builder' });

      expect(result).toEqual({ machineId: expect.any(String) });
      expect(hostd.createVm).toHaveBeenCalledTimes(1);
      expect(hostd.createVm.mock.calls[0]![0]).toMatchObject({
        handle: 'bea', tier: 'paid', bootMiB: 8192, maxMiB: 32768, diskGiB: 240,
      });
    });

    it('needs a host that can commit the whole 32 GiB, where a free VM still fits', async () => {
      hostd.state.availableMiB = TIGHT;

      expect(await metal().provision({ clerkUserId: OWNER, handle: 'bea', tier: 'paid', shape: 'builder' })).toEqual({ error: 'busy' });
      expect(hostd.createVm).not.toHaveBeenCalled();
      expect(await machines()).toEqual([]);

      expect(await metal().provision({ clerkUserId: 'user_free', handle: 'fred', tier: 'free' })).toEqual({ machineId: expect.any(String) });
      expect(hostd.createVm.mock.calls[0]![0]).toMatchObject({ tier: 'free', bootMiB: 2048, maxMiB: 8192, diskGiB: 40 });
    });

    it('refuses the Builder shape for a free build', async () => {
      const result = await metal().provision({ clerkUserId: OWNER, handle: 'bea', tier: 'free', shape: 'builder' });

      expect(result).toEqual({ error: 'unavailable' });
      expect(hostd.createVm).not.toHaveBeenCalled();
    });
  });

  describe('availability before payment', () => {
    it('is available when a host fits a Builder and waitlist when none does, and writes nothing', async () => {
      expect(await builder().availability()).toBe('available');
      hostd.state.availableMiB = TIGHT;
      expect(await builder().availability()).toBe('waitlist');
      hostd.capacity.mockRejectedValueOnce(new HostdError('unreachable'));
      expect(await builder().availability()).toBe('waitlist');

      expect(hostd.createVm).not.toHaveBeenCalled();
      expect(await machines()).toEqual([]);
      expect(await db.executor.selectFrom('metal_vm_deletions').selectAll().execute()).toEqual([]);
    });

    it('is a waitlist while an owner who paid is still in line, even after room frees', async () => {
      hostd.state.availableMiB = TIGHT;
      const paid = builder();
      expect(await paid.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' })).toMatchObject({ kind: 'waiting' });

      hostd.state.availableMiB = ROOMY;
      expect(await builder().availability()).toBe('waitlist');
    });

    it('asks the hosts once for many plan cards inside the cache window', async () => {
      const paid = builder();
      await Promise.all([paid.availability(), paid.availability(), paid.availability()]);
      expect(hostd.capacity).toHaveBeenCalledTimes(1);

      clock = new Date(NOW.getTime() + 60_000);
      await paid.availability();
      expect(hostd.capacity).toHaveBeenCalledTimes(2);
    });
  });

  describe('after payment', () => {
    it('builds the paid Builder on metal with the Builder shape and never asks Hetzner', async () => {
      const { vps, hetzner } = service(builder());

      const response = await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });

      expect(response).toMatchObject({ status: 'provisioning', substrate: 'metal' });
      expect(response.waiting).toBeUndefined();
      expect(hostd.createVm).toHaveBeenCalledTimes(1);
      expect(hostd.createVm.mock.calls[0]![0]).toMatchObject({ tier: 'paid', bootMiB: 8192, maxMiB: 32768, diskGiB: 240 });
      const [row] = await machines();
      expect(row).toMatchObject({
        machine_id: response.machineId, substrate: 'metal', status: 'provisioning', metal_host_id: 'host-a',
        hetzner_server_id: null, server_type: null,
      });
      expect(hetzner.createServer).not.toHaveBeenCalled();
      expect(await jobs()).toEqual([]);

      // A repeat request returns the same computer.
      const again = await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });
      expect(again.machineId).toBe(response.machineId);
      expect(hostd.createVm).toHaveBeenCalledTimes(1);
    });

    it('keeps the owner in line when the room went after checkout, and never falls back to Hetzner', async () => {
      hostd.state.availableMiB = TIGHT;
      const { vps, hetzner } = service(builder());

      const first = await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });
      const second = await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });

      expect(first).toMatchObject({ status: 'provisioning', substrate: 'metal', waiting: 'capacity' });
      expect(second.machineId).toBe(first.machineId);
      const rows = await machines();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        clerk_user_id: OWNER, runtime_slot: 'primary', status: 'failed', failure_code: BUILDER_WAITING_FAILURE_CODE,
        hetzner_server_id: null, server_type: null, metal_host_id: null, metal_vm_id: null, attempt: 0, deleted_at: null,
      });
      expect(hostd.createVm).not.toHaveBeenCalled();
      expect(hetzner.createServer).not.toHaveBeenCalled();
      expect(await jobs()).toEqual([]);
    });

    it('puts concurrent requests for one slot in line once', async () => {
      hostd.state.availableMiB = TIGHT;
      const paid = builder();

      const results = await Promise.all(Array.from({ length: 5 }, () =>
        paid.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' })));

      expect(new Set(results.map((result) => (result.kind === 'waiting' ? result.machineId : result.kind))).size).toBe(1);
      expect(await machines()).toHaveLength(1);
    });

    it('builds a waiting owner exactly once when room frees', async () => {
      hostd.state.availableMiB = TIGHT;
      const paid = builder();
      const { vps, hetzner } = service(paid);
      const waiting = await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });
      const retry = builderRetryThroughService(vps);

      expect(await paid.retryWaiting(retry)).toEqual({ checked: 1, built: 0, left: 0 });
      expect(hostd.createVm).not.toHaveBeenCalled();

      hostd.state.availableMiB = ROOMY;
      expect(await paid.retryWaiting(retry)).toEqual({ checked: 1, built: 1, left: 0 });
      expect(await paid.retryWaiting(retry)).toEqual({ checked: 0, built: 0, left: 0 });

      expect(hostd.createVm).toHaveBeenCalledTimes(1);
      expect(hostd.createVm.mock.calls[0]![0]).toMatchObject({ handle: 'bea', tier: 'paid', maxMiB: 32768, diskGiB: 240 });
      const active = await getActiveUserMachineByClerkId(db, OWNER, 'primary');
      expect(active).toMatchObject({ substrate: 'metal', status: 'provisioning', attempt: 1, failureCode: null });
      expect(active!.machineId).not.toBe(waiting.machineId);
      // The place in line is retired, not left beside the computer.
      expect((await machines()).filter((row) => row.deleted_at === null)).toHaveLength(1);
      expect(hetzner.createServer).not.toHaveBeenCalled();
      expect(await builder().availability()).toBe('available');
    });

    it('builds the line oldest first and stops at the first owner with no room', async () => {
      hostd.state.availableMiB = TIGHT;
      const paid = builder();
      const { vps } = service(paid);
      await vps.provision({ clerkUserId: 'user_first', handle: 'first', runtimeSlot: 'primary' });
      clock = new Date(NOW.getTime() + 1_000);
      await vps.provision({ clerkUserId: 'user_second', handle: 'second', runtimeSlot: 'primary' });
      // Room for one Builder: the first create uses it up.
      hostd.state.availableMiB = ROOMY;
      hostd.createVm.mockImplementationOnce(async () => {
        hostd.state.availableMiB = TIGHT;
        return { id: 'vm_0123456789abcdef01234567', privateIPv4: '10.77.0.7' };
      });

      expect(await paid.retryWaiting(builderRetryThroughService(vps))).toEqual({ checked: 2, built: 1, left: 0 });

      expect(hostd.createVm).toHaveBeenCalledTimes(1);
      expect(hostd.createVm.mock.calls[0]![0]).toMatchObject({ handle: 'first' });
      expect(await getActiveUserMachineByClerkId(db, 'user_second', 'primary')).toMatchObject({
        status: 'failed', failureCode: BUILDER_WAITING_FAILURE_CODE,
      });
    });

    it('drops an owner who stopped paying from the line instead of building them', async () => {
      hostd.state.availableMiB = TIGHT;
      const paid = builder();
      const { vps, entitled } = service(paid);
      await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });

      entitled.current = null;
      hostd.state.availableMiB = ROOMY;

      expect(await paid.retryWaiting(builderRetryThroughService(vps))).toEqual({ checked: 1, built: 0, left: 1 });
      expect(hostd.createVm).not.toHaveBeenCalled();
      expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toBeUndefined();
      expect(await builder().availability()).toBe('available');
    });

    it('puts a hostd capacity refusal after placement back in line without using an attempt', async () => {
      const paid = builder();
      const { vps } = service(paid);
      hostd.state.createError = new HostdError('capacity');

      const response = await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });

      expect(response.waiting).toBe('capacity');
      expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({
        machineId: response.machineId, status: 'failed', failureCode: BUILDER_WAITING_FAILURE_CODE, attempt: 0,
      });
    });

    it('keeps a place in line for the Builder: no other metal build takes it over', async () => {
      hostd.state.availableMiB = TIGHT;
      const provisioner = metal();
      const waiting = await builder(provisioner).provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });

      // 23616 MiB of headroom fits a free VM, so only the place in line can refuse it.
      expect(await provisioner.provision({ clerkUserId: OWNER, handle: 'bea', tier: 'free' })).toEqual({ error: 'unavailable' });
      expect(hostd.createVm).not.toHaveBeenCalled();
      expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({
        machineId: waiting.kind === 'waiting' ? waiting.machineId : '', failureCode: BUILDER_WAITING_FAILURE_CODE,
      });
    });

    it('answers unavailable, not Hetzner, when this deployment has no metal', async () => {
      const { vps, hetzner } = service(undefined);

      await expect(vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' }))
        .rejects.toMatchObject({ status: 503, code: 'provider_unavailable' });
      expect(hetzner.createServer).not.toHaveBeenCalled();
      expect(await machines()).toEqual([]);
      expect(await jobs()).toEqual([]);
    });
  });

  it('builds the line in each maintenance pass, after teardowns freed their memory', async () => {
    hostd.state.availableMiB = TIGHT;
    const paid = builder();
    const { vps } = service(paid);
    await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' });
    hostd.state.availableMiB = ROOMY;
    const order: string[] = [];

    const worker = startMetalMaintenanceWorker({
      reconcileStale: async () => { order.push('reconcile'); },
      drainOnce: async () => { order.push('drain'); },
      retryWaitingBuilders: async () => {
        order.push('retry');
        await paid.retryWaiting(builderRetryThroughService(vps));
      },
      intervalMs: 3_600_000,
      log: () => undefined,
    });
    await worker.drain();
    worker.stop();

    expect(order).toEqual(['reconcile', 'drain', 'retry']);
    expect(hostd.createVm).toHaveBeenCalledTimes(1);
    expect(await getActiveUserMachineByClerkId(db, OWNER, 'primary')).toMatchObject({ substrate: 'metal', status: 'provisioning' });
  });

  it("leaves today's catalog on Hetzner: a Builder on a Hetzner type never reaches metal", async () => {
    const paid = builder();
    const provision = vi.spyOn(paid, 'provision');
    const { vps } = service(paid, activeEntitlement({ clerkUserId: OWNER, defaultServerType: 'cpx32', allowedServerTypes: ['cpx22', 'cpx32'] }));

    const response = await vps.provision({ clerkUserId: OWNER, handle: 'bea', runtimeSlot: 'primary' }, { dispatch: 'detached' });

    expect(response.substrate).toBeUndefined();
    expect(provision).not.toHaveBeenCalled();
    expect(hostd.createVm).not.toHaveBeenCalled();
    expect(await machines()).toMatchObject([{ substrate: 'vps', server_type: 'cpx32', status: 'provisioning' }]);
    expect(await jobs()).toHaveLength(1);
  });
});
