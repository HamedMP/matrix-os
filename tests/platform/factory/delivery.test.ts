import { sql } from 'kysely';
import { expect, it, vi } from 'vitest';
import type { FactoryRelayMessage } from '@matrix-os/contracts/factory';
import { getFactoryMachineById } from '../../../packages/platform/src/factory/database.js';
import { createFactoryMachineDelivery } from '../../../packages/platform/src/factory/delivery.js';
import { createSubstrateRegistry } from '../../../packages/platform/src/substrates/registry.js';
import type { RuntimeSubstrate, RuntimeUpstream } from '../../../packages/platform/src/substrates/types.js';
import { createTestPlatformDb } from '../native-platform-db-test-helper.js';
const machine = { machineId: '00000000-0000-4000-8000-000000002730', clerkUserId: 'user_owner', handle: 'alice', runtimeSlot: 'primary', runtimeTokenEpoch: 1,
  provisioningClass: 'customer', status: 'running', activationState: 'authorized', substrate: 'metal', generation: 3, publicIPv4: null,
  recoveryOldServerId: null, recoveryOldPublicIPv4: null, metalHostId: 'host-1', metalVmId: 'vm-1' };
const metal = { kind: 'metal', startsOnDemand: false, ensureRunning: async () => ({ state: 'running' }),
  resolveUpstream: (m, target) => m.status === 'running' && m.metalHostId === 'host-1' && m.metalVmId === 'vm-1' && m.generation === 3 ? { url: `https://metal.example${target.path}`,
    hostHeader: 'app.matrix-os.com', tlsServerName: 'metal.example', headers: { 'x-matrix-vm-target': 'vm-1:3' } } : null } as RuntimeSubstrate;
const deliver = (fetchUpstream: (url: string, init: RequestInit, upstream: RuntimeUpstream) => Promise<Response>) => createFactoryMachineDelivery({
  db: undefined as never, platformSecret: 'platform-secret', substrates: createSubstrateRegistry([metal]), loadMachine: async () => undefined, fetchUpstream,
}).deliver(machine, { type: 'employee.status.request' } as unknown as FactoryRelayMessage, { originSlot: 'primary' });
it('routes a metal-hosted computer by its placement with the ingress headers and verified transport', async () => {
  const fetchUpstream = vi.fn(async (_url: string, _init: RequestInit, _upstream: RuntimeUpstream) => Response.json({ ok: true }));
  expect(await deliver(fetchUpstream)).toEqual({ status: 200, body: { ok: true } });
  const [[url, init, upstream]] = fetchUpstream.mock.calls; expect([url, new Headers(init.headers).get('x-matrix-vm-target'), upstream.tlsServerName]).toEqual(['https://metal.example/api/internal/factory/deliver', 'vm-1:3', 'metal.example']);
});
it('cancels a response without Content-Length once it passes 64 KiB', async () => {
  let pulled = 0, cancelled = false; const body = new ReadableStream<Uint8Array>({ pull: (c) => { pulled += 1; c.enqueue(new Uint8Array(16 * 1024)); }, cancel: () => { cancelled = true; } });
  expect([(await deliver(async () => new Response(body))).status, cancelled, pulled <= 8]).toEqual([502, true, true]);
});
it('records a woken coordinator as running so the reloaded target routes', async () => {
  const { db } = await createTestPlatformDb();
  try {
    await sql`INSERT INTO metal_hosts(id,name,api_url,ingress_host,status,memory_capacity_mib,admission_ceiling_mib) VALUES ('host-1','h','https://hostd.example','metal.example','active',65536,57344)`.execute(db.executor);
    await sql`INSERT INTO user_machines(machine_id,clerk_user_id,handle,runtime_slot,status,provisioned_at,provisioning_class,substrate,generation,metal_host_id,metal_vm_id)
      VALUES (${machine.machineId},'user_owner','alice','primary','suspended',NOW(),'customer','metal',3,'host-1','vm-1')`.execute(db.executor);
    const result = await createFactoryMachineDelivery({ db, platformSecret: 'platform-secret', substrates: createSubstrateRegistry([metal]),
      loadMachine: (id) => getFactoryMachineById(db, id), fetchUpstream: async () => Response.json({ ok: true }),
    }).deliver((await getFactoryMachineById(db, machine.machineId))!, { type: 'employee.status.request' } as unknown as FactoryRelayMessage, { originSlot: 'primary', wake: true });
    expect([result.status, (await getFactoryMachineById(db, machine.machineId))?.status]).toEqual([200, 'running']);
  } finally { await db.destroy(); }
}, 30_000);
