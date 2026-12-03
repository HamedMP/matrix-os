import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BillingEntitlement } from '../../packages/platform/src/billing.js';
import { getUserMachine, insertUserMachine, upsertBillingEntitlement, type PlatformDB } from '../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../packages/platform/src/free-tier/free-entitlement.js';
import { createFreeRuntimeLifecycleReporter, type FreeTierTelemetry } from '../../packages/platform/src/free-tier/telemetry.js';
import { createOwnerTelemetryRuntime } from '../../packages/platform/src/owner-telemetry-runtime.js';
import { createMetalHostsRepository } from '../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createSubstrateRegistry } from '../../packages/platform/src/substrates/registry.js';
import { decideOnDemandWake } from '../../packages/platform/src/substrates/substrate-wake.js';
import type { RuntimeSubstrate } from '../../packages/platform/src/substrates/types.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './platform-db-test-helper.js';

/**
 * Free runtime lifecycle events (ENG-520): ready, failed and woke are reported
 * only for free metal runtimes, with the owner as distinct id. Faults
 * detected: a paid or VPS runtime reported as free, a wake reported without
 * its trigger, a lost build duration, and a pending-check backlog that grows
 * without bound.
 */

const NOW = new Date('2026-11-21T12:00:00.000Z');

function paid(owner: string): BillingEntitlement {
  return {
    ...buildFreeEntitlement(owner, NOW), source: 'stripe', planSlug: 'matrix_starter', status: 'active',
    defaultServerType: 'cpx22', allowedServerTypes: ['cpx22'], stripeSubscriptionId: 'sub_1', stripePriceId: 'price_1',
  };
}

function telemetrySpy() {
  return { ready: vi.fn(), failed: vi.fn(), woke: vi.fn(), buildStarted: vi.fn() } as unknown as FreeTierTelemetry & Record<string, ReturnType<typeof vi.fn>>;
}

