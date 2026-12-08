import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import {
  claimHold, getHoldByToken, getOwnerHold, inviteNext, releaseExpiredHolds, rotateClaimToken, HOLD_DURATION_MS,
  CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS, takeFreeCapacityLock,
} from '../../../packages/platform/src/growth/holds-repository.js';
import { createFreeCapacityPort, readRegionOccupancy } from '../../../packages/platform/src/growth/capacity-port.js';
import { ensureFreeRegion, updateFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { joinWaitlist, leaveWaitlist, listActiveEntries, waitingPosition } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { addFreeTierInvite, FREE_ADMISSION_ABANDONED_AFTER_MS, getFreeTierInvite, hasRedeemableFreeTierInvite, redeemFreeTierInvite } from '../../../packages/platform/src/free-tier/invites.js';
import { withAccountDeletionOwnerLock } from '../../../packages/platform/src/account-deletion/admission.js';
import { buildFreeEntitlement } from '../../../packages/platform/src/free-tier/free-entitlement.js';
import { writeFreeEntitlement } from '../../../packages/platform/src/free-tier/former-paid-owner.js';
import { admitFreeOwners, destroyTestPlatformDb, REGION } from './growth-test-db.js';
import { createTestPlatformDb } from '../platform-db-test-helper.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';

/**
 * Waitlist holds (spec 2793 R-WL-5..8). Faults detected: a hold that does not
 * count against the cap (so "You're in" turns into "busy"), a hold committed
 * without its free-tier invite, two winners for one claim, an expired hold
 * claimed after the grace, a sweeper that double-releases, and an owner's own
 * hold refusing their admission.
 */
const T0 = new Date('2026-12-08T09:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

async function join(db: PlatformDB, clerkUserId: string, now = T0) {
  return joinWaitlist(db, { regionId: REGION.id, clerkUserId, emailHmac: 'c'.repeat(64), useCase: 'coding', now });
}

describe('waitlist holds', () => {
  let db: PlatformDB;
  beforeEach(async () => {
    ({ db } = await createTestPlatformDb({ serializeTransactions: true }));
    await ensureFreeRegion(db, { ...REGION, cap: 3 });
  });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('indexes the daily pacing range across released and active holds', async () => {
    const { rows } = await sql<{ indexdef: string }>`SELECT indexdef FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'growth_waitlist_holds'`.execute(db.executor);
    expect(rows.some(({ indexdef }) => indexdef.endsWith('USING btree (region_id, created_at)'))).toBe(true);
  });

  it('expires an abandoned admission consistently in capacity, hold reads, replay and rejoin', async () => {
    const clerkUserId = 'user_abandoned';
    const regionId = REGION.id;
    await join(db, clerkUserId);
    const issued = await inviteNext(db, { regionId, count: 1, at: T0, invitedBy: 'ops' });
    if (issued.kind !== 'invited' || !issued.holds[0]) throw new Error('test hold not issued');
    const { holdId } = issued.holds[0];
    const token = (await rotateClaimToken(db, holdId))!;
    await claimHold(db, { clerkUserId, holdId, at: T0, committedAt: T0 });
    await writeFreeEntitlement(db, buildFreeEntitlement(clerkUserId, T0));
    const now = at(FREE_ADMISSION_ABANDONED_AFTER_MS + 1);
    expect(await readRegionOccupancy(db, { regionId, at: now })).toMatchObject({ admitted: 0, holds: 0 });
    expect.soft(await getOwnerHold(db, { clerkUserId, regionId, at: now })).toMatchObject({ state: 'expired' });
    expect.soft(await getHoldByToken(db, token, now)).toMatchObject({ state: 'expired' });
    expect.soft(await claimHold(db, { clerkUserId, holdId, at: now, committedAt: now })).toEqual({ kind: 'expired' });
    expect.soft(await listActiveEntries(db, clerkUserId, now)).toHaveLength(1);
    expect.soft(await join(db, clerkUserId, now)).toMatchObject({ kind: 'joined' });
    expect(await getOwnerHold(db, { clerkUserId, regionId, at: now })).toMatchObject({ state: 'expired' });
    expect(await db.executor.selectFrom('growth_waitlist_holds').select('released_at')
      .where('id', '=', holdId).executeTakeFirstOrThrow()).toMatchObject({ released_at: now });
  });

  it('gives a returning owner a redeemable invite and skips a still-admitted owner', async () => {
    const now = new Date();
    const regionId = REGION.id;
    for (const owner of ['user_admitted', 'user_returning']) {
      await join(db, owner, now);
      await addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'staff' });
      expect(await redeemFreeTierInvite(db, owner)).toBe('redeemed');
    }
    await writeFreeEntitlement(db, buildFreeEntitlement('user_admitted', now));
    const result = await inviteNext(db, { regionId, count: 1, at: now, invitedBy: 'growth-pacer' });
    expect.soft(result.kind === 'invited' && result.holds.map((hold) => hold.clerkUserId)).toEqual(['user_returning']);
    expect.soft(await hasRedeemableFreeTierInvite(db, 'user_admitted')).toBe(false);
    expect.soft(await claimHold(db, { clerkUserId: 'user_returning', regionId, at: now })).toMatchObject({ kind: 'claimed' });
    expect(await hasRedeemableFreeTierInvite(db, 'user_returning')).toBe(true);
  });

  it('invites in queue order, writing the hold, entry status and free-tier invite together', async () => {
    for (const owner of ['user_a', 'user_b', 'user_c', 'user_d']) await join(db, owner);
    const result = await inviteNext(db, { regionId: REGION.id, count: 2, at: T0, invitedBy: 'ops' });
    expect(result.kind === 'invited' && result.holds.map((hold) => hold.clerkUserId)).toEqual(['user_a', 'user_b']);
    expect((await getFreeTierInvite(db, 'user_a'))?.consumedAt).toBeNull();
    expect(await getFreeTierInvite(db, 'user_c')).toBeUndefined();
    const outbox = await db.executor.selectFrom('growth_outbox').select('clerk_user_id').execute();
    expect(outbox.map((row) => row.clerk_user_id).sort()).toEqual(['user_a', 'user_b']);
    const c = (await listActiveEntries(db, 'user_c'))[0]!;
    expect(await waitingPosition(db, REGION.id, c.seq)).toBe(1);
  });

  it('counts holds against the cap and never invites past cap − admitted − holds', async () => {
    for (const owner of ['user_a', 'user_b', 'user_c', 'user_d']) await join(db, owner);
    await admitFreeOwners(db, 1, T0);
    const result = await inviteNext(db, { regionId: REGION.id, count: 50, at: T0, invitedBy: 'ops' });
    expect(result.kind === 'invited' && result.holds).toHaveLength(2);
    const occupancy = await readRegionOccupancy(db, { regionId: REGION.id, at: T0 });
    expect(occupancy).toMatchObject({ admitted: 1, holds: 2, state: 'full' });
    expect((await inviteNext(db, { regionId: REGION.id, count: 5, at: T0, invitedBy: 'ops' }))).toEqual({ kind: 'invited', holds: [] });
  });

  it('lets the hold owner through admission while a stranger gets busy', async () => {
    await join(db, 'user_held');
    await admitFreeOwners(db, 2, T0);
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    const port = createFreeCapacityPort({ regionId: REGION.id });
    expect(await db.transaction((trx) => port.admit(trx, { clerkUserId: 'user_stranger', at: T0 }))).toBe('busy');
    expect(await port.reservation(db, { clerkUserId: 'user_held', at: T0 })).toBe('live');
    expect(await port.peek(db, { clerkUserId: 'user_held', at: T0 })).toBe('ok');
    expect(await db.transaction((trx) => port.admit(trx, { clerkUserId: 'user_held', at: T0 }))).toBe('busy');
  });

  it('gives exactly one success to 20 concurrent claims of one hold', async () => {
    await join(db, 'user_a');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    const results = await Promise.all(Array.from({ length: 20 }, () =>
      claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: T0, committedAt: T0 })));
    expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(1);
    expect(results.filter((result) => result.kind === 'already_claimed')).toHaveLength(19);
  });

  it('gives the 2 min grace only to a claim received before expiry', async () => {
    for (const owner of ['user_a', 'user_b', 'user_c']) await join(db, owner);
    await inviteNext(db, { regionId: REGION.id, count: 3, at: T0, invitedBy: 'ops' });
    const expiry = HOLD_DURATION_MS;
    // Received a second before expiry, committed a minute after: wins.
    expect((await claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: at(expiry - 1_000), committedAt: at(expiry + 60_000) })).kind).toBe('claimed');
    // Received after the countdown ended, even inside the grace: refused.
    expect((await claimHold(db, { clerkUserId: 'user_b', regionId: REGION.id, at: at(expiry + 1_000), committedAt: at(expiry + 1_000) })).kind).toBe('expired');
    // Received before expiry but committed after the grace: refused.
    expect((await claimHold(db, { clerkUserId: 'user_c', regionId: REGION.id, at: at(expiry - 1_000), committedAt: at(expiry + 3 * 60_000) })).kind).toBe('expired');
  });

  it('does not let another owner claim a hold', async () => {
    await join(db, 'user_a');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    expect((await claimHold(db, { clerkUserId: 'user_mallory', regionId: REGION.id, at: T0 })).kind).toBe('not_found');
  });

  it('sweeps expired holds once: releases the place, expires the entry and removes the unused invite', async () => {
    await join(db, 'user_a');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    const sweepAt = at(HOLD_DURATION_MS + 3 * 60_000);
    expect(await releaseExpiredHolds(db, { at: at(HOLD_DURATION_MS) })).toHaveLength(0);
    expect(await releaseExpiredHolds(db, { at: sweepAt })).toHaveLength(1);
    expect(await releaseExpiredHolds(db, { at: sweepAt })).toHaveLength(0);
    expect(await getFreeTierInvite(db, 'user_a')).toBeUndefined();
    expect((await readRegionOccupancy(db, { regionId: REGION.id, at: sweepAt }))?.holds).toBe(0);
    expect((await getOwnerHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: sweepAt }))?.state).toBe('expired');
    const [entry] = await listActiveEntries(db, 'user_a', sweepAt);
    expect(entry?.status).toBe('expired');
  });

  it('keeps a staff-granted invite when a waitlist hold for the same owner expires', async () => {
    await db.executor.insertInto('free_tier_invites').values({ clerk_user_id: 'user_staff', invited_by: 'ops' }).execute();
    await join(db, 'user_staff');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'growth-pacer' });
    await releaseExpiredHolds(db, { at: at(HOLD_DURATION_MS + 3 * 60_000) });
    expect(await getFreeTierInvite(db, 'user_staff')).toMatchObject({ invitedBy: 'ops', consumedAt: null });
  });

  it('lets an owner join again at their old place before the expired-hold sweep', async () => {
    const original = await join(db, 'user_a');
    if (original.kind !== 'joined') throw new Error('test owner could not join');
    await join(db, 'user_b');
    const invited = await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    if (invited.kind !== 'invited') throw new Error('unexpected');
    const holdId = invited.holds[0]!.holdId;

    const beforeExpiry = at(HOLD_DURATION_MS - 1);
    expect(await join(db, 'user_a', beforeExpiry)).toMatchObject({
      kind: 'existing', entry: { id: original.entry.id, status: 'invited' },
    });
    expect(await getFreeTierInvite(db, 'user_a')).toBeDefined();
    expect(await getOwnerHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: beforeExpiry })).toMatchObject({ holdId, state: 'held' });

    const afterGrace = at(HOLD_DURATION_MS + HOLD_CLAIM_GRACE_MS);
    const rejoined = await join(db, 'user_a', afterGrace);
    expect(rejoined).toMatchObject({ kind: 'joined', entry: { status: 'waiting', seq: original.entry.seq } });
    expect(await waitingPosition(db, REGION.id, original.entry.seq)).toBe(1);
    expect(await getFreeTierInvite(db, 'user_a')).toBeUndefined();
    expect(await getOwnerHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: afterGrace })).toMatchObject({ holdId, state: 'expired' });
    expect(await releaseExpiredHolds(db, { at: at(HOLD_DURATION_MS + HOLD_CLAIM_GRACE_MS + 1) })).toHaveLength(0);
  });

  it('keeps a claimed hold visible until the owner is admitted (reload continues setup)', async () => {
    await join(db, 'user_a');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    await claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: T0, committedAt: T0 });
    expect((await listActiveEntries(db, 'user_a', T0)).map((entry) => entry.status)).toEqual(['claimed']);
    await admitFreeOwners(db, 0, T0);
    const { writeFreeEntitlement } = await import('../../../packages/platform/src/free-tier/former-paid-owner.js');
    const { buildFreeEntitlement } = await import('../../../packages/platform/src/free-tier/free-entitlement.js');
    await writeFreeEntitlement(db, buildFreeEntitlement('user_a', T0));
    expect(await listActiveEntries(db, 'user_a', T0)).toHaveLength(0);
  });

  it('keeps a claimed reservation on rejoin and skips a duplicate queued entry', async () => {
    const original = await join(db, 'user_reserved');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    await claimHold(db, { clerkUserId: 'user_reserved', regionId: REGION.id, at: T0, committedAt: T0 });
    const result = await join(db, 'user_reserved', at(1));
    // Simulate a waiting duplicate left by the old rejoin implementation.
    if (result.kind !== 'joined') {
      await db.executor.insertInto('growth_waitlist_entries').values({
        id: 'a263546f-8ae4-41d9-853d-e4868c839a69', region_id: REGION.id, clerk_user_id: 'user_reserved',
        email_hmac: 'c'.repeat(64), use_case: 'coding',
      }).execute();
    }
    expect(await inviteNext(db, { regionId: REGION.id, count: 1, at: at(1), invitedBy: 'ops' }))
      .toEqual({ kind: 'invited', holds: [] });
    expect(result).toMatchObject({ kind: 'existing', entry: { ...('entry' in original ? original.entry : {}), status: 'claimed' } });
  });

  it('asks rejoin to retry during grace and preserves a claim received before expiry', async () => {
    await join(db, 'user_grace');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    const arrived = at(HOLD_DURATION_MS - 1);
    const inside = at(HOLD_DURATION_MS + 1);
    const rejoin = await join(db, 'user_grace', inside);
    expect(await claimHold(db, { clerkUserId: 'user_grace', regionId: REGION.id, at: arrived, committedAt: inside }))
      .toMatchObject({ kind: 'claimed' });
    expect(rejoin).toMatchObject({ kind: 'claim_pending', retryAfterSeconds: 120 });
  });

  it('keeps a reservation when an abandoned free admission no longer counts', async () => {
    await join(db, 'user_abandoned');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    await writeFreeEntitlement(db, buildFreeEntitlement('user_abandoned', at(-30 * 86_400_000)));
    expect(await readRegionOccupancy(db, { regionId: REGION.id, at: T0 })).toMatchObject({ admitted: 0, holds: 1 });
  });

  it('removes the unused invite only after the last regional hold expires', async () => {
    const other = { id: 'us-east', label: 'US' };
    await ensureFreeRegion(db, { ...other, cap: 3 });
    await join(db, 'user_tworegions');
    await joinWaitlist(db, { regionId: other.id, clerkUserId: 'user_tworegions', emailHmac: 'c'.repeat(64), useCase: 'coding', now: T0 });
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    await inviteNext(db, { regionId: other.id, count: 1, at: at(60_000), invitedBy: 'ops' });
    const firstExpiry = HOLD_DURATION_MS + HOLD_CLAIM_GRACE_MS;
    expect(await releaseExpiredHolds(db, { at: at(firstExpiry) })).toHaveLength(1);
    expect(await getFreeTierInvite(db, 'user_tworegions')).toBeDefined();
    expect(await releaseExpiredHolds(db, { at: at(firstExpiry + 60_000) })).toHaveLength(1);
    expect(await getFreeTierInvite(db, 'user_tworegions')).toBeUndefined();
  });

  it('ends a claimed hold whose reservation lapsed without admission: releases it, retires its invite, refuses the claim', async () => {
    await join(db, 'user_a');
    const invited = await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    if (invited.kind !== 'invited') throw new Error('unexpected');
    const holdId = invited.holds[0]!.holdId;
    expect((await claimHold(db, { clerkUserId: 'user_a', holdId, at: T0, committedAt: T0 })).kind).toBe('claimed');
    // Inside the reservation: still the owner's place, and a repeated claim still succeeds.
    const inside = at(CLAIMED_HOLD_RESERVE_MS - 60_000);
    expect(await releaseExpiredHolds(db, { at: inside })).toHaveLength(0);
    expect((await claimHold(db, { clerkUserId: 'user_a', holdId, at: inside, committedAt: inside })).kind).toBe('already_claimed');
    // Lapsed, before the sweeper ran: the claim no longer succeeds (no place backs it).
    const lapsed = at(CLAIMED_HOLD_RESERVE_MS + 60_000);
    expect((await claimHold(db, { clerkUserId: 'user_a', holdId, at: lapsed, committedAt: lapsed })).kind).toBe('expired');
    // The sweeper ends it once: hold released, invite retired, entry expired (Join again keeps the place).
    expect((await releaseExpiredHolds(db, { at: lapsed })).map((hold) => hold.clerkUserId)).toEqual(['user_a']);
    expect(await releaseExpiredHolds(db, { at: lapsed })).toHaveLength(0);
    expect(await getFreeTierInvite(db, 'user_a')).toBeUndefined();
    expect((await getOwnerHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: lapsed }))?.state).toBe('expired');
    expect((await listActiveEntries(db, 'user_a', lapsed)).map((entry) => entry.status)).toEqual(['expired']);
    expect((await claimHold(db, { clerkUserId: 'user_a', holdId, at: lapsed, committedAt: lapsed })).kind).toBe('expired');
    expect((await claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: lapsed, committedAt: lapsed })).kind).toBe('not_found');
  });

  it('keeps a claimed hold and its invite once the owner is admitted, however long ago the claim was', async () => {
    await join(db, 'user_a');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    await claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: T0, committedAt: T0 });
    const { writeFreeEntitlement } = await import('../../../packages/platform/src/free-tier/former-paid-owner.js');
    const { buildFreeEntitlement } = await import('../../../packages/platform/src/free-tier/free-entitlement.js');
    await writeFreeEntitlement(db, buildFreeEntitlement('user_a', T0));
    const later = at(CLAIMED_HOLD_RESERVE_MS + 60_000);
    expect(await releaseExpiredHolds(db, { at: later })).toHaveLength(0);
    expect(await getFreeTierInvite(db, 'user_a')).toBeDefined();
    expect((await claimHold(db, { clerkUserId: 'user_a', regionId: REGION.id, at: later, committedAt: later })).kind).toBe('already_claimed');
  });

  it('skips an owner whose account deletion is pending and invites the next one', async () => {
    const secret = 'growth-deletion-secret-with-32-bytes-min';
    const { AccountDeletionRepository } = await import('../../../packages/platform/src/account-deletion/repository.js');
    await join(db, 'user_deleting');
    await join(db, 'user_next');
    await new AccountDeletionRepository(db.kysely, { secret, now: () => T0 }).accept({ clerkUserId: 'user_deleting', appleTokens: [] }, false);
    const result = await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops', env: { ACCOUNT_DELETION_SECRET: secret } });
    expect(result.kind === 'invited' ? result.holds.map((hold) => hold.clerkUserId) : []).toEqual(['user_next']);
    expect(await getFreeTierInvite(db, 'user_deleting')).toBeUndefined();
  });

  it('puts an owner who joins again after expiry back at their old place', async () => {
    await join(db, 'user_a');
    await join(db, 'user_b');
    await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    await join(db, 'user_c');
    await releaseExpiredHolds(db, { at: at(HOLD_DURATION_MS + 3 * 60_000) });
    const again = await join(db, 'user_a', at(HOLD_DURATION_MS + 4 * 60_000));
    if (!('entry' in again)) throw new Error('unexpected');
    expect(await waitingPosition(db, REGION.id, again.entry.seq)).toBe(1);
  });

  it('stores only the token hash and finds the hold by the raw token', async () => {
    await join(db, 'user_a');
    const result = await inviteNext(db, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    if (result.kind !== 'invited') throw new Error('unexpected');
    const token = await rotateClaimToken(db, result.holds[0]!.holdId);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await db.executor.selectFrom('growth_waitlist_holds').selectAll().execute();
    expect(JSON.stringify(rows)).not.toContain(token!);
    expect((await getHoldByToken(db, token!, T0))?.clerkUserId).toBe('user_a');
    expect(await getHoldByToken(db, 'x'.repeat(43), T0)).toBeNull();
    const rotated = await rotateClaimToken(db, result.holds[0]!.holdId);
    expect(await getHoldByToken(db, token!, T0)).toBeNull();
    expect(await getHoldByToken(db, rotated!, T0)).not.toBeNull();
  });
});

