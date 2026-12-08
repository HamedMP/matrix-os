import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeLifecycleStatus } from '@matrix-os/contracts/runtime-lifecycle';
import { freePlanSleepSentence } from '@matrix-os/contracts/free-plan-copy';
import { FREE_PLAN_PRESENTATION, freePlanCardSummary } from '@matrix-os/contracts/lifecycle';
import { getUserMachine, insertUserMachine, upsertBillingEntitlement, type PlatformDB } from '../../../packages/platform/src/db.js';
import { buildFreeEntitlement } from '../../../packages/platform/src/free-tier/free-entitlement.js';
import { loadFreeTierIdleSleepMinutes } from '../../../packages/platform/src/free-tier/config.js';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { createMetalHostsRepository } from '../../../packages/platform/src/substrates/metal-hosts-repository.js';
import { createMetalSleeper } from '../../../packages/platform/src/substrates/metal-sleeper.js';
import type { OnDemandRuntimeSubstrate, StopRuntimeResult } from '../../../packages/platform/src/substrates/types.js';
import { createTestPlatformDb, destroyTestPlatformDb } from '../platform-db-test-helper.js';

/**
 * Spec 2792 LC-4 / A2: under Studio v2 the free computer sleeps after 6 h
 * idle, not 60 min. Runs the real sleeper against PGlite with a fixed clock.
 * Faults caught: a free computer put to sleep under its owner after 1 h, a
 * computer never sleeping, a bad threshold accepted at startup, and copy that
 * promises a different threshold from the one the sleeper uses.
 */
