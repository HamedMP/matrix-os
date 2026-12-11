import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { migrateGrowth } from '../../../packages/platform/src/database/migrations/growth.js';
import { createFreeCapacityPort, readRegionOccupancy } from '../../../packages/platform/src/growth/capacity-port.js';
import { redeemFreeTierInvite } from '../../../packages/platform/src/free-tier/invites.js';
import { inviteNext } from '../../../packages/platform/src/growth/holds-repository.js';
import { ensureFreeRegion, updateFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { createScopedPlatformDbs, freeTierPostgresUrl } from '../free-tier-postgres-helper.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { admitFreeOwners, destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

/**
 * The region capacity port WS-15's free admission calls (spec 2793 R-WL-1,
 * interfaces.md WS-15 ↔ WS-16). Faults detected: admitting past the region
 * cap, admitting into a closed region, refusing when growth is unconfigured,
 * and a stale cap edit overwriting a newer one.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');

it.runIf(freeTierPostgresUrl)('counts an occupied place once while a held owner becomes admitted', async () => {
  const scoped = await createScopedPlatformDbs('ws16_hold_snapshot', 2);
  const [reader, writer] = scoped.pools as [PlatformDB, PlatformDB];
  try {
    await ensureFreeRegion(writer, { ...REGION, cap: 1 });
    await joinWaitlist(writer, { regionId: REGION.id, clerkUserId: 'user_free0', emailHmac: 'a'.repeat(64), useCase: 'coding', now: T0 });
    await inviteNext(writer, { regionId: REGION.id, count: 1, invitedBy: 'ops', at: T0 });
    let updated = false;
    const executor = reader.executor.withPlugin({
      transformQuery: ({ node }) => node,
      async transformResult({ result }) {
        if (!updated) {
          updated = true;
          await admitFreeOwners(writer, 1, T0);
        }
        return result;
      },
    });
    expect(await readRegionOccupancy({ ...reader, executor }, { regionId: REGION.id, at: T0 }))
      .toMatchObject({ admitted: 0, holds: 1, state: 'full' });
  } finally { await scoped.close(); }
});

it.runIf(freeTierPostgresUrl)('sees a consistent offer while capacity expands and an owner is admitted', async () => {
  const scoped = await createScopedPlatformDbs('ws16_snapshot', 2);
  const [reader, writer] = scoped.pools;
  try {
    await ensureFreeRegion(writer!, { ...REGION, cap: 1 });
    let updated = false;
    const executor = reader!.executor.withPlugin({
      transformQuery: ({ node }) => node,
      async transformResult({ result }) {
        if (!updated) {
          updated = true;
          await writer!.transaction(async trx => {
            await updateFreeRegion(trx, { id: REGION.id, baseRevision: 1, patch: { cap: 2 }, updatedBy: 'ops' });
            await admitFreeOwners(trx, 1, T0);
          });
        }
        return result;
      },
    });
    const port = createFreeCapacityPort({ regionId: REGION.id });
    expect(await port.peek({ ...reader!, executor }, { clerkUserId: 'user_new', at: T0 })).toBe('ok');
    expect(updated).toBe(true);
  } finally { await scoped.close(); }
});

describe('free capacity port', () => {
  let db: PlatformDB;
  beforeEach(async () => { db = await growthDb(2); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('upgrades the legacy owner index for paginated waitlist exports', async () => {
    await sql`DROP INDEX growth_waitlist_entries_owner`.execute(db.executor);
    await sql`CREATE INDEX growth_waitlist_entries_owner ON growth_waitlist_entries (clerk_user_id)`.execute(db.executor);
    await db.transaction(trx => migrateGrowth(trx.executor));

    const { rows } = await sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes
      WHERE schemaname = current_schema() AND indexname = 'growth_waitlist_entries_owner'`.execute(db.executor);
    expect(rows).toEqual([{ indexdef: expect.stringContaining('(clerk_user_id, id)') }]);
  });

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
      await port.peek(db, { clerkUserId: owner, at: T0 }),
      await db.transaction((trx) => port.admit(trx, { clerkUserId: owner, at: T0 })),
    ];
    expect(await both('user_new')).toEqual(['ok', 'ok']);
    await admitFreeOwners(db, 2, T0);
    expect(await both('user_new')).toEqual(['busy', 'busy']);
    const region = await readRegionOccupancy(db, { regionId: REGION.id, at: T0 });
    await updateFreeRegion(db, { id: REGION.id, baseRevision: region!.region.revision, patch: { open: false, cap: 50 }, updatedBy: 'ops' });
    expect(await both('user_new')).toEqual(['busy', 'busy']);
    expect(await createFreeCapacityPort({ regionId: 'us-east' }).peek(db, { clerkUserId: 'user_new', at: T0 })).toBe('ok');
  });

  it('refuses a stale cap edit (optimistic concurrency in the write)', async () => {
    const first = await updateFreeRegion(db, { id: REGION.id, baseRevision: 1, patch: { cap: 5 }, updatedBy: 'ops' });
    expect(first?.revision).toBe(2);
    expect(await updateFreeRegion(db, { id: REGION.id, baseRevision: 1, patch: { cap: 9 }, updatedBy: 'other' })).toBeNull();
    expect((await readRegionOccupancy(db, { regionId: REGION.id, at: T0 }))?.region.cap).toBe(5);
  });
});
