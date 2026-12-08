import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS, readRegionOccupancy } from './capacity-port.js';

export { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS };

/**
 * Waitlist holds (spec 2793 R-WL-5..8). Inviting turns the next waiting
 * entries into 48 h holds; each hold and its `free_tier_invites` row commit in
 * one transaction, under the same capacity advisory lock free admission takes,
 * so the hold is counted before anyone else can be admitted into its place.
 * "You're in" can therefore never turn into "busy".
 */

export const HOLD_DURATION_MS = 48 * 3_600_000;
export const MAX_INVITES_PER_ACTION = 1_000;
const MAX_HOLD_REVISION = 1_000_000;

/** The free-tier capacity lock key (free-tier/provision-free-runtime.ts); every admission and hold takes it. */
const CAPACITY_LOCK_KEY = 'matrix:free-tier:runtime-capacity';

export async function takeFreeCapacityLock(trx: PlatformDB): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${CAPACITY_LOCK_KEY}, 0))`.execute(trx.executor);
}

export function hashClaimToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** 32 random bytes, base64url; only its sha256 is stored. */
export function newClaimToken(): string {
  return randomBytes(32).toString('base64url');
}

export const CLAIM_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface CreatedHold {
  holdId: string;
  entryId: string;
  clerkUserId: string;
  expiresAt: string;
}

export type InviteNextResult = { kind: 'invited'; holds: CreatedHold[] } | { kind: 'region_missing' };

/**
 * R-ADM-5 / R-WL-8: invites up to `count` waiting entries in queue order,
 * capped at 1,000 and at cap − admitted − holds. Each hold, its free-tier
 * invite row and its outbox row commit together.
 */
export async function inviteNext(
  db: PlatformDB,
  input: { regionId: string; count: number; at: Date; invitedBy: string; maxProvisionAttempts?: number; env?: NodeJS.ProcessEnv;
    pacing?: InvitePacingLimit },
): Promise<InviteNextResult> {
  const region = await db.executor.selectFrom('growth_free_regions').select('region_id')
    .where('region_id', '=', input.regionId).executeTakeFirst();
  if (!region) return { kind: 'region_missing' };
  const wanted = Math.min(Math.max(0, Math.floor(input.count)), MAX_INVITES_PER_ACTION);
  const holds: CreatedHold[] = [];
  // Entries lost to a concurrent inviter or skipped for a deleting owner; bounded by the attempt cap.
  const skipped: string[] = [];
  for (let attempt = 0; holds.length < wanted && attempt < wanted * 3; attempt += 1) {
    let next = db.executor.selectFrom('growth_waitlist_entries').select(['id', 'clerk_user_id'])
      .where('region_id', '=', input.regionId).where('status', '=', 'waiting');
    if (skipped.length > 0) next = next.where('id', 'not in', skipped);
    const candidate = await next.orderBy('seq').limit(1).executeTakeFirst();
    if (!candidate) break;
    const hold = await inviteOne(db, input, candidate);
    if (hold === 'full') break;
    if (hold) holds.push(hold);
    else skipped.push(candidate.id);
  }
  return { kind: 'invited', holds };
}

/**
 * One invitation in its own transaction, in the program lock order: the
 * owner's account-deletion fence, then the free capacity lock, then the entry
 * row. A deleted (or deleting) owner is skipped, so erasure never races a new
 * grant; the room is re-read under the capacity lock for every hold.
 */
/**
 * The pacer's allowance, rechecked under the capacity lock for every
 * invitation, so overlapping passes (or instances) can never spend it twice:
 * `maxOccupied` keeps admitted + holds under the auto target; `perDay` caps
 * holds created in the rolling 24 h before `at`.
 */
export interface InvitePacingLimit {
  maxOccupied?: number;
  perDay?: number;
}

async function inviteOne(
  db: PlatformDB,
  input: { regionId: string; at: Date; invitedBy: string; maxProvisionAttempts?: number; env?: NodeJS.ProcessEnv; pacing?: InvitePacingLimit },
  candidate: { id: string; clerk_user_id: string },
): Promise<CreatedHold | 'full' | null> {
  return withAccountDeletionOwnerLock(db, candidate.clerk_user_id, async (trx, admission) => {
    if (!admission.newWorkAllowed) return null;
    await takeFreeCapacityLock(trx);
    const occupancy = await readRegionOccupancy(trx, {
      regionId: input.regionId, at: input.at,
      ...(input.maxProvisionAttempts === undefined ? {} : { maxProvisionAttempts: input.maxProvisionAttempts }),
    });
    if (!occupancy || !occupancy.region.open || occupancy.region.cap - occupancy.admitted - occupancy.holds < 1) return 'full';
    if (input.pacing?.maxOccupied !== undefined && occupancy.admitted + occupancy.holds >= input.pacing.maxOccupied) return 'full';
    if (input.pacing?.perDay !== undefined) {
      const since = new Date(input.at.getTime() - 86_400_000).toISOString();
      const recent = await trx.executor.selectFrom('growth_waitlist_holds').select(sql<string>`count(*)`.as('count'))
        .where('region_id', '=', input.regionId).where(sql<boolean>`created_at::timestamptz > ${since}::timestamptz`)
        .executeTakeFirstOrThrow();
      if (Number(recent.count) >= input.pacing.perDay) return 'full';
    }
    const entry = await trx.executor.selectFrom('growth_waitlist_entries').select(['id', 'clerk_user_id'])
      .where('id', '=', candidate.id).where('status', '=', 'waiting').forUpdate().skipLocked().executeTakeFirst();
    if (!entry) return null;
    const atIso = input.at.toISOString();
    const expiresAt = new Date(input.at.getTime() + HOLD_DURATION_MS).toISOString();
    const holdId = randomUUID();
    // The existing redeem path admits the owner; an older invite (staff-granted) is kept as is
    // and the hold records that it did not create it.
    const createdInvite = Boolean(await trx.executor.insertInto('free_tier_invites')
      .values({ clerk_user_id: entry.clerk_user_id, invited_by: input.invitedBy })
      .onConflict((oc) => oc.column('clerk_user_id').doNothing())
      .returning('clerk_user_id').executeTakeFirst());
    await trx.executor.insertInto('growth_waitlist_holds').values({
      id: holdId, entry_id: entry.id, region_id: input.regionId, clerk_user_id: entry.clerk_user_id,
      token_hash: null, expires_at: expiresAt, claimed_at: null, released_at: null, created_at: atIso, created_invite: createdInvite,
    }).execute();
    await trx.executor.updateTable('growth_waitlist_entries')
      .set({ status: 'invited', invited_at: atIso, updated_at: atIso })
      .where('id', '=', entry.id).execute();
    await trx.executor.insertInto('growth_outbox').values({
      id: randomUUID(), kind: 'waitlist_invite', hold_id: holdId, clerk_user_id: entry.clerk_user_id,
      sent_at: null, failed_at: null, last_error_code: null, next_at: atIso, created_at: atIso,
    }).execute();
    return { holdId, entryId: entry.id, clerkUserId: entry.clerk_user_id, expiresAt };
  }, input.env);
}

export interface HoldView {
  holdId: string;
  regionId: string;
  expiresAt: string;
  claimedAt: string | null;
  state: 'held' | 'claimed' | 'expired';
}

function holdState(row: { expires_at: string; claimed_at: string | null; released_at: string | null }, at: Date): HoldView['state'] {
  // A released hold is over even when it was claimed first (the claim lapsed without admission).
  if (row.released_at) return 'expired';
  if (row.claimed_at) return 'claimed';
  if (new Date(row.expires_at).getTime() + HOLD_CLAIM_GRACE_MS <= at.getTime()) return 'expired';
  return 'held';
}

/** The owner's newest hold in a region (any state), for 81.2 and the in-app notice. */
export async function getOwnerHold(db: PlatformDB, input: { clerkUserId: string; regionId: string; at: Date }): Promise<HoldView | null> {
  const row = await db.executor.selectFrom('growth_waitlist_holds')
    .select(['id', 'region_id', 'expires_at', 'claimed_at', 'released_at'])
    .where('clerk_user_id', '=', input.clerkUserId).where('region_id', '=', input.regionId)
    .orderBy('created_at', 'desc').limit(1).executeTakeFirst();
  if (!row) return null;
  return {
    holdId: row.id, regionId: row.region_id, expiresAt: new Date(row.expires_at).toISOString(),
    claimedAt: row.claimed_at ? new Date(row.claimed_at).toISOString() : null, state: holdState(row, input.at),
  };
}

export async function getHoldByToken(db: PlatformDB, token: string, at: Date): Promise<(HoldView & { clerkUserId: string }) | null> {
  if (!CLAIM_TOKEN_PATTERN.test(token)) return null;
  const hash = hashClaimToken(token);
  const row = await db.executor.selectFrom('growth_waitlist_holds')
    .select(['id', 'region_id', 'clerk_user_id', 'token_hash', 'expires_at', 'claimed_at', 'released_at'])
    .where('token_hash', '=', hash).executeTakeFirst();
  // The index lookup finds the row; the constant-time compare keeps the check uniform.
  if (!row?.token_hash || !timingSafeEqual(Buffer.from(row.token_hash, 'hex'), Buffer.from(hash, 'hex'))) return null;
  return {
    holdId: row.id, regionId: row.region_id, clerkUserId: row.clerk_user_id,
    expiresAt: new Date(row.expires_at).toISOString(),
    claimedAt: row.claimed_at ? new Date(row.claimed_at).toISOString() : null, state: holdState(row, at),
  };
}

export type ClaimResult =
  | { kind: 'claimed'; holdId: string; regionId: string }
  | { kind: 'already_claimed'; holdId: string; regionId: string }
  | { kind: 'expired' }
  | { kind: 'not_found' };

/**
 * Claims the owner's hold. One guarded UPDATE decides the race: exactly one of
 * any number of concurrent claims sets `claimed_at`. `at` is the server time
 * the claim reached the route: a claim received before expiry still commits
 * within the 2 min grace; one received after `expires_at` is refused even
 * inside the grace (spec §10). `committedAt` defaults to the database clock.
 * Owner mismatch reads as not found.
 */
export async function claimHold(
  db: PlatformDB,
  input: { clerkUserId: string; at: Date; committedAt?: Date } & ({ holdId: string } | { regionId: string }),
): Promise<ClaimResult> {
  return db.transaction(async (trx) => {
    let holdQuery = trx.executor.selectFrom('growth_waitlist_holds')
      .select(['id', 'region_id', 'entry_id', 'claimed_at', 'released_at', 'expires_at'])
      .where('clerk_user_id', '=', input.clerkUserId);
    holdQuery = 'holdId' in input
      ? holdQuery.where('id', '=', input.holdId)
      : holdQuery.where('region_id', '=', input.regionId).where('released_at', 'is', null);
    const hold = await holdQuery.orderBy('created_at', 'desc').limit(1).forUpdate().executeTakeFirst();
    if (!hold) return { kind: 'not_found' };
    const committed = input.committedAt ? sql`${input.committedAt.toISOString()}::timestamptz` : sql`clock_timestamp()`;
    if (hold.claimed_at) {
      // A claim is a success only while a place still backs it: the reservation is running, or the owner is admitted.
      if (hold.released_at) return { kind: 'expired' };
      const reserve = await sql<{ lapsed: boolean }>`
        SELECT (${committed} >= ${new Date(hold.claimed_at).toISOString()}::timestamptz + make_interval(secs => ${CLAIMED_HOLD_RESERVE_MS / 1000})
          AND NOT EXISTS (SELECT 1 FROM billing_entitlements e WHERE e.clerk_user_id = ${input.clerkUserId} AND e.source = 'free')) AS lapsed
      `.execute(trx.executor);
      return reserve.rows[0]?.lapsed ? { kind: 'expired' } : { kind: 'already_claimed', holdId: hold.id, regionId: hold.region_id };
    }
    const atIso = input.at.toISOString();
    const claimed = await trx.executor.updateTable('growth_waitlist_holds')
      .set({ claimed_at: atIso, revision: sql<number>`LEAST(revision + 1, ${MAX_HOLD_REVISION})` })
      .where('id', '=', hold.id)
      .where('claimed_at', 'is', null).where('released_at', 'is', null)
      .where(sql<boolean>`expires_at::timestamptz > ${atIso}::timestamptz`)
      .where(sql<boolean>`${committed} < expires_at::timestamptz + make_interval(secs => ${HOLD_CLAIM_GRACE_MS / 1000})`)
      .returning('id')
      .executeTakeFirst();
    if (!claimed) return { kind: 'expired' };
    await trx.executor.updateTable('growth_waitlist_entries')
      .set({ status: 'claimed', claimed_at: atIso, updated_at: atIso })
      .where('id', '=', hold.entry_id).execute();
    return { kind: 'claimed', holdId: hold.id, regionId: hold.region_id };
  });
}

/**
 * Hold sweeper step (R-WL-7): releases unclaimed holds past the claim grace
 * and claimed holds whose reservation lapsed without admission, marks their
 * entries expired and removes the unconsumed invite the hold created.
 * Idempotent; returns what it released for events.
 */
export async function releaseExpiredHolds(
  db: PlatformDB,
  input: { at: Date; limit?: number },
): Promise<Array<{ holdId: string; clerkUserId: string; regionId: string }>> {
  return db.transaction(async (trx) => {
    // First, and before any row write (lock order: capacity lock, then rows): claimed holds whose
    // reservation ran out without admission.
    const lapsed = await releaseLapsedClaims(trx, input);
    const unclaimed = await releaseUnclaimedHolds(trx, {
      at: input.at, cutoff: new Date(input.at.getTime() - HOLD_CLAIM_GRACE_MS), limit: input.limit ?? 500,
    });
    return [...lapsed, ...unclaimed].map((hold) => ({ holdId: hold.id, clerkUserId: hold.clerk_user_id, regionId: hold.region_id }));
  });
}

type ReleasedHold = { id: string; entry_id: string; clerk_user_id: string; region_id: string; created_invite: boolean };

/** An explicit rejoin gives up an expired hold immediately, under the owner's join transaction. */
export async function releaseExpiredHoldForRejoin(trx: PlatformDB, input: { entryId: string; at: Date }): Promise<void> {
  await takeFreeCapacityLock(trx);
  await releaseUnclaimedHolds(trx, { ...input, cutoff: input.at, limit: 1 });
}

async function releaseUnclaimedHolds(trx: PlatformDB, input: {
  at: Date; cutoff: Date; limit: number; entryId?: string;
}): Promise<ReleasedHold[]> {
  const atIso = input.at.toISOString();
  const eligible = sql<boolean>`claimed_at IS NULL AND released_at IS NULL
    AND expires_at <= ${input.cutoff.toISOString()}::timestamptz`;
  let candidates = trx.executor.selectFrom('growth_waitlist_holds').select('id')
    .where(eligible).orderBy('expires_at').limit(input.limit);
  if (input.entryId) candidates = candidates.where('entry_id', '=', input.entryId);
  const released = await trx.executor.updateTable('growth_waitlist_holds')
    .set({ released_at: atIso, revision: sql<number>`LEAST(revision + 1, ${MAX_HOLD_REVISION})` })
    .where('id', 'in', candidates).where(eligible)
    .returning(['id', 'entry_id', 'clerk_user_id', 'region_id', 'created_invite']).execute();
  await closeReleasedHolds(trx, released, 'invited', atIso);
  return released;
}

/** In the release's transaction: the entry expires (Join again keeps its `seq`) and the hold's own unused invite goes. */
async function closeReleasedHolds(trx: PlatformDB, released: ReleasedHold[], entryStatus: 'invited' | 'claimed', atIso: string): Promise<void> {
  for (const hold of released) {
    await trx.executor.updateTable('growth_waitlist_entries')
      .set({ status: 'expired', updated_at: atIso })
      .where('id', '=', hold.entry_id).where('status', '=', entryStatus).execute();
    // Only the invite this hold created, and only while no other live hold of the owner needs it.
    if (!hold.created_invite) continue;
    const otherHold = await trx.executor.selectFrom('growth_waitlist_holds').select('id')
      .where('clerk_user_id', '=', hold.clerk_user_id).where('released_at', 'is', null).where('id', '<>', hold.id)
      .executeTakeFirst();
    if (otherHold) continue;
    await trx.executor.deleteFrom('free_tier_invites')
      .where('clerk_user_id', '=', hold.clerk_user_id).where('consumed_at', 'is', null).execute();
  }
}

/**
 * The explicit end of a claimed hold (R-WL-6): once `CLAIMED_HOLD_RESERVE_MS`
 * passes without the owner being admitted, the place stops being reserved, so
 * the hold is released and the unconsumed invite it created is retired with it.
 * Otherwise the owner could come back to a redeemable invite with no place
 * behind it. Runs under the free capacity lock, so it never races an admission.
 */
async function releaseLapsedClaims(trx: PlatformDB, input: { at: Date; limit?: number }): Promise<ReleasedHold[]> {
  const cutoff = new Date(input.at.getTime() - CLAIMED_HOLD_RESERVE_MS).toISOString();
  const lapsed = sql<boolean>`growth_waitlist_holds.claimed_at IS NOT NULL
    AND growth_waitlist_holds.released_at IS NULL AND growth_waitlist_holds.claimed_at::timestamptz <= ${cutoff}::timestamptz
    AND NOT EXISTS (SELECT 1 FROM billing_entitlements e WHERE e.clerk_user_id = growth_waitlist_holds.clerk_user_id AND e.source = 'free')`;
  const candidates = await trx.executor.selectFrom('growth_waitlist_holds').select('id')
    .where(lapsed).orderBy('claimed_at').limit(input.limit ?? 500).execute();
  if (candidates.length === 0) return [];
  await takeFreeCapacityLock(trx);
  const released = await trx.executor.updateTable('growth_waitlist_holds')
    .set({ released_at: input.at.toISOString(), revision: sql<number>`LEAST(revision + 1, ${MAX_HOLD_REVISION})` })
    .where('id', 'in', candidates.map((hold) => hold.id))
    // Re-checked under the capacity lock: an owner admitted meanwhile keeps their hold.
    .where(lapsed)
    .returning(['id', 'entry_id', 'clerk_user_id', 'region_id', 'created_invite'])
    .execute();
  await closeReleasedHolds(trx, released, 'claimed', input.at.toISOString());
  return released;
}

/** Installs a new random token when the caller explicitly requests rotation. */
export async function rotateClaimToken(db: PlatformDB, holdId: string): Promise<string | null> {
  const token = newClaimToken();
  const row = await db.executor.updateTable('growth_waitlist_holds')
    .set({ token_hash: hashClaimToken(token) })
    .where('id', '=', holdId).where('claimed_at', 'is', null).where('released_at', 'is', null)
    .returning('id').executeTakeFirst();
  return row ? token : null;
}

/** Reconstructs the same token while this outbox generation owns the lease. */
export async function prepareInviteClaimToken(db: PlatformDB, input: {
  holdId: string; outboxId: string; generation: number; leaseToken: string; key: Buffer;
}): Promise<string | null> {
  const derive = (generation: number) => createHmac('sha256', input.key)
    .update(`${input.holdId}:${generation}`).digest('base64url');
  const token = derive(input.generation);
  const hash = hashClaimToken(token);
  const recognizedHashes = [hash];
  if (input.generation > 1) recognizedHashes.push(hashClaimToken(derive(input.generation - 1)));
  const row = await db.executor.updateTable('growth_waitlist_holds').set({ token_hash: hash })
    .where('id', '=', input.holdId).where('claimed_at', 'is', null).where('released_at', 'is', null)
    // Keep an older randomly issued link valid if this worker cannot recover it.
    .where((eb) => eb.or([eb('token_hash', 'is', null), eb('token_hash', 'in', recognizedHashes)]))
    .where((eb) => eb.exists(eb.selectFrom('growth_outbox').select('id')
      .where('id', '=', input.outboxId).where('hold_id', '=', input.holdId)
      .where('generation', '=', input.generation).where('lease_token', '=', input.leaseToken)))
    .returning('id').executeTakeFirst();
  return row ? token : null;
}
