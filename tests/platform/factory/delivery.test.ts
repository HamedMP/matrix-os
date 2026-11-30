import { expect, it, vi } from 'vitest';
import type { FactoryRelayMessage } from '@matrix-os/contracts/factory';
import { createFactoryMachineDelivery } from '../../../packages/platform/src/factory/delivery.js';
import { createSubstrateRegistry } from '../../../packages/platform/src/substrates/registry.js';
import type { RuntimeSubstrate, RuntimeUpstream } from '../../../packages/platform/src/substrates/types.js';
const machine = { machineId: '00000000-0000-4000-8000-000000002730', clerkUserId: 'user_owner', handle: 'alice', runtimeSlot: 'primary', runtimeTokenEpoch: 1,
  provisioningClass: 'customer', status: 'running', activationState: 'authorized', substrate: 'metal', generation: 3, publicIPv4: null,
  recoveryOldServerId: null, recoveryOldPublicIPv4: null, metalHostId: 'host-1', metalVmId: 'vm-1' };
const metal = { kind: 'metal', startsOnDemand: false, ensureRunning: async () => ({ state: 'running' }),
  resolveUpstream: (m, target) => m.metalHostId === 'host-1' && m.metalVmId === 'vm-1' && m.generation === 3 ? { url: `https://metal.example${target.path}`,
    hostHeader: 'app.matrix-os.com', tlsServerName: 'metal.example', headers: { 'x-matrix-vm-target': 'vm-1:3' } } : null } as RuntimeSubstrate;
const deliver = (fetchUpstream: (url: string, init: RequestInit, upstream: RuntimeUpstream) => Promise<Response>) => createFactoryMachineDelivery({
  platformSecret: 'platform-secret', substrates: createSubstrateRegistry([metal]), loadMachine: async () => undefined, fetchUpstream,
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
