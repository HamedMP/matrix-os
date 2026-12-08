import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { exportOwnerPlatformData, exportOwnerWaitlistPage } from '../../../packages/platform/src/account-deletion/export.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { recordMilestone } from '../../../packages/platform/src/growth/milestone-repository.js';
import { ensureReferralCode } from '../../../packages/platform/src/growth/referrals.js';
import { destroyTestPlatformDb, growthDb, REGION } from './growth-test-db.js';

/** R-PRIV-1: account deletion erases the owner's waitlist entries inside the real cleanup transaction. */
describe('growth account deletion', () => {
  let db: PlatformDB;
  beforeEach(async () => { db = await growthDb(); });
  afterEach(async () => { await destroyTestPlatformDb(db); });

  it('exports the account and every page of retained waitlist history', async () => {
    await sql`INSERT INTO growth_waitlist_entries (id, region_id, clerk_user_id, email_hmac, use_case, status)
      SELECT gen_random_uuid(), ${REGION.id}, 'user_export', ${'b'.repeat(64)}, 'other', 'removed'
      FROM generate_series(1, 1001)`.execute(db.executor);
    const otherOwner = await joinWaitlist(db, { regionId: REGION.id, clerkUserId: 'user_other', emailHmac: 'c'.repeat(64),
      useCase: 'other', now: new Date() });
    if (otherOwner.kind !== 'joined') throw new Error('failed to create another owner’s entry');
    const data = await exportOwnerPlatformData(db, 'user_export');
    expect(data.profile).toEqual([]);
    expect(data.growth?.waitlist).toHaveLength(1000);
    if (!data.growth.waitlistNextCursor) throw new Error('missing waitlist cursor');
    const last = await exportOwnerWaitlistPage(db, 'user_export', data.growth.waitlistNextCursor);
    expect(last.waitlistNextCursor).toBeNull();
    const rows = [...data.growth.waitlist, ...last.waitlist];
    expect(new Set(rows.map((row) => row.id)).size).toBe(1001);
    expect(rows.map((row) => row.id)).not.toContain(otherOwner.entry.id);
    expect(rows.every((row) => !('email_hmac' in row) && !('clerk_user_id' in row))).toBe(true);
  });

  it('erases only the deleted owner’s waitlist entries', async () => {
    const now = new Date('2026-12-08T09:00:00.000Z');
    for (const owner of ['user_gone', 'user_stays']) {
      await joinWaitlist(db, { regionId: REGION.id, clerkUserId: owner, emailHmac: 'b'.repeat(64), useCase: 'other', now });
    }
    await eraseOwnerPlatformData(db, 'user_gone');
    const owners = await db.executor.selectFrom('growth_waitlist_entries').select('clerk_user_id').execute();
    expect(owners.map((row) => row.clerk_user_id)).toEqual(['user_stays']);
  });

  it('exports only the owner’s growth data before erasing milestones and receipts', async () => {
    const at = new Date('2026-12-08T09:00:00.000Z');
    await recordMilestone(db, { clerkUserId: 'user_gone', milestone: 'agent_started', at, runRef: 'run_1', durationSeconds: 42 });
    await recordMilestone(db, { clerkUserId: 'user_stays', milestone: 'chats_imported', at, runRef: 'run_2' });
    const joined = await joinWaitlist(db, { regionId: REGION.id, clerkUserId: 'user_gone', emailHmac: 'a'.repeat(64), useCase: 'coding', now: at });
    if (joined.kind !== 'joined') throw new Error('test owner could not join');
    await joinWaitlist(db, { regionId: REGION.id, clerkUserId: 'user_stays', emailHmac: 'b'.repeat(64), useCase: 'team', now: at });
    const code = await ensureReferralCode(db, 'user_gone');
    await db.executor.insertInto('growth_referrals').values({
      code, referrer_clerk_user_id: 'user_gone', referee_clerk_user_id: 'user_stays',
      signed_up_at: at.toISOString(), computer_ready_at: at.toISOString(), activated_at: null, reject_reason: null,
    }).execute();

    const snapshot = await exportOwnerPlatformData(db, 'user_gone');
    expect(snapshot.growth).toMatchObject({
      milestones: [{ milestone: 'agent_started', firstAt: at.toISOString(), lastAt: at.toISOString(), count: 1, firstDurationSeconds: 42 }],
      waitlist: [{ region_id: REGION.id, use_case: 'coding', seq: joined.entry.seq, status: 'waiting' }],
      referrals: { code, invited: 1, joined: 1, earnedMicrousd: 0 },
    });
    expect(JSON.stringify(snapshot.growth)).not.toMatch(/user_stays|email_hmac|run_1/);

    await eraseOwnerPlatformData(db, 'user_gone');
    const receipts = await db.executor.selectFrom('growth_milestone_receipts').select('clerk_user_id').execute();
    const milestones = await db.executor.selectFrom('growth_owner_milestones').select('clerk_user_id').execute();
    expect(receipts.map((row) => row.clerk_user_id)).toEqual(['user_stays']);
    expect(milestones.map((row) => row.clerk_user_id)).toEqual(['user_stays']);
  });
});
