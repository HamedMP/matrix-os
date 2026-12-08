import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { startGrowthWorkers } from '../../../packages/platform/src/growth/workers.js';
import { registerGrowthWorkers } from '../../../packages/platform/src/growth/register.js';
import { inviteNext, releaseExpiredHolds, HOLD_DURATION_MS, HOLD_CLAIM_GRACE_MS } from '../../../packages/platform/src/growth/holds-repository.js';
import { paceInvites } from '../../../packages/platform/src/growth/invite-pacer.js';
import { getFreeTierInvite } from '../../../packages/platform/src/free-tier/invites.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

const T0 = new Date('2026-12-08T09:00:00.000Z');
const env = {
  MATRIX_FLAGS: 'studio_v2, studio_v2_growth',
  MATRIX_FREE_TIER_MAX_RUNTIMES: '5',
  PLATFORM_SECRET: 's'.repeat(32),
};
const join = (db: PlatformDB, clerkUserId: string) => joinWaitlist(db, {
  regionId: REGION.id, clerkUserId, emailHmac: 'c'.repeat(64), useCase: 'coding', now: T0,
});

describe('growth worker lifetime', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([false, true])('paces by owner eligibility with platform subject set to %s', async (platformEnabled) => {
    const db = await growthDb(5);
    try {
      await join(db, 'user_outside');
      await join(db, 'user_inside');
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(T0);
      const capture = vi.fn();
      const workers = registerGrowthWorkers({
        db, env, enabled: true, capture,
        flags: {
          configured: true,
          evaluate: async (_flag, context) => context?.distinctId === 'matrix-platform'
            ? platformEnabled : context?.distinctId === 'user_inside',
          onFlagChange: () => () => {}, shutdown: async () => {},
        },
      });
      try {
        await vi.advanceTimersByTimeAsync(300_000);
        await vi.waitFor(() => expect(capture).toHaveBeenCalledWith(
          'matrix_waitlist_invited', { region: REGION.id, source: 'pacer' }, { distinctId: 'user_inside' },
        ), { timeout: 500 });
      } finally {
        await workers?.stop();
      }
      expect(await getFreeTierInvite(db, 'user_outside')).toBeUndefined();
    } finally {
      vi.useRealTimers();
      await destroyTestPlatformDb(db);
    }
  });

  it.each(['pacer', 'sweeper'] as const)('drains one row and stops taking work in the %s', async (kind) => {
    const db = await growthDb(5);
    try {
      for (const owner of ['user_first', 'user_second']) await join(db, owner);
      const sweeping = kind === 'sweeper';
      if (sweeping) await inviteNext(db, { regionId: REGION.id, count: 2, at: T0, invitedBy: 'ops' });
      const at = sweeping ? new Date(T0.getTime() + HOLD_DURATION_MS + HOLD_CLAIM_GRACE_MS) : T0;
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const stopped = Promise.withResolvers<void>();
      const processed = vi.fn(() => stopped.resolve(running.stop()));
      const running = startGrowthWorkers({
        db, now: () => at, workers: [{
          name: kind, intervalMs: 100, singleFlight: false,
          run: (db, at, signal) => sweeping
            ? releaseExpiredHolds(db, { at, signal, onReleased: processed })
            : paceInvites(db, { at, signal, onInvited: processed }),
        }],
      });
      try {
        await vi.advanceTimersByTimeAsync(100);
        await stopped.promise;
        expect(processed).toHaveBeenCalledOnce();
        const invites = await db.executor.selectFrom('free_tier_invites').select('clerk_user_id').execute();
        expect(invites).toHaveLength(1);
      } finally {
        await running.stop();
      }
    } finally {
      vi.useRealTimers();
      await destroyTestPlatformDb(db);
    }
  });

  it('skips overlapping ticks and waits for the running pass when stopped', async () => {
    vi.useFakeTimers();
    const pass = Promise.withResolvers<void>();
    const run = vi.fn(() => pass.promise);
    const drained = vi.fn();
    const running = startGrowthWorkers({
      // The email worker does not use a pass-wide database transaction.
      db: {} as PlatformDB,
      workers: [{ name: 'email', intervalMs: 100, singleFlight: false, run }],
    });
    await vi.advanceTimersByTimeAsync(500);
    const stopped = running.stop().then(drained);
    try {
      await vi.advanceTimersByTimeAsync(500);
      expect(run).toHaveBeenCalledTimes(1);
      expect(drained).not.toHaveBeenCalled();
    } finally {
      pass.resolve();
      await stopped;
    }
    expect(drained).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reconciles expired invitations with issuance switched off', async () => {
    const db = await growthDb(5);
    try {
      await join(db, 'user_expiring');
      await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
      await join(db, 'user_waiting');
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date(T0.getTime() + HOLD_DURATION_MS + HOLD_CLAIM_GRACE_MS));
      const capture = vi.fn();
      const workers = registerGrowthWorkers({
        db, env, enabled: true, capture,
        flags: { configured: true, evaluate: async () => false, onFlagChange: () => () => {}, shutdown: async () => {} },
      });
      await vi.advanceTimersByTimeAsync(300_000);
      await workers?.stop();
      expect(await getFreeTierInvite(db, 'user_expiring')).toBeUndefined();
      expect(await getFreeTierInvite(db, 'user_waiting')).toBeUndefined();
      expect(capture).toHaveBeenCalledWith('matrix_waitlist_hold_expired', { region: REGION.id }, { distinctId: 'user_expiring' });
    } finally {
      vi.useRealTimers();
      await destroyTestPlatformDb(db);
    }
  });

  it('captures background invitations with their owners and region', async () => {
    const db = await growthDb(5);
    try {
      await join(db, 'user_paced');
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(T0);
      const capture = vi.fn();
      const workers = registerGrowthWorkers({ db, env, enabled: true, capture });
      await vi.advanceTimersByTimeAsync(300_000);
      await workers?.stop();
      expect(await getFreeTierInvite(db, 'user_paced')).toBeDefined();
      expect(capture).toHaveBeenCalledWith('matrix_waitlist_invited', { region: REGION.id, source: 'pacer' }, { distinctId: 'user_paced' });
    } finally {
      vi.useRealTimers();
      await destroyTestPlatformDb(db);
    }
  });
});