describe('free runtime lifecycle reporter', () => {
  let db: PlatformDB;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
      status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
  });

  afterEach(async () => {
    await destroyTestPlatformDb(db);
  });

  async function seed(owner: string, plan: 'free' | 'paid', status = 'suspended') {
    await upsertBillingEntitlement(db, plan === 'free' ? buildFreeEntitlement(owner, NOW) : paid(owner));
    const machineId = `m-${owner}`;
    await insertUserMachine(db, {
      machineId, clerkUserId: owner, handle: owner.replace('user_', ''), status, provisionedAt: '2026-11-21T11:58:30.000Z',
      substrate: 'metal', metalHostId: 'host-a', metalVmId: 'vm_0123456789abcdef01234567', hetznerServerId: null, publicIPv4: null,
    });
    return machineId;
  }

  it('reports ready with the build duration for a free metal runtime only', async () => {
    const free = await seed('user_free', 'free', 'running');
    const paidMachine = await seed('user_paid', 'paid', 'running');
    const telemetry = telemetrySpy();
    const reporter = createFreeRuntimeLifecycleReporter({ db, telemetry });

    reporter.registered((await getUserMachine(db, free))!, NOW);
    reporter.registered((await getUserMachine(db, paidMachine))!, NOW);
    reporter.registered({ machineId: 'vps-1', clerkUserId: 'user_vps', substrate: 'vps', provisionedAt: null }, NOW);
    await reporter.drain();

    expect(telemetry.ready).toHaveBeenCalledExactlyOnceWith({ clerkUserId: 'user_free', machineId: free, buildDurationMs: 90_000 });
  });

  it('reports a failed build and a free tier build start, and skips a paid failure or paid build', async () => {
    const free = await seed('user_free', 'free');
    const paidMachine = await seed('user_paid', 'paid');
    const telemetry = telemetrySpy();
    const reporter = createFreeRuntimeLifecycleReporter({ db, telemetry });

    reporter.metal.buildFailed?.({ clerkUserId: 'user_free', machineId: free, failureCode: 'registration_timeout' });
    reporter.metal.buildFailed?.({ clerkUserId: 'user_paid', machineId: paidMachine, failureCode: 'registration_timeout' });
    reporter.metal.buildStarted?.({ clerkUserId: 'user_free', machineId: free, tier: 'free', attempt: 2 });
    reporter.metal.buildStarted?.({ clerkUserId: 'user_paid', machineId: paidMachine, tier: 'paid', attempt: 1 });
    await reporter.drain();

    expect(telemetry.failed).toHaveBeenCalledExactlyOnceWith({ clerkUserId: 'user_free', machineId: free, failureCode: 'registration_timeout' });
    expect(telemetry.buildStarted).toHaveBeenCalledExactlyOnceWith({ clerkUserId: 'user_free', machineId: free, attempt: 2 });
  });

  it('drops events above the pending-check cap and logs a failed check instead of throwing', async () => {
    const free = await seed('user_free', 'free');
    const telemetry = telemetrySpy();
    const log = vi.fn();
    const reporter = createFreeRuntimeLifecycleReporter({ db, telemetry, log, maxPending: 1 });
    const input = { machineId: free, clerkUserId: 'user_free', trigger: 'request' as const, wakeDurationMs: 5 };

    reporter.woke(input);
    reporter.woke(input);
    await reporter.drain();
    expect(telemetry.woke).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('dropped free_runtime_woke'));

    const broken = createFreeRuntimeLifecycleReporter({ db: { executor: { selectFrom: () => { throw new Error('db down'); } } } as never, telemetry, log });
    broken.woke(input);
    await broken.drain();
    expect(log).toHaveBeenCalledWith('[free-tier] free_runtime_woke telemetry check failed: Error');
  });

  it('an owner request wakes a sleeping free runtime and reports trigger and duration; a WebSocket reports websocket', async () => {
    const free = await seed('user_free', 'free');
    const telemetry = telemetrySpy();
    const reporter = createFreeRuntimeLifecycleReporter({ db, telemetry });
    const substrate = {
      kind: 'metal', startsOnDemand: true, resolveUpstream: () => null,
      ensureRunning: async () => ({ state: 'running' as const }),
      onResumed: (ref: { machineId: string }, info?: { clerkUserId: string; trigger: 'request' | 'websocket' | 'scheduled' | 'sleep_cancelled'; wakeDurationMs: number }) => {
        if (info) reporter.woke({ machineId: ref.machineId, ...info });
      },
    } as unknown as RuntimeSubstrate;
    const substrates = createSubstrateRegistry([substrate]);
    const identity = { userId: 'user_free', source: 'auth' };

    const decision = await decideOnDemandWake({ db, substrates, machine: (await getUserMachine(db, free))!, identity });
    expect(decision.kind).toBe('proceed');
    await db.executor.updateTable('user_machines').set({ status: 'suspended' }).where('machine_id', '=', free).execute();
    await decideOnDemandWake({ db, substrates, machine: (await getUserMachine(db, free))!, identity, trigger: 'websocket' });
    // Already running: no transition, no event.
    await decideOnDemandWake({ db, substrates, machine: (await getUserMachine(db, free))!, identity });
    await reporter.drain();

    expect(telemetry.woke.mock.calls.map(([input]) => [input.trigger, input.clerkUserId, typeof input.wakeDurationMs])).toEqual([
      ['request', 'user_free', 'number'], ['websocket', 'user_free', 'number'],
    ]);
  });
});

describe('owner telemetry startup composition', () => {
  it('sends events with person properties through one tracker and bounds shutdown', async () => {
    const captureEvent = vi.fn(async () => true);
    const shutdown = vi.fn(async () => undefined);
    const runtime = createOwnerTelemetryRuntime({ db: {} as PlatformDB, env: {}, tracker: { captureEvent, shutdown } });

    runtime.telemetry.admitted({ clerkUserId: 'user_1', admittedAt: NOW, source: 'explicit', inviteRequired: false });
    await runtime.shutdown();

    expect(captureEvent).toHaveBeenCalledWith('free_plan_admitted', {
      distinctId: 'user_1', properties: { request_source: 'explicit', invite_required: false },
      set: { matrix_plan: 'matrix_free', matrix_substrate: 'metal', matrix_plan_status: 'active' },
      setOnce: { free_admitted_at: NOW.toISOString() },
    });
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it('writes Clerk metadata only when CLERK_SECRET_KEY is configured', async () => {
    const { db } = await createTestPlatformDb();
    await upsertBillingEntitlement(db, buildFreeEntitlement('user_1', NOW));
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const tracker = { captureEvent: vi.fn(async () => true), shutdown: vi.fn(async () => undefined) };
    try {
      await createOwnerTelemetryRuntime({ db, env: {}, tracker }).planSync.sync('user_1');
      expect(fetch).not.toHaveBeenCalled();
      await createOwnerTelemetryRuntime({ db, env: { CLERK_SECRET_KEY: 'sk_test_x' }, tracker }).planSync.sync('user_1');
      expect(fetch).toHaveBeenCalledWith('https://api.clerk.com/v1/users/user_1/metadata', expect.objectContaining({ method: 'PATCH' }));
    } finally {
      fetch.mockRestore();
      await destroyTestPlatformDb(db);
    }
  });
});
