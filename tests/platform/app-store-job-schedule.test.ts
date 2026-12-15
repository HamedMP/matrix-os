import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAppStoreJobIfDue } from '../../packages/platform/src/app-store/job-schedule.js';
import { createAppStoreRuntime } from '../../packages/platform/src/app-store/runtime.js';
import { insertUserMachine, type PlatformDB } from '../../packages/platform/src/db.js';
import { createTestPlatformDb, destroyTestPlatformDb } from './native-platform-db-test-helper.js';

/**
 * When the App Store jobs run (spec 2796). Workers restart more often than a
 * day, so the schedule lives in Postgres. Faults detected: a daily job that
 * never runs because every restart resets a process timer, a job that runs on
 * every check or on two workers at once, a failed run retried on every check,
 * timers left running after shutdown, Stripe conflicts (spec 2796
 * double-billing guards) that are never swept after startup, and ended
 * sandbox computers never removed.
 */

const NOW = new Date('2026-12-14T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const later = (ms: number) => new Date(NOW.getTime() + ms);

describe('App Store job schedule', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb());
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await destroyTestPlatformDb(db);
  });

  const daily = (run: () => Promise<unknown>) => ({ name: 'daily' as const, periodMs: DAY, run });
  const lastRun = () => db.executor.selectFrom('app_store_job_runs').select(['job', 'completed_at', 'lease_until']).execute();

  it('runs a job the first time it is checked, then once a period, whichever worker checks', async () => {
    const run = vi.fn(async () => {});
    expect(await runAppStoreJobIfDue(db, daily(run), NOW)).toBe(true);
    expect(await lastRun()).toEqual([{ job: 'daily', completed_at: NOW, lease_until: null }]);
    // A worker that started since (a restart, or another instance) checks hourly: not due yet.
    for (let hour = 1; hour < 24; hour += 1) {
      expect(await runAppStoreJobIfDue(db, daily(run), later(hour * HOUR))).toBe(false);
    }
    expect(run).toHaveBeenCalledTimes(1);
    expect(await runAppStoreJobIfDue(db, daily(run), later(DAY))).toBe(true);
    expect(run).toHaveBeenCalledTimes(2);
    expect(await lastRun()).toEqual([{ job: 'daily', completed_at: later(DAY), lease_until: null }]);
  });

  it('keeps each job on its own schedule', async () => {
    const run = vi.fn(async () => {});
    await runAppStoreJobIfDue(db, daily(run), NOW);
    expect(await runAppStoreJobIfDue(db, { name: 'reconcile', periodMs: HOUR, run }, NOW)).toBe(true);
    expect(await runAppStoreJobIfDue(db, { name: 'reconcile', periodMs: HOUR, run }, later(HOUR))).toBe(true);
    expect(await runAppStoreJobIfDue(db, daily(run), later(HOUR))).toBe(false);
  });

  it('never runs a job on two workers at once', async () => {
    let finish: () => void = () => {};
    const slow = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const first = runAppStoreJobIfDue(db, daily(slow), NOW);
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    expect(await runAppStoreJobIfDue(db, daily(slow), later(1000))).toBe(false);
    finish();
    expect(await first).toBe(true);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('tries a failed run again after a pause, not on every check, and runs a run abandoned mid-way after its lease', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const failing = vi.fn(async () => { throw new Error('apple down'); });
    expect(await runAppStoreJobIfDue(db, daily(failing), NOW)).toBe(true);
    expect(await runAppStoreJobIfDue(db, daily(failing), later(5 * 60 * 1000))).toBe(false);
    expect(await runAppStoreJobIfDue(db, daily(failing), later(16 * 60 * 1000))).toBe(true);
    expect(failing).toHaveBeenCalledTimes(2);

    // A worker died holding the lease.
    await db.executor.updateTable('app_store_job_runs').set({ lease_until: later(HOUR) }).execute();
    const run = vi.fn(async () => {});
    expect(await runAppStoreJobIfDue(db, daily(run), later(30 * 60 * 1000))).toBe(false);
    expect(await runAppStoreJobIfDue(db, daily(run), later(HOUR + 1000))).toBe(true);
  });

  describe('runtime', () => {
    const env = (): NodeJS.ProcessEnv => ({
      APP_STORE_PURCHASES_ENABLED: 'true',
      APP_STORE_SERVER_API_KEY: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
        .export({ type: 'pkcs8', format: 'pem' }).toString(),
      APP_STORE_SERVER_KEY_ID: 'ABC123DEF4',
      APP_STORE_ISSUER_ID: '57246542-96fe-1a63-e053-0824d011072a',
    });
    const start = () => createAppStoreRuntime({ db, env: env(), featureFlags: undefined, backgroundWorkersEnabled: true });
    /** A sweep is over once it has written its row. */
    const sweptTimes = async (id: string) => (await db.executor.selectFrom('app_store_stripe_conflicts').select('attempts')
      .where('stripe_subscription_id', '=', id).executeTakeFirstOrThrow()).attempts;

    it('checks the jobs soon after it starts, without waiting a full period', async () => {
      // Apple is unreachable here; the jobs log that and still count as run.
      const apple = vi.fn(async () => new Response(null, { status: 503 }));
      vi.stubGlobal('fetch', apple);
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
      const runtime = await start();
      try {
        await vi.advanceTimersByTimeAsync(31_000);
        await vi.waitFor(async () => expect((await lastRun()).filter((row) => row.completed_at).map((row) => row.job).sort())
          .toEqual(['daily', 'reconcile', 'sweep']));
        expect(apple.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/inApps/v1/notifications/history']);
      } finally {
        await runtime.shutdown();
      }
    });

    /**
     * The five-minute checks with only the interval and the clock faked: the Postgres pool keeps its own
     * real timers, which a five-minute jump of fake setTimeout would fire mid-connect.
     */
    const conflictRuntime = async (subscriptionId: string, settleAppStoreConflict: () => Promise<never>) => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await db.executor.insertInto('app_store_stripe_conflicts').values({
        stripe_subscription_id: subscriptionId, clerk_user_id: 'user_conflict', direction: 'test_account', original_transaction_id: null,
        status: 'pending', refund_id: null, refund_status: null, machine_id: null, resize_server_type: null, resize_status: null,
        lease_until: null, created_at: NOW, updated_at: NOW, completed_at: null,
      }).execute();
      vi.useFakeTimers({ now: NOW, toFake: ['setInterval', 'clearInterval', 'Date'] });
      return createAppStoreRuntime({
        db, env: env(), featureFlags: undefined, backgroundWorkersEnabled: true, stripe: { settleAppStoreConflict },
      });
    };

    it('sweeps Stripe conflicts on every five-minute check', async () => {
      // Stripe cannot be reached yet, so the conflict comes due again a few minutes later each time.
      const settleAppStoreConflict = vi.fn(async (): Promise<never> => { throw new Error('Stripe unreachable'); });
      const runtime = await conflictRuntime('sub_wiring', settleAppStoreConflict);
      // Only once a sweep is over is the next check certain to sweep again.
      const swept = async (times: number) => {
        await vi.waitFor(async () => expect(await sweptTimes('sub_wiring')).toBe(times));
        expect(settleAppStoreConflict).toHaveBeenCalledTimes(times);
      };
      try {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await swept(1);
        expect(settleAppStoreConflict).toHaveBeenCalledWith(expect.objectContaining({ subscriptionId: 'sub_wiring', refundRound: 0 }));
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await swept(2);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await swept(3);
      } finally {
        await runtime.shutdown();
      }
    });

    it('runs Apple\'s jobs while a slow conflict sweep is still going', async () => {
      let finish = () => {};
      const settleAppStoreConflict = vi.fn(() => new Promise<never>((_, reject) => { finish = () => reject(new Error('Stripe slow')); }));
      const runtime = await conflictRuntime('sub_slow', settleAppStoreConflict);
      try {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await vi.waitFor(() => expect(settleAppStoreConflict).toHaveBeenCalledTimes(1));
        await vi.waitFor(async () => expect((await lastRun()).filter((row) => row.completed_at).map((row) => row.job).sort())
          .toEqual(['daily', 'reconcile', 'sweep']));
        // Checks after the row's lease ran out skip the sweep still going rather than starting a second one.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(settleAppStoreConflict).toHaveBeenCalledTimes(1);
      } finally {
        // The sweep writes its row before the database goes away.
        finish();
        await vi.waitFor(async () => expect(await sweptTimes('sub_slow')).toBe(1));
        await runtime.shutdown();
      }
    });

    it('removes an ended sandbox computer in the hourly sweep, through the platform delete path', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      // A test account's computer whose sandbox plan ended two days ago (the jobs run on the real clock).
      const ended = new Date(Date.now() - 2 * DAY);
      await insertUserMachine(db, {
        machineId: 'machine-sandbox', clerkUserId: 'user_tester', handle: 'tester', status: 'running',
        runtimeSlot: 'primary', provisionedAt: new Date(ended.getTime() - DAY).toISOString(),
      });
      await db.executor.insertInto('app_store_subscriptions').values({
        original_transaction_id: '2000000900000001', clerk_user_id: 'user_tester', product_id: 'com.matrixos.mobile.plan.starter.monthly',
        plan_slug: 'matrix_starter', status: 'expired', expires_at: ended, auto_renew: false, environment: 'Sandbox',
        region_slug: 'region_ash', claimed_by: 'purchase', last_signed_at: ended, created_at: ended, updated_at: ended,
      }).execute();
      await db.executor.insertInto('app_store_machines').values({
        machine_id: 'machine-sandbox', clerk_user_id: 'user_tester', original_transaction_id: '2000000900000001',
        environment: 'Sandbox', created_at: ended,
      }).execute();
      const remove = vi.fn(async (machineId: string) => ({ deleted: true as const, machineId, status: 'deleted' as const }));
      vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
      const runtime = await createAppStoreRuntime({
        db, env: { ...env(), APP_STORE_SANDBOX_ALLOWLIST: 'user_tester' }, featureFlags: undefined, backgroundWorkersEnabled: true,
        customerVps: { resize: vi.fn(), delete: remove },
      });
      try {
        await vi.advanceTimersByTimeAsync(31_000);
        await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('machine-sandbox'));
      } finally {
        await runtime.shutdown();
      }
    });

    it('runs nothing after shutdown', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
      const runtime = await start();
      await runtime.shutdown();
      await vi.advanceTimersByTimeAsync(DAY);
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await lastRun()).toEqual([]);
    });
  });
});
