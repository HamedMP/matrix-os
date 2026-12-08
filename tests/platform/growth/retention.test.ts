import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerFeatureFlags } from '../../../packages/platform/src/feature-flags/server-flags.js';
import { inviteNext, releaseExpiredHolds } from '../../../packages/platform/src/growth/holds-repository.js';
import { ensureFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { registerGrowthWorkers } from '../../../packages/platform/src/growth/register.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { createTestPlatformDb } from '../platform-db-test-helper.js';
import { REGION } from './growth-test-db.js';

const NOW = new Date('2026-12-08T09:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

describe('waitlist retention', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('prunes old holds and delivery outcomes on a worker tick and keeps the original queue position', async () => {
    const { db } = await createTestPlatformDb({ serializeTransactions: true });
    const join = (clerkUserId: string, now: Date) => joinWaitlist(db, {
      regionId: REGION.id, clerkUserId, emailHmac: 'e'.repeat(64), useCase: 'coding', now,
    });
    const terminalFlags: ServerFeatureFlags = {
      configured: true,
      evaluate: async () => false,
      onFlagChange: () => () => undefined,
      shutdown: async () => undefined,
    };
    try {
      await ensureFreeRegion(db, { ...REGION, cap: 10 });
      const original = await join('user_oldsent', daysAgo(100));
      if (original.kind !== 'joined') throw new Error('test owner could not join');
      await join('user_oldfailed', daysAgo(100));
      await join('user_recentmail', daysAgo(100));
      await inviteNext(db, { regionId: REGION.id, count: 3, at: daysAgo(100), invitedBy: 'ops' });
      await releaseExpiredHolds(db, { at: daysAgo(97) });
      await join('user_recenthold', daysAgo(10));
      await inviteNext(db, { regionId: REGION.id, count: 1, at: daysAgo(10), invitedBy: 'ops' });
      await releaseExpiredHolds(db, { at: daysAgo(7) });
      await join('user_active', NOW);
      await inviteNext(db, { regionId: REGION.id, count: 1, at: NOW, invitedBy: 'ops' });
      await db.executor.updateTable('growth_outbox').set({ sent_at: daysAgo(31).toISOString() })
        .where('clerk_user_id', '=', 'user_oldsent').execute();
      await db.executor.updateTable('growth_outbox').set({ failed_at: daysAgo(31).toISOString() })
        .where('clerk_user_id', '=', 'user_oldfailed').execute();
      await db.executor.updateTable('growth_outbox').set({ failed_at: daysAgo(29).toISOString() })
        .where('clerk_user_id', '=', 'user_recentmail').execute();

      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(NOW);
      const running = registerGrowthWorkers({
        db, env: { MATRIX_FLAGS: 'all', PLATFORM_SECRET: 's'.repeat(32) }, flags: terminalFlags, enabled: true,
      });
      try {
        await vi.advanceTimersByTimeAsync(60 * 60_000);
      } finally {
        await running?.stop();
        vi.useRealTimers();
      }

      const holds = await db.executor.selectFrom('growth_waitlist_holds').select('clerk_user_id').orderBy('clerk_user_id').execute();
      const outbox = await db.executor.selectFrom('growth_outbox').select('clerk_user_id').orderBy('clerk_user_id').execute();
      const remaining = ['user_active', 'user_recenthold', 'user_recentmail'];
      expect(holds.map(row => row.clerk_user_id)).toEqual(remaining);
      expect(outbox.map(row => row.clerk_user_id)).toEqual(remaining);
      expect(await join('user_oldsent', NOW)).toMatchObject({ kind: 'joined', entry: { seq: original.entry.seq } });
    } finally {
      await db.destroy();
    }
  });
});
