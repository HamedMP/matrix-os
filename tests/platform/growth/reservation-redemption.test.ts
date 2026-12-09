import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { withAccountDeletionOwnerLock } from '../../../packages/platform/src/account-deletion/admission.js';
import { buildFreeEntitlement } from '../../../packages/platform/src/free-tier/free-entitlement.js';
import { writeFreeEntitlement } from '../../../packages/platform/src/free-tier/former-paid-owner.js';
import { addFreeTierInvite, getFreeTierInvite } from '../../../packages/platform/src/free-tier/invites.js';
import { createFreeCapacityPort } from '../../../packages/platform/src/growth/capacity-port.js';
import { claimHold, inviteNext, takeFreeCapacityLock } from '../../../packages/platform/src/growth/holds-repository.js';
import { ensureFreeRegion, updateFreeRegion } from '../../../packages/platform/src/growth/regions-repository.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from '../free-tier-postgres-helper.js';

const owner = 'user_reserved';
const regionId = REGION.id;
const port = createFreeCapacityPort({ regionId });

async function issue(db: PlatformDB, at: Date) {
  await joinWaitlist(db, { regionId, clerkUserId: owner, now: at, emailHmac: 'a'.repeat(64), useCase: 'coding' });
  const result = await inviteNext(db, { regionId, at, count: 1, invitedBy: 'growth-pacer' });
  if (result.kind !== 'invited' || !result.holds[0]) throw new Error('test reservation not issued');
  return result.holds[0];
}

