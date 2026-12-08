import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import {
  getActiveEntry, joinWaitlist, leaveWaitlist, listActiveEntries, regionEta, waitingPosition,
} from '../../../packages/platform/src/growth/waitlist-repository.js';
import { ensureFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { REGION, destroyTestPlatformDb, growthDb } from './growth-test-db.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';

/**
 * Waitlist entries (spec 2793 R-WL-2, R-WL-3). Faults detected: an owner
 * holding two active entries in one region after concurrent joins, positions
 * with gaps after someone leaves, and an ETA invented from too few claims.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');
const HMAC = 'a'.repeat(64);

function join(db: PlatformDB, clerkUserId: string, now = T0) {
  return joinWaitlist(db, { regionId: REGION.id, clerkUserId, emailHmac: HMAC, useCase: 'coding', now });
}

describe('waitlist repository', () => {
  let db: PlatformDB;
  beforeEach(async () => { db = await growthDb(); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('gives one owner exactly one active entry under 50 concurrent joins', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () => join(db, 'user_ava')));
    const ids = new Set(results.map((result) => (result.kind === 'waitlist_full' ? 'full' : result.entry.id)));
    expect(ids.size).toBe(1);
    expect(results.filter((result) => result.kind === 'joined')).toHaveLength(1);
    expect(await listActiveEntries(db, 'user_ava')).toHaveLength(1);
  });

  it('keeps positions dense per region when someone leaves', async () => {
    for (const owner of ['user_a', 'user_b', 'user_c']) await join(db, owner);
    expect(await leaveWaitlist(db, { clerkUserId: 'user_a', regionId: REGION.id, now: T0 })).toBe(true);
    const b = await getActiveEntry(db, 'user_b', REGION.id);
    const c = await getActiveEntry(db, 'user_c', REGION.id);
    expect(await waitingPosition(db, REGION.id, b!.seq)).toBe(1);
    expect(await waitingPosition(db, REGION.id, c!.seq)).toBe(2);
  });

  it('counts positions separately per region', async () => {
    await ensureFreeRegion(db, { id: 'us-east', label: 'US East', cap: 5 });
    await join(db, 'user_a');
    const other = await joinWaitlist(db, { regionId: 'us-east', clerkUserId: 'user_b', emailHmac: HMAC, useCase: 'team', now: T0 });
    expect(other.kind).toBe('joined');
    if (other.kind !== 'joined') return;
    expect(await waitingPosition(db, 'us-east', other.entry.seq)).toBe(1);
  });

  it('lets an owner join again after leaving, as a new entry at the back', async () => {
    const first = await join(db, 'user_a');
    await join(db, 'user_b');
    await leaveWaitlist(db, { clerkUserId: 'user_a', regionId: REGION.id, now: T0 });
    const again = await join(db, 'user_a');
    expect(again.kind).toBe('joined');
    if (again.kind !== 'joined' || first.kind !== 'joined') return;
    expect(again.entry.id).not.toBe(first.entry.id);
    expect(await waitingPosition(db, REGION.id, again.entry.seq)).toBe(2);
  });

  it('reads "we will email you" below 20 claims in 7 days, and a band from 20', async () => {
    expect(await regionEta(db, REGION.id, T0)).toEqual({ kind: 'email' });
    for (let index = 0; index < 20; index += 1) {
      const result = await join(db, `user_claimed${index}`, new Date(T0.getTime() - 3 * 86_400_000));
      if (result.kind === 'waitlist_full') throw new Error('unexpected');
      await db.executor.updateTable('growth_waitlist_entries')
        .set({ status: 'claimed', claimed_at: new Date(T0.getTime() - 86_400_000).toISOString() })
        .where('id', '=', result.entry.id).execute();
      if (index === 18) expect(await regionEta(db, REGION.id, T0)).toEqual({ kind: 'email' });
    }
    expect(await regionEta(db, REGION.id, T0)).toEqual({ kind: 'band', band: 'under_3_days', samples: 20 });
  });

  it('ignores claims older than 7 days for the ETA', async () => {
    for (let index = 0; index < 20; index += 1) {
      const result = await join(db, `user_old${index}`, new Date(T0.getTime() - 20 * 86_400_000));
      if (result.kind === 'waitlist_full') throw new Error('unexpected');
      await db.executor.updateTable('growth_waitlist_entries')
        .set({ status: 'claimed', claimed_at: new Date(T0.getTime() - 8 * 86_400_000).toISOString() })
        .where('id', '=', result.entry.id).execute();
    }
    expect(await regionEta(db, REGION.id, T0)).toEqual({ kind: 'email' });
  });
});

describe.skipIf(!freeTierPostgresUrl)('waitlist joins against real Postgres', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => {
    scoped = await createScopedPlatformDbs('growth_waitlist', 2);
    await ensureFreeRegion(scoped.pools[0]!, { ...REGION, cap: 10 });
  });
  afterAll(async () => { await scoped?.close(); });

  it('gives one owner one entry across independent pools', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const results = await Promise.all(Array.from({ length: 50 }, (_, index) => join(index % 2 ? a : b, 'user_race')));
    expect(new Set(results.map((result) => (result.kind === 'waitlist_full' ? 'full' : result.entry.id))).size).toBe(1);
    expect(results.filter((result) => result.kind === 'joined')).toHaveLength(1);
  });
});
