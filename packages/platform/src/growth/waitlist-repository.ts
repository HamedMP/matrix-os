import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import {
  WAITLIST_ETA_MIN_SAMPLES,
  WAITLIST_MAX_ENTRIES_PER_REGION,
  etaBandForMedianWaitHours,
  type WaitlistEntryStatus,
  type WaitlistEta,
  type WaitlistUseCase,
} from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { withAccountDeletionAdmission } from '../account-deletion/admission.js';
import { getLiveOwnerHold, HOLD_CLAIM_GRACE_MS, releaseExpiredHoldForRejoin } from './holds-repository.js';

/**
 * Waitlist entries (spec 2793 R-WL-2, R-WL-3). One active entry per owner and
 * region is enforced by a partial unique index; a repeat join returns the same
 * entry (`INSERT … ON CONFLICT DO NOTHING`, then select), so concurrent joins
 * by one owner can never create two.
 */

export interface WaitlistEntryRecord {
  id: string;
  regionId: string;
  clerkUserId: string;
  useCase: WaitlistUseCase;
  status: WaitlistEntryStatus;
  seq: string;
  createdAt: string;
}

const ACTIVE: WaitlistEntryStatus[] = ['waiting', 'invited'];
const ENTRY_FIELDS = ['id', 'region_id', 'clerk_user_id', 'use_case', 'status', 'seq', 'created_at'] as const;
const ETA_WINDOW_MS = 7 * 86_400_000;

function toRecord(row: {
  id: string; region_id: string; clerk_user_id: string; use_case: string; status: string; seq: string; created_at: string;
}): WaitlistEntryRecord {
  return {
    id: row.id, regionId: row.region_id, clerkUserId: row.clerk_user_id, useCase: row.use_case as WaitlistUseCase,
    status: row.status as WaitlistEntryStatus, seq: String(row.seq), createdAt: new Date(row.created_at).toISOString(),
  };
}

export type JoinResult =
  | { kind: 'joined' | 'existing'; entry: WaitlistEntryRecord }
  | { kind: 'waitlist_full' }
  | { kind: 'claim_pending'; retryAfterSeconds: number };