describe('redeeming a regional Free reservation', () => {
  let db: PlatformDB;
  let at: Date;
  beforeEach(async () => { db = await growthDb(1); at = new Date(); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  async function redeem() {
    return db.transaction(async trx => {
      await takeFreeCapacityLock(trx);
      return port.redeemReservation(trx, { clerkUserId: owner, at });
    });
  }

  it.each([{ cap: 0 }, { open: false }])('honors an issued reservation after a region change %o', async patch => {
    const { entryId } = await issue(db, at);
    await updateFreeRegion(db, { id: regionId, baseRevision: 1, patch, updatedBy: 'ops' });
    expect(await port.peek(db, { clerkUserId: owner, at })).toBe('ok');
    expect(await port.peek(db, { clerkUserId: 'user_new', at })).toBe('busy');
    expect(await redeem()).toBe('redeemed');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeTruthy();
    expect(await db.executor.selectFrom('growth_waitlist_entries').select('status')
      .where('id', '=', entryId).executeTakeFirstOrThrow()).toEqual({ status: 'claimed' });
    expect(await redeem()).not.toBe('redeemed');
  });

  it('rolls back both transitions when admission fails, then accepts a retry of the original claim', async () => {
    const { holdId } = await issue(db, new Date(at.getTime() - 5_000));
    await expect(db.transaction(async trx => {
      await takeFreeCapacityLock(trx);
      expect(await port.redeemReservation(trx, { clerkUserId: owner, at })).toBe('redeemed');
      throw new Error('entitlement write failed');
    })).rejects.toThrow('entitlement write failed');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeNull();
    expect((await db.executor.selectFrom('growth_waitlist_holds').select('claimed_at')
      .where('id', '=', holdId).executeTakeFirstOrThrow()).claimed_at).toBeNull();
    const explicitAt = new Date(at.getTime() - 3_000);
    expect((await claimHold(db, { clerkUserId: owner, holdId, at: explicitAt })).kind).toBe('claimed');
    expect(await redeem()).toBe('redeemed');
    const hold = await db.executor.selectFrom('growth_waitlist_holds').select(['entry_id', 'claimed_at'])
      .where('id', '=', holdId).executeTakeFirstOrThrow();
    const entry = await db.executor.selectFrom('growth_waitlist_entries').select('claimed_at')
      .where('id', '=', hold.entry_id).executeTakeFirstOrThrow();
    expect(new Date(hold.claimed_at!).getTime()).toBe(explicitAt.getTime());
    expect(new Date(entry.claimed_at!).getTime()).toBe(explicitAt.getTime());
  });

  it('rejects a growth invite in the wrong region, after expiry or after release', async () => {
    const { holdId } = await issue(db, at);
    const otherPort = createFreeCapacityPort({ regionId: 'us-west' });
    expect(await otherPort.reservation(db, { clerkUserId: owner, at })).toBe('invalid');
    await db.executor.updateTable('growth_waitlist_holds').set({ expires_at: new Date(at.getTime() - 1).toISOString() })
      .where('id', '=', holdId).execute();
    expect(await redeem()).toBe('invalid');
    await db.executor.updateTable('growth_waitlist_holds').set({
      expires_at: new Date(at.getTime() + 60_000).toISOString(), released_at: at.toISOString(),
    }).where('id', '=', holdId).execute();
    expect(await redeem()).toBe('invalid');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeNull();
  });

  it('leaves a standalone operator invite available to the ordinary admission path', async () => {
    await addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'ops' });
    expect(await port.reservation(db, { clerkUserId: owner, at })).toBe('none');
    expect(await redeem()).toBe('none');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeNull();
  });

  it('requires an admission transaction before changing any owner record', async () => {
    await issue(db, at);
    await expect(port.redeemReservation(db, { clerkUserId: owner, at })).rejects.toThrow('transaction');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeNull();
  });

  it('requires redemption for a cap exception even if the caller observed a live reservation', async () => {
    await issue(db, at);
    await updateFreeRegion(db, { id: regionId, baseRevision: 1, patch: { cap: 0 }, updatedBy: 'ops' });
    expect(await port.reservation(db, { clerkUserId: owner, at })).toBe('live');
    expect(await db.transaction(trx => port.admit(trx, { clerkUserId: owner, at }))).toBe('busy');
    expect(await redeem()).toBe('redeemed');
  });

  it('expires staff-backed holds across regions and preserves each queue position on removal', async () => {
    await addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'ops' });
    await issue(db, at);
    const second = 'us-west';
    await ensureFreeRegion(db, { id: second, label: 'West', cap: 1 });
    await joinWaitlist(db, { regionId: second, clerkUserId: owner, now: at, emailHmac: 'b'.repeat(64), useCase: 'coding' });
    await inviteNext(db, { regionId: second, at, count: 1, invitedBy: 'growth-pacer' });
    await claimHold(db, { regionId: second, clerkUserId: owner, at });
    const entries = db.executor.selectFrom('growth_waitlist_entries').where('clerk_user_id', '=', owner);
    const positions = await entries.select(['region_id', 'seq']).orderBy('region_id').execute();
    expect(positions).toHaveLength(2);
    await db.transaction(async trx => {
      await takeFreeCapacityLock(trx);
      await port.releaseStaffInviteHolds(trx, owner, at);
    });
    expect(await entries.select('status').execute()).toEqual([{ status: 'expired' }, { status: 'expired' }]);
    expect(await db.executor.selectFrom('growth_waitlist_rejoin_positions').select(['region_id', 'seq'])
      .where('clerk_user_id', '=', owner).orderBy('region_id').execute()).toEqual(positions);
    expect(await port.reservation(db, { clerkUserId: owner, at })).toBe('none');
  });

  it('releases only the removed growth generation and restores its queue position', async () => {
    const { entryId } = await issue(db, at);
    const invite = await db.executor.selectFrom('free_tier_invites').select('growth_invite_id')
      .where('clerk_user_id', '=', owner).executeTakeFirstOrThrow();
    const generation = invite.growth_invite_id;
    if (!generation) throw new Error('test expected a generation-bound hold');
    const entry = db.executor.selectFrom('growth_waitlist_entries').where('id', '=', entryId);
    const position = await entry.select('seq').executeTakeFirstOrThrow();
    await db.transaction(async trx => {
      await takeFreeCapacityLock(trx);
      await port.releaseInviteHolds(trx, owner, '00000000-0000-0000-0000-000000000001', at);
      await port.releaseInviteHolds(trx, owner, null, at);
      expect(await port.reservation(trx, { clerkUserId: owner, at })).toBe('live');
      await trx.executor.deleteFrom('free_tier_invites').where('clerk_user_id', '=', owner)
        .where('growth_invite_id', '=', generation).where('consumed_at', 'is', null).executeTakeFirstOrThrow();
      await port.releaseInviteHolds(trx, owner, generation, at);
    });
    expect(await entry.select('status').executeTakeFirstOrThrow()).toEqual({ status: 'expired' });
    expect(await db.executor.selectFrom('growth_waitlist_rejoin_positions').select('seq')
      .where('clerk_user_id', '=', owner).where('region_id', '=', regionId).executeTakeFirstOrThrow()).toEqual(position);
    expect(await port.peek(db, { clerkUserId: 'user_waiting', at })).toBe('ok');
  });

  it('keeps a standalone staff grant distinct from a live staff reservation in another region', async () => {
    await addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'ops' });
    expect(await port.reservation(db, { clerkUserId: owner, at })).toBe('none');
    expect(await redeem()).toBe('none');
    const remote = 'us-west';
    await ensureFreeRegion(db, { id: remote, label: 'West', cap: 2 });
    await joinWaitlist(db, { regionId: remote, clerkUserId: owner, now: at, emailHmac: 'b'.repeat(64), useCase: 'coding' });
    await inviteNext(db, { regionId: remote, at, count: 1, invitedBy: 'growth-pacer' });
    expect.soft(await port.reservation(db, { clerkUserId: owner, at })).toBe('invalid');
    expect.soft(await redeem()).toBe('invalid');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeNull();
    expect(await createFreeCapacityPort({ regionId: remote }).reservation(db, { clerkUserId: owner, at })).toBe('live');
    await issue(db, at);
    expect(await port.reservation(db, { clerkUserId: owner, at })).toBe('live');
    expect(await redeem()).toBe('redeemed');
  });

  it('redeems a live hold issued against the original staff grant after issuance pauses', async () => {
    await addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'ops' });
    await issue(db, at);
    await updateFreeRegion(db, { id: regionId, baseRevision: 1, patch: { open: false }, updatedBy: 'ops' });
    expect(await port.reservation(db, { clerkUserId: owner, at })).toBe('live');
    expect(await redeem()).toBe('redeemed');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeTruthy();
  });

  it('keeps a replacement legacy staff grant independent of an older null-generation hold', async () => {
    await addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'ops' });
    const { holdId } = await issue(db, at);
    // Historical rows installed before staff removal released its old holds.
    await sql`UPDATE growth_waitlist_holds SET created_at = created_at - interval '1 minute' WHERE id = ${holdId}`
      .execute(db.executor);
    expect(await port.reservation(db, { clerkUserId: owner, at })).toBe('none');
    expect(await redeem()).toBe('none');
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeNull();
  });
});

