import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustomerVpsError } from '../../packages/platform/src/customer-vps-errors.js';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { createFleetLifecycle } from '../../packages/platform/src/fleet-admin/lifecycle.js';
import { startFleetActionWorker } from '../../packages/platform/src/fleet-admin/wiring.js';
import { createSubstrateRegistry } from '../../packages/platform/src/substrates/registry.js';
import type { OnDemandRuntimeSubstrate } from '../../packages/platform/src/substrates/types.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Spec 2731 §5.2 (ENG-623): staff lifecycle actions go through the existing
 * fenced paths. Faults detected: a sleep recorded for the wrong generation or
 * a machine that changed state; a VPS service refusal reported as an unknown
 * outcome; and a reconcile worker that keeps running after stop.
 */

let db: PlatformDB;
beforeEach(async () => {
  ({ db } = await createTestPlatformDb());
  await createMetalHostsRepository(db.kysely).upsert({
    id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.example.com', ingressHost: 'host-a.example.com',
    status: 'active', memoryCapacityMib: 1024, admissionCeilingMib: 1024,
  });
  await db.executor.insertInto('user_machines').values({
    machine_id: 'mach-1', clerk_user_id: 'user_a1', handle: 'alice', provisioned_at: '2026-12-01T00:00:00.000Z',
    status: 'running', substrate: 'metal', metal_host_id: 'host-a', generation: 3,
  } as never).execute();
});
afterEach(async () => { await destroyTestPlatformDb(db); });

function metal(overrides: Partial<OnDemandRuntimeSubstrate> = {}): OnDemandRuntimeSubstrate {
  return {
    kind: 'metal', startsOnDemand: true,
    resolveUpstream: () => null,
    ensureRunning: async () => ({ state: 'running' }),
    stop: async () => ({ state: 'stopping' }),
    isSuspended: async () => true,
    ...overrides,
  } as OnDemandRuntimeSubstrate;
}

async function freeOwner() {
  await db.executor.insertInto('billing_entitlements').values({
    clerk_user_id: 'user_a1', source: 'free', plan_slug: 'free', status: 'active', max_runtime_slots: 1, included_runtime_slots: 1,
    addon_runtime_slots: 0, default_server_type: '', allowed_server_types: '[]', effective_from: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
  } as never).execute();
}

describe('fleet lifecycle', () => {
  beforeEach(async () => { await freeOwner(); });

  it('refuses to sleep a runtime whose owner is no longer on the free plan', async () => {
    await db.executor.insertInto('billing_entitlement_overrides').values({
      id: 'o1', clerk_user_id: 'user_a1', plan_slug: 'builder', status: 'active', max_runtime_slots: 1, included_runtime_slots: 1,
      addon_runtime_slots: 0, default_server_type: 'cpx22', allowed_server_types: '[]', reason: 'paid', created_by: 'x',
      expires_at: null, revoked_at: null, created_at: '2026-12-01T00:00:00.000Z',
    } as never).execute();
    const stop = vi.fn(async () => ({ state: 'stopping' as const }));
    const lifecycle = createFleetLifecycle({ db, substrates: createSubstrateRegistry([metal({ stop })]), confirmPollMs: 1 });
    await expect(lifecycle.sleep('mach-1')).rejects.toMatchObject({ code: 'conflict' });
    expect(stop).not.toHaveBeenCalled();
  });

  it('resumes instead of recording sleep when the owner becomes paid mid-suspend', async () => {
    const ensureRunning = vi.fn(async () => ({ state: 'running' as const }));
    const lifecycle = createFleetLifecycle({
      db, confirmPollMs: 1,
      substrates: createSubstrateRegistry([metal({
        ensureRunning,
        isSuspended: async () => {
          await db.executor.updateTable('billing_entitlements').set({ source: 'stripe' }).where('clerk_user_id', '=', 'user_a1').execute();
          return true;
        },
      })]),
    });
    await expect(lifecycle.sleep('mach-1')).rejects.toMatchObject({ code: 'conflict' });
    expect(ensureRunning).toHaveBeenCalledOnce();
    expect((await db.executor.selectFrom('user_machines').select('status').where('machine_id', '=', 'mach-1').executeTakeFirstOrThrow()).status).toBe('running');
  });

  it('records a confirmed sleep with a compare-and-set on the suspended generation', async () => {
    const stop = vi.fn(async () => ({ state: 'stopping' as const }));
    const lifecycle = createFleetLifecycle({ db, substrates: createSubstrateRegistry([metal({ stop })]), confirmPollMs: 1 });
    expect(await lifecycle.sleep('mach-1')).toBe('suspended');
    expect(stop).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'mach-1', generation: 3 }), expect.any(AbortSignal));
    const row = await db.executor.selectFrom('user_machines').select(['status', 'awake_since']).where('machine_id', '=', 'mach-1').executeTakeFirstOrThrow();
    expect(row).toEqual({ status: 'suspended', awake_since: null });
  });

  it('does not overwrite a machine replaced while it was suspending', async () => {
    const lifecycle = createFleetLifecycle({
      db, confirmPollMs: 1,
      substrates: createSubstrateRegistry([metal({
        isSuspended: async () => {
          await db.executor.updateTable('user_machines').set({ generation: 4 }).where('machine_id', '=', 'mach-1').execute();
          return true;
        },
      })]),
    });
    await lifecycle.sleep('mach-1');
    const row = await db.executor.selectFrom('user_machines').select(['status', 'generation']).where('machine_id', '=', 'mach-1').executeTakeFirstOrThrow();
    expect(row).toEqual({ status: 'running', generation: 4 });
  });

  it('maps VPS service refusals to stable codes', async () => {
    const lifecycle = createFleetLifecycle({
      db,
      customerVps: {
        resize: async () => { throw new CustomerVpsError(409, 'invalid_state', 'Machine state changed'); },
        delete: async () => { throw new CustomerVpsError(404, 'not_found', 'Machine not found'); },
      },
    });
    await expect(lifecycle.resize('mach-1', 'cpx32')).rejects.toMatchObject({ code: 'conflict' });
    await expect(lifecycle.destroy('mach-1')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('is unavailable without a metal substrate', async () => {
    await expect(createFleetLifecycle({ db }).wake('mach-1')).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('fleet action worker', () => {
  it('reconciles until there is nothing left and stops cleanly', async () => {
    vi.useFakeTimers();
    try {
      let left = 3;
      const reconcileOne = vi.fn(async () => left-- > 0);
      const worker = startFleetActionWorker(db, { reconcileOne }, () => {}, 1000);
      await vi.advanceTimersByTimeAsync(1000);
      await worker.drain();
      expect(reconcileOne).toHaveBeenCalledTimes(4);
      worker.stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(reconcileOne).toHaveBeenCalledTimes(4);
    } finally { vi.useRealTimers(); }
  });
});