const NOW = new Date('2026-12-08T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const IDLE: RuntimeLifecycleStatus = { busy: false, busyReasons: [], nextScheduledAt: null, scheduleComplete: true };
const STUDIO = { MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '360' };

describe('free computer idle threshold', () => {
  let db: PlatformDB;
  let seq = 0;

  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
    await createMetalHostsRepository(db.kysely).upsert({
      id: 'host-a', name: 'host-a', apiUrl: 'https://host-a.metal.example.test:8443', ingressHost: 'host-a.metal.example.test',
      status: 'active', memoryCapacityMib: 131072, admissionCeilingMib: 114688,
    });
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  async function seedIdle(idleMs: number): Promise<string> {
    seq += 1;
    const owner = `user_sleep${seq}`;
    const machineId = `metal-sleep-${seq}`;
    await upsertBillingEntitlement(db, buildFreeEntitlement(owner, NOW));
    await insertUserMachine(db, {
      machineId, clerkUserId: owner, handle: `sleep${seq}`, status: 'running', imageVersion: 'matrix-os-host-dev',
      provisionedAt: '2026-11-01T00:00:00.000Z', substrate: 'metal', generation: 1,
      metalHostId: 'host-a', metalVmId: 'vm_0123456789abcdef01234567', hetznerServerId: null, publicIPv4: null,
      lastActivityAt: new Date(NOW.getTime() - idleMs).toISOString(),
      awakeSince: new Date(NOW.getTime() - 7 * HOUR).toISOString(),
    });
    return machineId;
  }

  function sleeperWith(env: NodeJS.ProcessEnv, flags?: ServerFeatureFlags) {
    const stop = vi.fn(async (): Promise<StopRuntimeResult> => ({ state: 'stopping' }));
    const substrate: OnDemandRuntimeSubstrate = {
      kind: 'metal', startsOnDemand: true, resolveUpstream: () => null, stop,
      ensureRunning: vi.fn(async () => ({ state: 'running' as const })), isSuspended: vi.fn(async () => true),
    };
    const sleeper = createMetalSleeper({
      db, substrate, env, ...(flags ? { flags } : {}),
      log: () => undefined, readLifecycle: vi.fn(async () => ({ ok: true as const, status: IDLE })),
    });
    return { sleeper, stop };
  }

  it('keeps a computer idle 5 h 59 min awake and sleeps one idle 6 h at the Studio v2 threshold', async () => {
    const almost = await seedIdle(6 * HOUR - MINUTE);
    const due = await seedIdle(6 * HOUR);
    const { sleeper, stop } = sleeperWith(STUDIO);

    await sleeper.sleepTick(NOW);

    expect(stop).toHaveBeenCalledTimes(1);
    expect((await getUserMachine(db, almost))?.status).toBe('running');
    expect((await getUserMachine(db, due))?.status).toBe('suspended');
  });

  it('keeps today\'s 60 minutes when the threshold is not configured', async () => {
    const idle = await seedIdle(61 * MINUTE);
    const { sleeper } = sleeperWith({});
    await sleeper.sleepTick(NOW);
    expect((await getUserMachine(db, idle))?.status).toBe('suspended');
  });

  it('switches a running sleeper to the 60-minute threshold when the platform rollout closes', async () => {
    const idle = await seedIdle(61 * MINUTE);
    let enabled = true;
    const evaluate = vi.fn(async () => enabled);
    const flags = { configured: true, evaluate, onFlagChange: () => () => undefined, shutdown: async () => undefined };
    const { sleeper, stop } = sleeperWith(STUDIO, flags);

    await sleeper.sleepTick(NOW);
    expect(stop).not.toHaveBeenCalled();

    enabled = false;
    await sleeper.sleepTick(new Date(NOW.getTime() + MINUTE));
    expect((await getUserMachine(db, idle))?.status).toBe('suspended');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenNthCalledWith(1, 'studio-v2-lifecycle', { distinctId: 'platform:studio-v2-lifecycle' });
    expect(evaluate).toHaveBeenNthCalledWith(2, 'studio-v2-lifecycle', { distinctId: 'platform:studio-v2-lifecycle' });
  });

  it('follows an explicit MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES where the lifecycle capability is installed', async () => {
    const idle = await seedIdle(31 * MINUTE);
    const { sleeper } = sleeperWith({ MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '30' });
    await sleeper.sleepTick(NOW);
    expect((await getUserMachine(db, idle))?.status).toBe('suspended');
  });

  it("keeps today's 60 minutes, as today's Free screens promise, while the capability is off", () => {
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '360' })).toBe(60);
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'all,-studio_v2_lifecycle', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '360' })).toBe(60);
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '360' })).toBe(360);
  });

  it('rejects a threshold outside 15-1440 minutes at startup', () => {
    for (const bad of ['14', '1441', '6h', '-1', '60.5']) {
      expect(() => loadFreeTierIdleSleepMinutes({ MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: bad })).toThrow(/15 to 1440/);
      expect(() => sleeperWith({ MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: bad })).toThrow(/15 to 1440/);
    }
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'all', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '15' })).toBe(15);
    expect(loadFreeTierIdleSleepMinutes(STUDIO)).toBe(360);
    expect(loadFreeTierIdleSleepMinutes({})).toBe(60);
  });

  // Codex review P1: turning the capability on without the override kept 60 minutes.
  it('defaults to six hours where the lifecycle capability is installed and no threshold is set', () => {
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'all' })).toBe(360);
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: ' ' })).toBe(360);
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '90' })).toBe(90);
    expect(loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'studio_v2' })).toBe(60);
    expect(() => loadFreeTierIdleSleepMinutes({ MATRIX_FLAGS: 'all', MATRIX_FREE_TIER_IDLE_SLEEP_MINUTES: '6h' })).toThrow(/15 to 1440/);
  });

  it('sleeps a computer idle 6 h, not 1 h, when only the capability is set', async () => {
    const hourIdle = await seedIdle(61 * MINUTE);
    const due = await seedIdle(6 * HOUR);
    const { sleeper } = sleeperWith({ MATRIX_FLAGS: 'studio_v2,studio_v2_lifecycle' });
    await sleeper.sleepTick(NOW);
    expect((await getUserMachine(db, hourIdle))?.status).toBe('running');
    expect((await getUserMachine(db, due))?.status).toBe('suspended');
  });

  it('derives the sleep sentence from the same value', () => {
    expect(freePlanSleepSentence(360)).toContain('after 6 hours without use');
    expect(freePlanSleepSentence(60)).toContain('after 60 minutes without use');
    expect(freePlanSleepSentence(90)).toContain('after 90 minutes without use');
    expect(freePlanSleepSentence(1440)).toContain('after 24 hours without use');
    expect(freePlanCardSummary(360)).toBe('Shared · sleeps after 6 h idle · starter AI credit');
    expect(freePlanCardSummary(90)).toBe('Shared · sleeps after 90 min idle · starter AI credit');
    expect(FREE_PLAN_PRESENTATION.summary).toBe(freePlanCardSummary(360));
  });
});

describe('sign-up page sleep promise', () => {
  it('matches the configured threshold, and today\'s copy when unset', async () => {
    const { FREE_PLAN_COPY } = await import('@matrix-os/contracts/free-plan-copy');
    const { freePlanSignUpStory } = await import('../../../packages/platform/src/auth-page-free-plan.js');
    const open = { freePlanAvailable: true, freeSignupOffer: true };
    expect(freePlanSleepSentence(60)).toBe(FREE_PLAN_COPY.sleep);
    expect(freePlanSignUpStory('sign-up', { ...open, freeSleepMinutes: 360 })?.proofRows.join(' ')).toContain('6 hours');
    expect(freePlanSignUpStory('sign-up', { ...open, freeSleepMinutes: 60 })?.proofRows.join(' ')).toContain('60 minutes');
  });
});