export async function joinWaitlist(db: PlatformDB, input: {
  regionId: string; clerkUserId: string; emailHmac: string; useCase: WaitlistUseCase; now: Date;
  env?: NodeJS.ProcessEnv;
}): Promise<JoinResult> {
  // The account-deletion fence first (program lock order): a join that races an
  // account deletion either lands before the erasure or is refused after it.
  return withAccountDeletionAdmission(db, input.clerkUserId, async (trx) => {
    const hold = await getLiveOwnerHold(trx, { ...input, at: input.now });
    if (hold?.claimed_at) {
      const current = await trx.executor.selectFrom('growth_waitlist_entries').select(ENTRY_FIELDS)
        .where('id', '=', hold.entry_id).executeTakeFirstOrThrow();
      return { kind: 'existing', entry: toRecord(current) };
    }
    if (hold) {
      const elapsed = input.now.getTime() - new Date(hold.expires_at).getTime();
      if (elapsed >= 0) return { kind: 'claim_pending', retryAfterSeconds: Math.ceil((HOLD_CLAIM_GRACE_MS - elapsed) / 1000) };
    }
    let existing = await getActiveEntry(trx, input.clerkUserId, input.regionId);
    if (existing?.status === 'invited') {
      await releaseExpiredHoldForRejoin(trx, { entryId: existing.id, at: input.now });
      // The hold may have been claimed while this request waited for its row.
      const current = await trx.executor.selectFrom('growth_waitlist_entries').select(ENTRY_FIELDS)
        .where('id', '=', existing.id).where('status', 'in', [...ACTIVE, 'claimed']).executeTakeFirst();
      existing = current ? toRecord(current) : null;
    }
    if (existing) return { kind: 'existing', entry: existing };
    // Joins in one region are serialised, so the 10,000-entry cap is exact and
    // every stored position stays inside the contract.
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`growth-waitlist:${input.regionId}`}, 0))`.execute(trx.executor);
    const { active } = await countWaitlistEntries(trx, input.regionId);
    if (active >= WAITLIST_MAX_ENTRIES_PER_REGION) return { kind: 'waitlist_full' };
    const at = input.now.toISOString();
    // R-WL-7 "Join again": an owner whose hold expired keeps their old place.
    const previous = await trx.executor.selectFrom('growth_waitlist_entries').select('seq')
      .where('clerk_user_id', '=', input.clerkUserId).where('region_id', '=', input.regionId)
      .where('status', '=', 'expired').orderBy('seq', 'desc').limit(1).executeTakeFirst();
    const inserted = await trx.executor.insertInto('growth_waitlist_entries')
      .values({
        id: randomUUID(), region_id: input.regionId, clerk_user_id: input.clerkUserId, email_hmac: input.emailHmac,
        use_case: input.useCase, created_at: at, updated_at: at,
        ...(previous ? { seq: String(previous.seq) } : {}),
      })
      .onConflict((oc) => oc.columns(['region_id', 'clerk_user_id'])
        .where('status', 'in', ACTIVE).doNothing())
      .returning(ENTRY_FIELDS)
      .executeTakeFirst();
    if (inserted) return { kind: 'joined', entry: toRecord(inserted) };
    const winner = await getActiveEntry(trx, input.clerkUserId, input.regionId);
    if (!winner) throw new Error('waitlist entry conflict without an active row');
    return { kind: 'existing', entry: winner };
  }, input.env);
}

export async function getActiveEntry(db: PlatformDB, clerkUserId: string, regionId: string): Promise<WaitlistEntryRecord | null> {
  const row = await db.executor.selectFrom('growth_waitlist_entries')
    .select(ENTRY_FIELDS)
    .where('clerk_user_id', '=', clerkUserId).where('region_id', '=', regionId).where('status', 'in', ACTIVE)
    .executeTakeFirst();
  return row ? toRecord(row) : null;
}

const EXPIRED_VISIBLE_MS = 7 * 86_400_000;

/**
 * The owner's active entries across regions, plus a hold that expired in the
 * last 7 days where no active entry replaced it (81.2 "Join again", R-WL-7).
 */
export async function listActiveEntries(db: PlatformDB, clerkUserId: string, now: Date = new Date()): Promise<WaitlistEntryRecord[]> {
  const since = new Date(now.getTime() - EXPIRED_VISIBLE_MS).toISOString();
  const rows = await db.executor.selectFrom('growth_waitlist_entries')
    .select(['id', 'region_id', 'clerk_user_id', 'use_case', 'status', 'seq', 'created_at', 'updated_at'])
    .where('clerk_user_id', '=', clerkUserId)
    .where((eb) => eb.or([
      eb('status', 'in', ACTIVE),
      eb.and([eb('status', '=', 'expired'), eb(sql<string>`updated_at::timestamptz`, '>=', sql<string>`${since}::timestamptz`)]),
      // Claimed but not admitted yet: the owner can still continue setup after a reload.
      eb.and([eb('status', '=', 'claimed'), eb(sql<boolean>`NOT EXISTS (SELECT 1 FROM billing_entitlements e
        WHERE e.clerk_user_id = growth_waitlist_entries.clerk_user_id AND e.source = 'free')`, '=', sql<boolean>`true`)]),
    ]))
    .orderBy('updated_at', 'desc').limit(32).execute();
  const byRegion = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const current = byRegion.get(row.region_id);
    if (!current || (current.status === 'expired' && row.status !== 'expired')) byRegion.set(row.region_id, row);
  }
  return [...byRegion.values()].map(toRecord);
}

/** Leaving marks the entry removed (kept for the queue's history, erased on account deletion). */
export async function leaveWaitlist(db: PlatformDB, input: { clerkUserId: string; regionId: string; now: Date }): Promise<boolean> {
  const result = await db.executor.updateTable('growth_waitlist_entries')
    .set({ status: 'removed', updated_at: input.now.toISOString() })
    .where('clerk_user_id', '=', input.clerkUserId).where('region_id', '=', input.regionId)
    .where('status', '=', 'waiting')
    .returning('id')
    .execute();
  return result.length > 0;
}

export async function countWaitlistEntries(db: PlatformDB, regionId: string): Promise<{ active: number; waiting: number }> {
  const row = await db.executor.selectFrom('growth_waitlist_entries')
    .select([sql<string>`count(*)`.as('active'), sql<string>`count(*) FILTER (WHERE status = 'waiting')`.as('waiting')])
    .where('region_id', '=', regionId).where('status', 'in', ACTIVE)
    .executeTakeFirstOrThrow();
  return { active: Number(row.active), waiting: Number(row.waiting) };
}

/** 1-based position among waiting entries; dense because it counts, never stores. */
export async function waitingPosition(db: PlatformDB, regionId: string, seq: string): Promise<number> {
  const row = await db.executor.selectFrom('growth_waitlist_entries')
    .select(sql<string>`count(*)`.as('count'))
    .where('region_id', '=', regionId).where('status', '=', 'waiting')
    .where(sql<boolean>`seq <= ${seq}::bigint`)
    .executeTakeFirstOrThrow();
  return Number(row.count);
}

/**
 * R-WL-3: the ETA comes from claims in the last 7 days. With fewer than 20 it
 * reads "We'll email you", never a made-up number.
 */
export async function regionEta(db: PlatformDB, regionId: string, now: Date): Promise<WaitlistEta> {
  const since = new Date(now.getTime() - ETA_WINDOW_MS).toISOString();
  const row = await db.executor.selectFrom('growth_waitlist_entries')
    .select([
      sql<string>`count(*)`.as('samples'),
      sql<string | null>`percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (claimed_at::timestamptz - created_at::timestamptz)))`.as('median_seconds'),
    ])
    .where('region_id', '=', regionId)
    .where('claimed_at', 'is not', null)
    .where(sql<boolean>`claimed_at::timestamptz >= ${since}::timestamptz`)
    .executeTakeFirstOrThrow();
  const samples = Number(row.samples);
  if (samples < WAITLIST_ETA_MIN_SAMPLES || row.median_seconds === null) return { kind: 'email' };
  return { kind: 'band', band: etaBandForMedianWaitHours(Number(row.median_seconds) / 3600), samples };
}
