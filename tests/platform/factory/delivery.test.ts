import { describe, expect, it, vi } from 'vitest';
import type { FactoryRelayMessage } from '@matrix-os/contracts/factory';
import type { FactoryMachineRow } from '../../../packages/platform/src/factory/database.js';
import { createFactoryMachineDelivery } from '../../../packages/platform/src/factory/delivery.js';
import { createSubstrateRegistry } from '../../../packages/platform/src/substrates/registry.js';
import type { RoutableMachine, RuntimeSubstrate, RuntimeUpstream } from '../../../packages/platform/src/substrates/types.js';

const message = {
  type: 'github.event', deliveryId: 'delivery-1', event: 'pull_request', repo: 'acme/app',
  receivedAt: '2026-11-30T10:00:00.000Z', payload: {},
} as unknown as FactoryRelayMessage;

function machine(overrides: Partial<FactoryMachineRow> = {}): FactoryMachineRow {
  return {
    machineId: '00000000-0000-4000-8000-000000002730', clerkUserId: 'user_owner', handle: 'alice', runtimeSlot: 'primary',
    runtimeTokenEpoch: 1, provisioningClass: 'customer', status: 'running', activationState: 'authorized', substrate: 'vps',
    generation: 3, publicIPv4: '203.0.113.7', recoveryOldServerId: null, recoveryOldPublicIPv4: null,
    metalHostId: null, metalVmId: null, ...overrides,
  };
}

function substrate(kind: 'vps' | 'metal', resolve: (machine: RoutableMachine) => RuntimeUpstream | null): RuntimeSubstrate {
  return {
    kind, startsOnDemand: false, resolveUpstream: (routable, target) => {
      const upstream = resolve(routable);
      return upstream ? { ...upstream, url: `${upstream.url}${target.path}` } : null;
    },
    ensureRunning: async () => ({ state: 'running' }),
  } as RuntimeSubstrate;
}

describe('factory machine delivery', () => {
  it('routes a metal-hosted computer through its placement and ingress credentials', async () => {
    const metal = substrate('metal', (routable) => routable.metalHostId === 'host-1' && routable.metalVmId === 'vm-1' && routable.generation === 3
      ? { url: 'https://metal.example:8443', hostHeader: 'app.matrix-os.com', tlsServerName: 'metal.example',
          headers: { 'x-matrix-host-auth': 'ingress-token', 'x-matrix-vm-target': 'vm-1:3' } }
      : null);
    const fetchUpstream = vi.fn(async (_url: string, _init: RequestInit, _upstream?: RuntimeUpstream) => Response.json({ ok: true }));
    const delivery = createFactoryMachineDelivery({
      platformSecret: 'platform-secret', substrates: createSubstrateRegistry([metal]), loadMachine: async () => undefined, fetchUpstream,
    });

    const result = await delivery.deliver(machine({ substrate: 'metal', publicIPv4: null, metalHostId: 'host-1', metalVmId: 'vm-1' }),
      message, { originSlot: 'primary' });

    expect(result).toEqual({ status: 200, body: { ok: true } });
    const [url, init, upstream] = fetchUpstream.mock.calls[0]!;
    expect(url).toBe('https://metal.example:8443/api/internal/factory/deliver');
    const headers = new Headers(init.headers);
    expect(headers.get('x-matrix-host-auth')).toBe('ingress-token');
    expect(headers.get('x-matrix-vm-target')).toBe('vm-1:3');
    expect(upstream?.tlsServerName).toBe('metal.example');
  });

  it('stops reading a response without Content-Length once it passes 64 KiB', async () => {
    const vps = substrate('vps', () => ({ url: 'http://203.0.113.7', hostHeader: 'alice.example' }));
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(16 * 1024).fill(0x61);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 64) { controller.close(); return; }
        controller.enqueue(chunk);
      },
      cancel() { cancelled = true; },
    });
    const delivery = createFactoryMachineDelivery({
      platformSecret: 'platform-secret', substrates: createSubstrateRegistry([vps]), loadMachine: async () => undefined,
      fetchUpstream: async () => new Response(body, { status: 200 }),
    });

    const result = await delivery.deliver(machine(), message, { originSlot: 'primary' });

    expect(result.status).toBe(502);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(8);
  });
});