describe.skipIf(!freeTierPostgresUrl)('holds against real Postgres', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => {
    scoped = await createScopedPlatformDbs('growth_holds', 2);
    await ensureFreeRegion(scoped.pools[0]!, { ...REGION, cap: 100 });
  });
  afterAll(async () => { await scoped?.close(); });

  it('reserves the last global place once across regional operator and pacer issuance', async () => {
    const fresh = await createScopedPlatformDbs('growth_global_invites', 2);
    try {
      const [a, b] = fresh.pools as [PlatformDB, PlatformDB];
      const now = new Date();
      await admitFreeOwners(a, 1, now);
      const regions = ['eu-global', 'us-global'];
      for (const id of regions) {
        await ensureFreeRegion(a, { id, label: id, cap: 10 });
        for (const suffix of ['a', 'b']) await joinWaitlist(a, {
          regionId: id, clerkUserId: 'user_' + id.replace('-', '') + suffix, now, emailHmac: 'c'.repeat(64), useCase: 'coding',
        });
      }
      const input = { count: 10, at: now, maxRuntimes: 2 };
      const issued = await Promise.all([
        inviteNext(a, { ...input, regionId: regions[0]!, invitedBy: 'growth-operator' }),
        inviteNext(b, { ...input, regionId: regions[1]!, invitedBy: 'growth-pacer', paced: true }),
      ]);
      expect(issued.flatMap(result => result.kind === 'invited' ? result.holds : [])).toHaveLength(1);
      expect(await a.executor.selectFrom('growth_outbox').select('id').execute()).toHaveLength(1);
    } finally { await fresh.close(); }
  });

  it('orders a claim behind the pacer capacity lock and checks grace after waiting', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const regionId = 'eu-claim-capacity';
    const clerkUserId = 'user_claimcapacity';
    const arrival = new Date(Date.now() - 3 * 60_000);
    await ensureFreeRegion(a, { id: regionId, label: 'Claim capacity', cap: 1 });
    await joinWaitlist(a, { regionId, clerkUserId, emailHmac: 'c'.repeat(64), useCase: 'coding', now: arrival });
    const invited = await inviteNext(a, { regionId, count: 1, at: arrival, invitedBy: 'ops' });
    if (invited.kind !== 'invited' || !invited.holds[0]) throw new Error('test hold not issued');
    const { holdId } = invited.holds[0];
    const locked = Promise.withResolvers<number>();
    const unblock = Promise.withResolvers<void>();
    const pacer = a.transaction(async (trx) => {
      await takeFreeCapacityLock(trx);
      locked.resolve((await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx.executor)).rows[0]!.pid);
      await unblock.promise;
      await trx.executor.updateTable('growth_waitlist_holds')
        .set({ expires_at: new Date(Date.now() - HOLD_CLAIM_GRACE_MS).toISOString() })
        .where('id', '=', holdId).execute();
    });
    const pid = await locked.promise;
    const claim = Promise.allSettled([claimHold(b, { clerkUserId, holdId, at: arrival })]);
    try {
      await vi.waitFor(async () => {
        const { rows } = await sql<{ wait_event: string }>`
          SELECT wait_event FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
        `.execute(a.executor);
        expect(rows[0]?.wait_event).toBe('advisory');
      }, { timeout: 1_000 });
    } finally {
      unblock.resolve();
      await Promise.allSettled([pacer, claim]);
    }
    expect(await claim).toEqual([{ status: 'fulfilled', value: { kind: 'expired' } }]);
    expect(await releaseExpiredHolds(a, { at: new Date() })).toContainEqual({ holdId, clerkUserId, regionId });
  });

  it('reconciles a lapsed claim before concurrent rejoins and keeps its place independently of history', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const regionId = 'ca-rejoin';
    const clerkUserId = 'user_lapsedclaim';
    await ensureFreeRegion(a, { id: regionId, label: 'Canada', cap: 100 });
    const entry = { clerkUserId, regionId, emailHmac: 'c'.repeat(64), useCase: 'coding' as const };
    const original = await joinWaitlist(a, { ...entry, now: T0 });
    if (original.kind !== 'joined') throw new Error('expected a waiting entry');
    await inviteNext(a, { regionId, count: 1, at: T0, invitedBy: 'ops' });
    await claimHold(a, { clerkUserId, regionId, at: T0, committedAt: T0 });
    const lapsedAt = at(CLAIMED_HOLD_RESERVE_MS);
    expect.soft(await getOwnerHold(b, { clerkUserId, regionId, at: lapsedAt })).toMatchObject({ state: 'expired' });
    const rejoins = await Promise.all([a, b].map((db) => joinWaitlist(db, { ...entry, now: lapsedAt })));
    expect(rejoins.map(({ kind }) => kind).sort()).toEqual(['existing', 'joined']);
    for (const rejoin of rejoins) expect.soft(rejoin).toMatchObject({ entry: { seq: original.entry.seq } });
    const retired = await a.executor.selectFrom('growth_waitlist_entries').select('status')
      .where('id', '=', original.entry.id).executeTakeFirstOrThrow();
    expect(retired.status).toBe('expired');
    const saved = await a.executor.selectFrom('growth_waitlist_rejoin_positions').select('seq')
      .where('clerk_user_id', '=', clerkUserId).where('region_id', '=', regionId).execute();
    expect(saved).toEqual([{ seq: original.entry.seq }]);
    await a.executor.deleteFrom('growth_waitlist_entries').where('id', '=', original.entry.id).execute();
    await leaveWaitlist(a, { ...entry, now: lapsedAt });
    expect(await joinWaitlist(b, { ...entry, now: lapsedAt })).toMatchObject({ kind: 'joined', entry: { seq: original.entry.seq } });
  });

  it('waits for the deletion fence before touching an expired hold', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = 'user_erasurerace';
    await join(a, owner);
    const invited = await inviteNext(a, { regionId: REGION.id, count: 1, at: T0, invitedBy: 'ops' });
    if (invited.kind !== 'invited') throw new Error('unexpected');
    const holdId = invited.holds[0]!.holdId;
    const locked = Promise.withResolvers<number>();
    const wipe = Promise.withResolvers<void>();
    const deletion = withAccountDeletionOwnerLock(a, owner, async (trx) => {
      await trx.executor.deleteFrom('free_tier_invites').where('clerk_user_id', '=', owner).execute();
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx.executor);
      locked.resolve(rows[0]!.pid);
      await wipe.promise;
      await trx.executor.deleteFrom('growth_waitlist_holds').where('id', '=', holdId).execute();
    });
    const pid = await locked.promise;
    const sweep = Promise.allSettled([releaseExpiredHolds(b, { at: at(HOLD_DURATION_MS + HOLD_CLAIM_GRACE_MS) })]);
    try {
      await vi.waitFor(async () => {
        const { rows } = await sql<{ wait_event: string }>`
          SELECT wait_event FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
        `.execute(a.executor);
        expect(rows[0]?.wait_event).toBe('advisory');
      }, { timeout: 1_000 });
    } finally {
      wipe.resolve();
      await Promise.allSettled([deletion, sweep]);
    }
    await deletion;
    expect(await sweep).toEqual([{ status: 'fulfilled', value: [] }]);
  });

  it('gives one winner to 20 concurrent claims across independent pools', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await join(a, 'user_race');
    await inviteNext(a, { regionId: REGION.id, count: 1, at: new Date(), invitedBy: 'ops' });
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      claimHold(index % 2 ? a : b, { clerkUserId: 'user_race', regionId: REGION.id, at: new Date() })));
    expect(results.filter((result) => result.kind === 'claimed')).toHaveLength(1);
    expect(results.filter((result) => result.kind === 'already_claimed')).toHaveLength(19);
  });

  it('refuses a claim when the hold row unlocks after the commit grace', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = 'user_clock';
    await join(a, owner);
    const invited = await inviteNext(a, { regionId: REGION.id, count: 1, at: new Date(), invitedBy: 'ops' });
    if (invited.kind !== 'invited') throw new Error('unexpected');
    const holdId = invited.holds[0]!.holdId;
    const locked = Promise.withResolvers<number>();
    const unblock = Promise.withResolvers<Date | undefined>();
    const blocker = a.transaction(async (trx) => {
      await trx.executor.selectFrom('growth_waitlist_holds').select('id').where('id', '=', holdId).forUpdate().executeTakeFirstOrThrow();
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx.executor);
      locked.resolve(rows[0]!.pid);
      const expiresAt = await unblock.promise;
      if (expiresAt) {
        await trx.executor.updateTable('growth_waitlist_holds').set({ expires_at: expiresAt.toISOString() })
          .where('id', '=', holdId).execute();
      }
    });
    const pid = await locked.promise;
    const claim = Promise.allSettled([claimHold(b, { clerkUserId: owner, holdId, at: new Date(Date.now() - 3 * 60_000) })]);
    try {
      const xactStart = await vi.waitFor(async () => {
        const { rows } = await sql<{ xact_start: Date }>`
          SELECT xact_start FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
            AND clock_timestamp() > xact_start + interval '10 milliseconds'
        `.execute(a.executor);
        expect(rows[0]).toBeDefined();
        return rows[0]!.xact_start;
      }, { timeout: 3000 });
      // The grace ends after transaction start and before the row unlocks.
      unblock.resolve(new Date(new Date(xactStart).getTime() + 5 - HOLD_CLAIM_GRACE_MS));
    } finally {
      unblock.resolve(undefined);
      await blocker;
    }
    expect(await claim).toEqual([{ status: 'fulfilled', value: { kind: 'expired' } }]);
  });

  it('never over-invites when two pools invite at once', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    for (let index = 0; index < 150; index += 1) await join(a, `user_q${index}`);
    const now = new Date();
    const [first, second] = await Promise.all([
      inviteNext(a, { regionId: REGION.id, count: 80, at: now, invitedBy: 'ops' }),
      inviteNext(b, { regionId: REGION.id, count: 80, at: now, invitedBy: 'ops' }),
    ]);
    const total = (first.kind === 'invited' ? first.holds.length : 0) + (second.kind === 'invited' ? second.holds.length : 0);
    expect(total).toBe(99);
    expect((await readRegionOccupancy(a, { regionId: REGION.id, at: now }))?.holds).toBeLessThanOrEqual(100);
  });

  it('keeps two overlapping pacer passes within the daily allowance', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    for (const table of ['growth_outbox', 'growth_waitlist_holds', 'growth_waitlist_entries', 'free_tier_invites'] as const) {
      await a.executor.deleteFrom(table).execute();
    }
    for (let index = 0; index < 20; index += 1) await join(a, `user_p${index}`);
    await a.executor.updateTable('growth_free_regions').set({ invite_mode: 'fixed', invites_per_day: 5 }).where('region_id', '=', REGION.id).execute();
    const { paceInvites } = await import('../../../packages/platform/src/growth/invite-pacer.js');
    const now = new Date();
    await Promise.all([paceInvites(a, { at: now }), paceInvites(b, { at: now })]);
    const holds = await a.executor.selectFrom('growth_waitlist_holds').select('id').where('region_id', '=', REGION.id).execute();
    expect(holds).toHaveLength(5);
  });

  it('rechecks the current pacing settings after waiting for the capacity lock', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const regionId = 'aa-pacer';
    await ensureFreeRegion(a, { id: regionId, label: 'US', cap: 100 });
    await updateFreeRegion(a, { id: regionId, baseRevision: 1, patch: { inviteMode: 'fixed', invitesPerDay: 1 }, updatedBy: 'ops' });
    const now = new Date();
    await joinWaitlist(a, { regionId, clerkUserId: 'user_paceedit', emailHmac: 'c'.repeat(64), useCase: 'coding', now });
    const locked = Promise.withResolvers<number>();
    const changeAllowance = Promise.withResolvers<boolean>();
    const editor = a.transaction(async (trx) => {
      await takeFreeCapacityLock(trx);
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx.executor);
      locked.resolve(rows[0]!.pid);
      if (await changeAllowance.promise) {
        await updateFreeRegion(trx, { id: regionId, baseRevision: 2, patch: { invitesPerDay: 0 }, updatedBy: 'ops' });
      }
    });
    const pid = await locked.promise;
    const { paceInvites } = await import('../../../packages/platform/src/growth/invite-pacer.js');
    const pacing = Promise.allSettled([paceInvites(b, { at: now })]);
    try {
      await vi.waitFor(async () => {
        const { rows } = await sql<{ blocked: boolean }>`SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))
        ) AS blocked`.execute(a.executor);
        expect(rows[0]?.blocked).toBe(true);
      }, { timeout: 3000 });
      changeAllowance.resolve(true);
    } finally {
      changeAllowance.resolve(false);
      await editor;
      await pacing;
    }
    const [result] = await pacing;
    if (result?.status === 'rejected') throw result.reason;
    const holds = await a.executor.selectFrom('growth_waitlist_holds').select('id').where('region_id', '=', regionId).execute();
    expect(holds).toEqual([]);
  });

  it.each(['unclaimed', 'claimed'] as const)('refuses redemption of an expired %s hold before the sweep', async (state) => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = `user_${state}expired`;
    const now = new Date();
    const issued = new Date(now.getTime() - (state === 'unclaimed' ? HOLD_DURATION_MS : CLAIMED_HOLD_RESERVE_MS) - 5_000);
    await ensureFreeRegion(a, { id: 'eu-expiry', label: 'Expiry', cap: 100 });
    const regionId = 'eu-expiry';
    await joinWaitlist(a, { regionId, clerkUserId: owner, emailHmac: 'c'.repeat(64), useCase: 'coding', now: issued });
    const invited = await inviteNext(a, { regionId, count: 1, at: issued, invitedBy: 'growth-pacer' });
    if (invited.kind !== 'invited' || !invited.holds[0]) throw new Error('test hold not issued');
    const { holdId } = invited.holds[0];
    if (state === 'claimed') expect(await claimHold(a, { clerkUserId: owner, holdId, at: issued })).toMatchObject({ kind: 'claimed' });
    expect(await claimHold(a, { clerkUserId: owner, holdId, at: now })).toEqual({ kind: 'expired' });
    expect(await redeemFreeTierInvite(b, owner)).toBe('not_invited');
    expect((await getFreeTierInvite(a, owner))?.consumedAt).toBeNull();
  });

  it('sweeping a hold leaves a replacement staff invite redeemable', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = 'user_replacement';
    const regionId = 'eu-replacement';
    await ensureFreeRegion(a, { id: regionId, label: 'Replacement', cap: 100 });
    await joinWaitlist(a, { regionId, clerkUserId: owner, emailHmac: 'c'.repeat(64), useCase: 'coding', now: T0 });
    const invited = await inviteNext(a, { regionId, count: 1, at: T0, invitedBy: 'growth-pacer' });
    if (invited.kind !== 'invited' || !invited.holds[0]) throw new Error('test hold not issued');
    // Before transactional revocation, removing a growth invite could leave its hold for the sweeper.
    await b.executor.deleteFrom('free_tier_invites').where('clerk_user_id', '=', owner)
      .where('growth_invite_id', 'is not', null).where('consumed_at', 'is', null)
      .returning('clerk_user_id').executeTakeFirstOrThrow();
    expect(await addFreeTierInvite(b, { clerkUserId: owner, invitedBy: 'ops' })).toBe('created');
    expect(await releaseExpiredHolds(a, { at: at(HOLD_DURATION_MS + HOLD_CLAIM_GRACE_MS) }))
      .toContainEqual({ holdId: invited.holds[0].holdId, clerkUserId: owner, regionId });
    expect(await redeemFreeTierInvite(b, owner)).toBe('redeemed');
  });
});
