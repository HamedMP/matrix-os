import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { PlatformDB } from '../../../packages/platform/src/db.js';
import { eraseOwnerPlatformData } from '../../../packages/platform/src/account-deletion/cleanup-data.js';
import { exportOwnerPlatformData, exportOwnerWaitlistPage } from '../../../packages/platform/src/account-deletion/export.js';
import { joinWaitlist } from '../../../packages/platform/src/growth/waitlist-repository.js';
import { recordMilestone } from '../../../packages/platform/src/growth/milestone-repository.js';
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
    await joinWaitlist(db, { regionId: REGION.id, clerkUserId: 'user_other', emailHmac: 'c'.repeat(64),
      useCase: 'other', now: new Date() });
    const data = await exportOwnerPlatformData(db, 'user_export');
    expect(data.profile).toEqual([]);
    expect(data.growth?.waitlist).toHaveLength(1000);
    if (!data.growth.waitlistNextCursor) throw new Error('missing waitlist cursor');
    const last = await exportOwnerWaitlistPage(db, 'user_export', data.growth.waitlistNextCursor);
    expect(last.waitlistNextCursor).toBeNull();
    const rows = [...data.growth.waitlist, ...last.waitlist];
    expect(new Set(rows.map((row) => row.id)).size).toBe(1001);
    expect(rows.every((row) => row.clerk_user_id === 'user_export' && !('email_hmac' in row))).toBe(true);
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

  it('erases the owner’s milestones and milestone receipts', async () => {
    const at = new Date('2026-12-08T09:00:00.000Z');
    for (const owner of ['user_gone', 'user_stays']) {
      await recordMilestone(db, { clerkUserId: owner, milestone: 'agent_started', at, runRef: 'run_1' });
    }
    await eraseOwnerPlatformData(db, 'user_gone');
    const receipts = await db.executor.selectFrom('growth_milestone_receipts').select('clerk_user_id').execute();
    const milestones = await db.executor.selectFrom('growth_owner_milestones').select('clerk_user_id').execute();
    expect(receipts.map((row) => row.clerk_user_id)).toEqual(['user_stays']);
    expect(milestones.map((row) => row.clerk_user_id)).toEqual(['user_stays']);
  });
});
