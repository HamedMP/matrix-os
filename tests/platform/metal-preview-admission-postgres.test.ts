import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HostdCreateVmRequest } from '@matrix-os/contracts';
import { insertUserMachine, upsertHostBundleRelease, type PlatformDB } from '../../packages/platform/src/db.js';
import { loadCustomerVpsCloudInitTemplate } from '../../packages/platform/src/customer-vps-cloud-init.js';
import type { HostdClient } from '../../packages/platform/src/substrates/hostd-client.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createMetalProvisioner } from '../../packages/platform/src/substrates/metal-provisioner.js';
import { enqueueMetalVmDeletion } from '../../packages/platform/src/substrates/metal-vm-deletions.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from './free-tier-postgres-helper.js';
import { createTestConfig } from './customer-vps-service-test-helper.js';

/**
 * Metal preview admission (spec 2712, ENG-629) on real PostgreSQL with
 * independent connections, so the capacity advisory lock is exercised the way
 * concurrent platform instances race. Different owners take different owner
 * locks; only the capacity lock serializes their count-then-insert. Fault
 * detected: without it, concurrent previews each count the old total and all
 * insert, exceeding the platform-wide cap or a host's free-user reserve.
 */

const GOLDEN = 'matrix-os-host-2026.11.30-1';
const NOW = new Date('2026-12-02T12:00:00.000Z');
const RACERS = 12;
/** Distinct pr-<N> ranges per race so handles never collide. */
const HANDLE_BASE: Record<string, number> = { cap: 5100, res: 5200, del: 5400 };

function hostd(): HostdClient {
  let vm = 0;
  const unused = async () => { throw new Error('unexpected hostd call'); };
  return {
    capacity: async () => ({ memoryAvailableMiB: 589824, poolFreeBytes: 1024 ** 4, runningVms: 0, suspendedVms: 0,
      thinPool: { dataPercent: 5, metadataPercent: 2 } }),
    createVm: async (_spec: HostdCreateVmRequest) => {
      vm += 1;
      return { id: `vm_${String(vm).padStart(24, '0')}`, privateIPv4: `10.78.1.${vm}` };
    },
    listVms: async () => [], destroy: async () => undefined,
    getVm: unused, resume: unused, suspend: unused, stop: unused, setPolicy: unused,
  } as unknown as HostdClient;
}

