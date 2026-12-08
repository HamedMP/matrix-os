import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { createFreeCapacityPort, readRegionOccupancy } from '../../../packages/platform/src/growth/capacity-port.js';
import { redeemFreeTierInvite } from '../../../packages/platform/src/free-tier/invites.js';
import { inviteNext } from '../../../packages/platform/src/growth/holds-repository.js';
import { updateFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { admitFreeOwners, destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

/**
 * The region capacity port WS-15's free admission calls (spec 2793 R-WL-1,
 * interfaces.md WS-15 ↔ WS-16). Faults detected: admitting past the region
 * cap, admitting into a closed region, refusing when growth is unconfigured,
 * and a stale cap edit overwriting a newer one.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');

describe('free capacity port', () => {
  let db: PlatformDB;
  beforeEach(async () => { db = await growthDb(2); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('admits under the cap and answers busy once admitted owners reach it', async () => {
    const port = createFreeCapacityPort({ regionId: REGION.id });
    await admitFreeOwners(db, 1, T0);
    expect(await db.transaction((trx) => port.admit(trx, { clerkUserId: 'user_new', at: T0 }))).toBe('ok');
    await admitFreeOwners(db, 2, T0);
    expect(await db.transaction((trx) => port.admit(trx, { clerkUserId: 'user_new', at: T0 }))).toBe('busy');
    expect((await readRegionOccupancy(db, { regionId: REGION.id, at: T0 }))?.state).toBe('full');
  });

  it('answers busy for a closed region even with room', async () => {
    const region = await readRegionOccupancy(db, { regionId: REGION.id, at: T0 });
    await updateFreeRegion(db, { id: REGION.id, baseRevision: region!.region.revision, patch: { open: false }, updatedBy: 'ops' });
    const port = createFreeCapacityPort({ regionId: REGION.id });
    expect(await db.transaction((trx) => port.admit(trx, { clerkUserId: 'user_new', at: T0 }))).toBe('busy');
  });

  it('counts an admitted owner once when their waitlist hold is still unclaimed', async () => {
    const clerkUserId = 'user_free0';
    const now = new Date();
    await joinWaitlist(db, { regionId: REGION.id, clerkUserId, emailHmac: 'a'.repeat(64), useCase: 'coding', now });
    await inviteNext(db, { regionId: REGION.id, count: 1, at: now, invitedBy: 'ops' });
    expect(await readRegionOccupancy(db, { regionId: REGION.id, at: now })).toMatchObject({ admitted: 0, holds: 1 });
    await db.transaction(async (trx) => {
      expect(await redeemFreeTierInvite(trx, clerkUserId)).toBe('redeemed');
      await admitFreeOwners(trx, 1, now);
    });

    expect(await readRegionOccupancy(db, { regionId: REGION.id, at: now })).toMatchObject({ admitted: 1, holds: 0, state: 'open' });
    const port = createFreeCapacityPort({ regionId: REGION.id });
    expect(await db.transaction((trx) => port.admit(trx, { clerkUserId: 'user_new', at: now }))).toBe('ok');
  });

  it('never refuses when the region row is missing (growth not configured)', async () => {
    const port = createFreeCapacityPort({ regionId: 'us-east' });
    expect(await db.transaction((trx) => port.admit(trx, { clerkUserId: 'user_new', at: T0 }))).toBe('ok');
  });

  it('peek gives the same answer as admit, read-only, for open, full, closed and unconfigured regions', async () => {
    const port = createFreeCapacityPort({ regionId: REGION.id });
    const both = async (owner: string) => [
      await port.peek!(db, { clerkUserId: owner, at: T0 }),
      await db.transaction((trx) => port.admit(trx, { clerkUserId: owner, at: T0 })),
    ];
    expect(await both('user_new')).toEqual(['ok', 'ok']);
    await admitFreeOwners(db, 2, T0);
    expect(await both('user_new')).toEqual(['busy', 'busy']);
    const region = await readRegionOccupancy(db, { regionId: REGION.id, at: T0 });
    await updateFreeRegion(db, { id: REGION.id, baseRevision: region!.region.revision, patch: { open: false, cap: 50 }, updatedBy: 'ops' });
    expect(await both('user_new')).toEqual(['busy', 'busy']);
    expect(await createFreeCapacityPort({ regionId: 'us-east' }).peek!(db, { clerkUserId: 'user_new', at: T0 })).toBe('ok');
  });

  it('refuses a stale cap edit (optimistic concurrency in the write)', async () => {
    const first = await updateFreeRegion(db, { id: REGION.id, baseRevision: 1, patch: { cap: 5 }, updatedBy: 'ops' });
    expect(first?.revision).toBe(2);
    expect(await updateFreeRegion(db, { id: REGION.id, baseRevision: 1, patch: { cap: 9 }, updatedBy: 'other' })).toBeNull();
    expect((await readRegionOccupancy(db, { regionId: REGION.id, at: T0 }))?.region.cap).toBe(5);
  });
});