describe.skipIf(!freeTierPostgresUrl)('reservation redemption on independent PostgreSQL connections', () => {
  let scoped: ScopedPlatformDbs;
  beforeEach(async () => { scoped = await createScopedPlatformDbs('growth_redemption', 3); });
  afterEach(async () => { await scoped?.close(); });

  it('claims once when two ordinary redemptions race the explicit claim under the admission locks', async () => {
    const [first, second, explicit] = scoped.pools as [PlatformDB, PlatformDB, PlatformDB];
    const at = new Date();
    await ensureFreeRegion(first, { ...REGION, cap: 1 });
    const { holdId, entryId } = await issue(first, at);
    await updateFreeRegion(first, { id: regionId, baseRevision: 1, patch: { open: false }, updatedBy: 'ops' });
    function ordinary(db: PlatformDB) {
      return withAccountDeletionOwnerLock(db, owner, async (trx, admission) => {
        expect(admission.newWorkAllowed).toBe(true);
        await takeFreeCapacityLock(trx);
        const entitlement = await trx.executor.selectFrom('billing_entitlements').select('source')
          .where('clerk_user_id', '=', owner).executeTakeFirst();
        if (entitlement?.source === 'free') return 'existing';
        const result = await port.redeemReservation(trx, { clerkUserId: owner, at });
        if (result === 'redeemed') await writeFreeEntitlement(trx, buildFreeEntitlement(owner, at));
        return result;
      });
    }
    const [resultA, resultB, claim] = await Promise.all([
      ordinary(first), ordinary(second), claimHold(explicit, { holdId, clerkUserId: owner, at }),
    ]);
    expect([resultA, resultB].sort()).toEqual(['existing', 'redeemed']);
    expect(['claimed', 'already_claimed']).toContain(claim.kind);
    expect(await ordinary(second)).toBe('existing');
    expect((await getFreeTierInvite(first, owner))?.consumedAt).toBeTruthy();
    expect(await first.executor.selectFrom('growth_waitlist_holds').select('revision')
      .where('id', '=', holdId).executeTakeFirstOrThrow()).toEqual({ revision: 2 });
    expect(await first.executor.selectFrom('growth_waitlist_entries').select('status')
      .where('id', '=', entryId).executeTakeFirstOrThrow()).toEqual({ status: 'claimed' });
  });

  it('checks expiry after acquiring a blocked hold row', async () => {
    const [writer, blocker, observer] = scoped.pools as [PlatformDB, PlatformDB, PlatformDB];
    const clerkUserId = 'user_rowlock';
    const regionId = 'eu-rowlock';
    const at = new Date();
    await ensureFreeRegion(writer, { id: regionId, label: 'Europe', cap: 1 });
    await joinWaitlist(writer, { regionId, clerkUserId, emailHmac: 'e'.repeat(64), useCase: 'coding', now: at });
    const invitation = await inviteNext(writer, { regionId, count: 1, at, invitedBy: 'ops' });
    if (invitation.kind !== 'invited' || !invitation.holds[0]) throw new Error('test reservation not issued');
    const { holdId } = invitation.holds[0];
    await writer.executor.updateTable('growth_waitlist_holds').set({ expires_at: sql`clock_timestamp() + interval '2 seconds'` })
      .where('id', '=', holdId).execute();
    const locked = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    const held = blocker.transaction(async trx => {
      await trx.executor.selectFrom('growth_waitlist_holds').select('id').where('id', '=', holdId).forUpdate().executeTakeFirstOrThrow();
      locked.resolve((await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(trx.executor)).rows[0]!.pid);
      await release.promise;
    });
    const pid = await locked.promise;
    const pending = writer.transaction(async trx => {
      await takeFreeCapacityLock(trx);
      return createFreeCapacityPort({ regionId }).redeemReservation(trx, { clerkUserId, at });
    });
    try {
      await vi.waitFor(async () => {
        expect((await sql`SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`.execute(observer.executor)).rows.length).toBeGreaterThan(0);
      }, { timeout: 1_500 });
      await sql`SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM (expires_at - clock_timestamp()))))
        FROM growth_waitlist_holds WHERE id = ${holdId}`.execute(observer.executor);
    } finally {
      release.resolve();
      await Promise.allSettled([held, pending]);
    }
    expect(await pending).toBe('invalid');
    expect((await getFreeTierInvite(writer, clerkUserId))?.consumedAt).toBeNull();
  });
});