describe.skipIf(!freeTierPostgresUrl)('metal preview admission across real connections', () => {
  let scoped: ScopedPlatformDbs;
  let template: string;

  // A fresh schema per test: hosts and previews from one race must never be
  // placement candidates in the next.
  beforeEach(async () => {
    scoped = await createScopedPlatformDbs('metal_preview', 4);
    template ??= await loadCustomerVpsCloudInitTemplate();
    const db = scoped.pools[0]!;
    await upsertHostBundleRelease(db, {
      version: GOLDEN, gitCommit: '1234567', buildTime: NOW.toISOString(),
      bundleKey: `system-bundles/${GOLDEN}/matrix-host-bundle.tar.gz`, checksumKey: null,
      sha256: 'e'.repeat(64), size: 100, createdAt: NOW.toISOString(),
    });
  });
  afterEach(async () => { await scoped?.close(); });

  /**
   * `seededHostId`: a test that seeds its host (and rows on it) first names it
   * here; otherwise the fresh schema must hold no metal hosts at all.
   */
  async function race(input: {
    hostId: string; admissionCeilingMib: number; previewMaxActive: number; prefix: string; seededHostId?: string;
  }) {
    const pools = scoped.pools as PlatformDB[];
    const hosts = await pools[0]!.executor.selectFrom('metal_hosts').select('id').execute();
    expect(hosts).toEqual(input.seededHostId ? [{ id: input.seededHostId }] : []);
    await createMetalHostsRepository(pools[0]!.kysely).upsert({
      id: input.hostId, name: input.hostId, apiUrl: `https://${input.hostId}.metal.example.test:8443`,
      ingressHost: `${input.hostId}.metal.example.test`, status: 'active',
      memoryCapacityMib: 589824, admissionCeilingMib: input.admissionCeilingMib,
    });
    // One provisioner per pool, like separate platform instances.
    const provisioners = pools.map((db) => createMetalProvisioner({
      db, hosts: createMetalHostsRepository(db.kysely), clientFor: () => hostd(), goldenVersion: GOLDEN,
      config: createTestConfig(), cloudInitTemplate: template, now: () => NOW, previewMaxActive: input.previewMaxActive,
      log: () => undefined,
    }));
    const results = await Promise.all(Array.from({ length: RACERS }, (_, index) =>
      provisioners[index % provisioners.length]!.provisionPreview({
        clerkUserId: `user_${input.prefix}${index}`, handle: `pr-${HANDLE_BASE[input.prefix] ?? 5500}${index}`,
        accessClerkUserIds: [], ownerPreviewLimit: 10,
      })));
    const rows = await pools[0]!.executor.selectFrom('user_machines').select('machine_id')
      .where('substrate', '=', 'metal').where('provisioning_class', '=', 'preview')
      .where('metal_host_id', '=', input.hostId).where('deleted_at', 'is', null).execute();
    return { admitted: results.filter((result) => 'machineId' in result).length, rows: rows.length, results };
  }

  it('admits exactly the platform-wide cap when previews race on independent pools', async () => {
    const { admitted, rows, results } = await race({ hostId: 'race-cap', admissionCeilingMib: 589824, previewMaxActive: 2, prefix: 'cap' });

    expect(admitted).toBe(2);
    expect(rows).toBe(2);
    expect(results.filter((result) => 'error' in result && result.error === 'busy')).toHaveLength(RACERS - 2);
  });

  it('keeps a deleted preview\'s memory committed while its VM teardown is pending (delayed teardown)', async () => {
    const pools = scoped.pools as PlatformDB[];
    const db = pools[0]!;
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'race-teardown', name: 'race-teardown', apiUrl: 'https://race-teardown.metal.example.test:8443',
      ingressHost: 'race-teardown.metal.example.test', status: 'active',
      memoryCapacityMib: 589824, admissionCeilingMib: 131072 + 12288 + 12287,
    });
    await insertUserMachine(db, {
      machineId: '7c1d5a9f-4c2e-4a3b-8d8f-2e3c4d5e6f99', clerkUserId: 'user_closedpr', handle: 'pr-5300', runtimeSlot: 'pr-5300',
      substrate: 'metal', generation: 1, metalHostId: 'race-teardown', metalVmId: 'vm_gone000000000000000000',
      provisioningClass: 'preview', status: 'running', provisionedAt: NOW.toISOString(), imageVersion: GOLDEN,
      deletedAt: NOW.toISOString(),
    });
    await enqueueMetalVmDeletion(db, { metalHostId: 'race-teardown', machineId: '7c1d5a9f-4c2e-4a3b-8d8f-2e3c4d5e6f99',
      generation: 1, metalVmId: 'vm_gone000000000000000000', reason: 'delete', now: NOW });

    const { admitted } = await race({
      hostId: 'race-teardown', admissionCeilingMib: 131072 + 12288 + 12287, previewMaxActive: 32, prefix: 'del',
      seededHostId: 'race-teardown',
    });

    expect(admitted).toBe(0);
  });

  it('keeps the free-user reserve when previews race for the last room on one host', async () => {
    // The only host has room for exactly one 12 GiB ceiling above the 128 GiB reserve.
    const { admitted, rows } = await race({
      hostId: 'race-reserve', admissionCeilingMib: 131072 + 12288 + 12287, previewMaxActive: 32, prefix: 'res',
    });

    expect(admitted).toBe(1);
    expect(rows).toBe(1);
  });
});
