import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../packages/platform/src/db.js';
import { addFreeTierInvite, getFreeTierInvite, redeemFreeTierInvite, removeFreeTierInvite } from '../../packages/platform/src/free-tier/invites.js';
import { createScopedPlatformDbs, freeTierPostgresUrl, type ScopedPlatformDbs } from './free-tier-postgres-helper.js';
import { createFreeRuntimeProvisioner } from '../../packages/platform/src/free-tier/provision-free-runtime.js';
import { createFreeCapacityPort } from '../../packages/platform/src/growth/capacity-port.js';
import { claimHold, inviteNext } from '../../packages/platform/src/growth/holds-repository.js';
import { ensureFreeRegion } from '../../packages/platform/src/growth/regions-repository.js';
import { joinWaitlist } from '../../packages/platform/src/growth/waitlist-repository.js';

/**
 * Invite redemption on real Postgres across independent pools (spec 2691,
 * ENG-520; ported from PR #3414). Faults detected: one invite admitting two
 * free owners under concurrent redemption, and a rolled-back admission still
 * consuming the invite.
 */
const OWNER = 'user_invited1';

describe.skipIf(!freeTierPostgresUrl)('free tier invite redemption against real Postgres', () => {
  let scoped: ScopedPlatformDbs;
  beforeAll(async () => { scoped = await createScopedPlatformDbs('free_invites', 2); });
  afterAll(async () => { await scoped?.close(); });

  async function reservedSetup(owner: string, regionId: string) {
    const [db] = scoped.pools as [PlatformDB];
    const at = new Date();
    await ensureFreeRegion(db, { id: regionId, label: 'Europe', cap: 100 });
    await joinWaitlist(db, { regionId, clerkUserId: owner, emailHmac: 'b'.repeat(64), useCase: 'coding', now: at });
    const invite = await inviteNext(db, { regionId, count: 1, at, invitedBy: 'ops' });
    expect(invite).toMatchObject({ kind: 'invited', holds: [{ clerkUserId: owner }] });
    await db.executor.updateTable('growth_free_regions').set({ open: false }).where('region_id', '=', regionId).execute();
    return createFreeRuntimeProvisioner({
      db, capacity: createFreeCapacityPort({ regionId }), config: { inviteRequired: true, maxRuntimes: 10 },
      metal: { provision: async () => ({ error: 'busy' as const }) }, env: {},
    });
  }

  it('lets exactly one of many concurrent redemptions across pools consume an invite', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    await addFreeTierInvite(a, { clerkUserId: OWNER, invitedBy: 'ops' });
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      redeemFreeTierInvite(index % 2 === 0 ? a : b, OWNER)));
    expect(results.filter((result) => result === 'redeemed')).toHaveLength(1);
    expect(results.filter((result) => result === 'already_redeemed')).toHaveLength(19);
  });

  it('does not consume an invite when the surrounding transaction rolls back', async () => {
    const [a] = scoped.pools as [PlatformDB];
    await addFreeTierInvite(a, { clerkUserId: 'user_rollback', invitedBy: 'ops' });
    await expect(a.transaction(async (trx) => {
      expect(await redeemFreeTierInvite(trx, 'user_rollback')).toBe('redeemed');
      throw new Error('later step failed');
    })).rejects.toThrow('later step failed');
    expect((await getFreeTierInvite(a, 'user_rollback'))?.consumedAt).toBeNull();
  });

  it('rolls back the bound reservation and invite when storing the free entitlement fails', async () => {
    const [db] = scoped.pools as [PlatformDB];
    const owner = 'user_d49rollback';
    const free = await reservedSetup(owner, 'eu-rollback');
    await sql`ALTER TABLE billing_entitlements ADD CONSTRAINT fixture_d49_rollback
      CHECK (clerk_user_id <> 'user_d49rollback')`.execute(db.executor);
    await expect(free.provision({ clerkUserId: owner, handle: 'rollback' })).rejects.toThrow(/fixture_d49_rollback/);
    expect((await getFreeTierInvite(db, owner))?.consumedAt).toBeNull();
    expect(await db.executor.selectFrom('growth_waitlist_holds').select('claimed_at')
      .where('clerk_user_id', '=', owner).executeTakeFirstOrThrow()).toEqual({ claimed_at: null });
    expect(await db.executor.selectFrom('growth_waitlist_entries').select('status')
      .where('clerk_user_id', '=', owner).executeTakeFirstOrThrow()).toEqual({ status: 'invited' });
  });

  it('serializes ordinary admission and an explicit claim on independent connections', async () => {
    const [a, b] = scoped.pools as [PlatformDB, PlatformDB];
    const owner = 'user_d49race';
    const regionId = 'eu-race';
    const free = await reservedSetup(owner, regionId);
    await Promise.all([
      free.provision({ clerkUserId: owner, handle: 'race' }),
      claimHold(b, { clerkUserId: owner, regionId, at: new Date() }),
    ]);
    expect((await getFreeTierInvite(a, owner))?.consumedAt).toBeInstanceOf(Date);
    expect(await a.executor.selectFrom('billing_entitlements').select('source')
      .where('clerk_user_id', '=', owner).execute()).toEqual([{ source: 'free' }]);
    expect(await a.executor.selectFrom('growth_waitlist_entries').select('status')
      .where('clerk_user_id', '=', owner).execute()).toEqual([{ status: 'claimed' }]);
    expect(await a.executor.selectFrom('growth_waitlist_holds').select('claimed_at')
      .where('clerk_user_id', '=', owner).execute()).toEqual([{ claimed_at: expect.anything() }]);
  });

  it('keeps the original staff grant when releasing its bound hold fails during removal', async () => {
    const [db] = scoped.pools as [PlatformDB];
    const owner = 'user_staffrollback';
    await addFreeTierInvite(db, { clerkUserId: owner, invitedBy: 'original-operator' });
    await reservedSetup(owner, 'eu-staff');
    await sql`ALTER TABLE growth_waitlist_holds ADD CONSTRAINT fixture_staff_hold_rollback
      CHECK (clerk_user_id <> 'user_staffrollback' OR released_at IS NULL)`.execute(db.executor);
    await expect(removeFreeTierInvite(db, owner)).rejects.toThrow(/fixture_staff_hold_rollback/);
    expect(await getFreeTierInvite(db, owner)).toMatchObject({ invitedBy: 'original-operator', consumedAt: null });
    expect(await db.executor.selectFrom('growth_waitlist_entries').select('status')
      .where('clerk_user_id', '=', owner).executeTakeFirstOrThrow()).toEqual({ status: 'invited' });
  });
});
