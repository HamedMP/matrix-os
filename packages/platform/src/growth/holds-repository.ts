import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import { WAITLIST_MAX_ENTRIES_PER_REGION } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { countsAsFreeOwner, freeOwnerAdmissionExists } from '../free-tier/invites.js';
import { hasOtherLiveRuntime, paidRightsEnded, storedEntitlementEnded } from '../free-tier/former-paid-owner.js';
import { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS, liveHoldWindow, readRegionOccupancy } from './capacity-port.js';

export { CLAIMED_HOLD_RESERVE_MS, HOLD_CLAIM_GRACE_MS };

/** Hold, invite and outbox writes share the Free admission capacity lock. */
export const HOLD_DURATION_MS = 48 * 3_600_000;
export const MAX_INVITES_PER_ACTION = 1_000;
const MAX_HOLD_REVISION = 1_000_000;
const AUTO_TARGET_FRACTION = 0.9;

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
type HoldTime = { at: Date; maxProvisionAttempts?: number };

/**
 * R-ADM-5 / R-WL-8: invites up to `count` waiting entries in queue order,
 * capped at 1,000 and at cap − admitted − holds. Each hold, its free-tier
 * invite row and its outbox row commit together.
 */
export async function inviteNext(
  db: PlatformDB,
  input: HoldTime & { regionId: string; count: number; invitedBy: string; env?: NodeJS.ProcessEnv;
    paced?: boolean; signal?: AbortSignal; isOwnerEligible?: (ownerId: string) => Promise<boolean>;
    onInvited?: (hold: CreatedHold) => void },
): Promise<InviteNextResult> {
  const region = await db.executor.selectFrom('growth_free_regions').select('region_id')
    .where('region_id', '=', input.regionId).executeTakeFirst();
  if (!region) return { kind: 'region_missing' };
  const wanted = Math.min(Math.max(0, Math.floor(input.count)), MAX_INVITES_PER_ACTION);
  const holds: CreatedHold[] = [];
  let after: { id: string; seq: string } | undefined;
  for (let attempt = 0; holds.length < wanted && attempt < WAITLIST_MAX_ENTRIES_PER_REGION; attempt += 1) {
    if (input.signal?.aborted) break;
    let next = db.executor.selectFrom('growth_waitlist_entries').select(['id', 'seq', 'clerk_user_id'])
      .where('region_id', '=', input.regionId).where('status', '=', 'waiting');
    if (after) next = next.where(sql<boolean>`(seq, id) > (${after.seq}::bigint, ${after.id})`);
    const candidate = await next.orderBy('seq').orderBy('id').limit(1).executeTakeFirst();
    if (!candidate) break;
    after = { id: candidate.id, seq: String(candidate.seq) };
    if (input.signal?.aborted) break;
    if (input.isOwnerEligible && !await input.isOwnerEligible(candidate.clerk_user_id)) continue;
    if (input.signal?.aborted) break;
    const hold = await inviteOne(db, input, candidate);
    if (hold === 'full') break;
    if (hold) {
      holds.push(hold);
      input.onInvited?.(hold);
    }
  }
  return { kind: 'invited', holds };
}

/**
 * One invitation in its own transaction, in the program lock order: the
 * owner's account-deletion fence, then the free capacity lock, then the entry
 * row. A deleted (or deleting) owner is skipped, so erasure never races a new
 * grant; the room is re-read under the capacity lock for every hold.
 */
async function inviteOne(
  db: PlatformDB,
  input: { regionId: string; at: Date; invitedBy: string; maxProvisionAttempts?: number; env?: NodeJS.ProcessEnv; paced?: boolean },
  candidate: { id: string; clerk_user_id: string },
): Promise<CreatedHold | 'full' | null> {
  return withAccountDeletionOwnerLock(db, candidate.clerk_user_id, async (trx, admission) => {
    if (!admission.newWorkAllowed) return null;
    await takeFreeCapacityLock(trx);
    if (await getLiveOwnerHold(trx, { ...input, clerkUserId: candidate.clerk_user_id })) return null;
    const occupancy = await readRegionOccupancy(trx, {
      regionId: input.regionId, at: input.at, lockRegion: true,
      ...(input.maxProvisionAttempts === undefined ? {} : { maxProvisionAttempts: input.maxProvisionAttempts }),
    });
    if (!occupancy || !occupancy.region.open || occupancy.region.cap - occupancy.admitted - occupancy.holds < 1) return 'full';
    if (input.paced && occupancy.region.inviteMode === 'auto'
      && occupancy.admitted + occupancy.holds >= Math.floor(occupancy.region.cap * AUTO_TARGET_FRACTION)) return 'full';
    if (input.paced && occupancy.region.inviteMode === 'fixed') {
      const since = new Date(input.at.getTime() - 86_400_000).toISOString();
      const recent = await trx.executor.selectFrom('growth_waitlist_holds').select(sql<string>`count(*)`.as('count'))
        .where('region_id', '=', input.regionId).where(sql<boolean>`created_at::timestamptz > ${since}::timestamptz`)
        .executeTakeFirstOrThrow();
      if (Number(recent.count) >= occupancy.region.invitesPerDay) return 'full';
    }
    const entry = await trx.executor.selectFrom('growth_waitlist_entries').select(['id', 'clerk_user_id'])
      .where('id', '=', candidate.id).where('status', '=', 'waiting').forUpdate().skipLocked().executeTakeFirst();
    if (!entry) return null;
    const atIso = input.at.toISOString();
    const expiresAt = new Date(input.at.getTime() + HOLD_DURATION_MS).toISOString();
    const holdId = randomUUID();
    // Keep an existing staff grant independent. Regional holds may share a
    // growth invite, but only holds bound to that exact generation can redeem it.
    const invite = await trx.executor.insertInto('free_tier_invites')
      .values({ clerk_user_id: entry.clerk_user_id, invited_by: input.invitedBy, growth_invite_id: holdId })
      .onConflict((oc) => oc.column('clerk_user_id')
        .doUpdateSet({ invited_by: sql`free_tier_invites.invited_by` }))
      .returning(['growth_invite_id', 'consumed_at']).executeTakeFirstOrThrow();
    let inviteId = invite.growth_invite_id;
    if (invite.consumed_at) {
      const owner = entry.clerk_user_id;
      if (await countsAsFreeOwner(trx, owner, input.at, input.maxProvisionAttempts)) return null;
      const entitlement = await trx.executor.selectFrom('billing_entitlements').select('source')
        .where('clerk_user_id', '=', owner).executeTakeFirst();
      if (entitlement && entitlement.source !== 'free' && !await storedEntitlementEnded(trx, owner, atIso)) return null;
      if (!await paidRightsEnded(trx, owner, atIso) || await hasOtherLiveRuntime(trx, owner)) return null;
      // The upsert locked the invite. Give the returning owner a fresh generation.
      await trx.executor.updateTable('free_tier_invites').set({
        consumed_at: null, growth_invite_id: holdId, invited_by: input.invitedBy,
      }).where('clerk_user_id', '=', owner).execute();
      inviteId = holdId;
    }
    await trx.executor.insertInto('growth_waitlist_holds').values({
      id: holdId, entry_id: entry.id, region_id: input.regionId, clerk_user_id: entry.clerk_user_id,
      token_hash: null, expires_at: expiresAt, claimed_at: null, released_at: null, created_at: atIso,
      growth_invite_id: inviteId,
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
  state: 'held' | 'claimed' | 'used' | 'expired';
}

/** Call under the owner fence when deciding whether to queue or invite this owner again. */
export function getLiveOwnerHold(db: PlatformDB, input: HoldTime & { clerkUserId: string; regionId: string }) {
  return db.executor.selectFrom('growth_waitlist_holds').select(['entry_id', 'claimed_at', 'expires_at'])
    .where('clerk_user_id', '=', input.clerkUserId).where('region_id', '=', input.regionId)
    .where(ownerHoldIsLive(db, input)).orderBy('claimed_at', (ob) => ob.desc().nullsLast()).limit(1).executeTakeFirst();
}

// A redeemed invite can still be provisioning. Only a ready computer for this
// owner and invite generation ends the setup handoff, including legacy ordinary admissions.
const ownerSetupComplete = sql<boolean>`growth_waitlist_holds.released_at IS NULL AND EXISTS (
  SELECT 1 FROM free_tier_invites i JOIN billing_entitlements e USING (clerk_user_id)
  JOIN user_machines m USING (clerk_user_id)
  WHERE i.clerk_user_id = growth_waitlist_holds.clerk_user_id AND e.source = 'free'
    AND i.growth_invite_id IS NOT DISTINCT FROM growth_waitlist_holds.growth_invite_id
    AND (i.growth_invite_id IS NOT NULL OR i.created_at <= growth_waitlist_holds.created_at)
    AND (i.consumed_at IS NOT NULL OR (i.growth_invite_id IS NOT NULL AND
      m.provisioned_at::timestamptz >= e.effective_from::timestamptz AND
      e.effective_from::timestamptz BETWEEN growth_waitlist_holds.claimed_at AND
        growth_waitlist_holds.claimed_at + make_interval(secs => ${CLAIMED_HOLD_RESERVE_MS / 1000})))
    AND m.provisioning_class = 'customer' AND m.substrate = 'metal' AND m.runtime_slot = 'primary'
    AND m.deleted_at IS NULL AND (m.status IN ('running', 'suspended') OR m.last_seen_at IS NOT NULL)
)`;

const consumedAt = sql<string>`(SELECT consumed_at FROM free_tier_invites WHERE growth_invite_id = growth_waitlist_holds.growth_invite_id)`;
// A shared redemption can close the owner's setup without identifying either regional place.
export const usedHold = sql<boolean>`(${ownerSetupComplete}) AND (claimed_at IS NOT NULL OR growth_invite_id IS NULL
  OR (${consumedAt} BETWEEN created_at AND expires_at AND NOT EXISTS (SELECT 1 FROM growth_waitlist_holds sibling
      WHERE sibling.clerk_user_id = growth_waitlist_holds.clerk_user_id
        AND sibling.growth_invite_id = growth_waitlist_holds.growth_invite_id AND sibling.id <> growth_waitlist_holds.id)))`;

function holdState(row: { used: boolean; live: boolean; claimed_at: string | null }): HoldView['state'] {
  if (row.used) return 'used';
  if (!row.live) return 'expired';
  return row.claimed_at ? 'claimed' : 'held';
}

/** The owner's newest hold in a region (any state), for 81.2 and the in-app notice. */
export async function getOwnerHold(db: PlatformDB, input: HoldTime & { clerkUserId: string; regionId: string }): Promise<HoldView | null> {
  const row = await db.executor.selectFrom('growth_waitlist_holds')
    .select(['id', 'region_id', 'expires_at', 'claimed_at', usedHold.as('used'), ownerHoldIsLive(db, input).as('live')])
    .where('clerk_user_id', '=', input.clerkUserId).where('region_id', '=', input.regionId)
    .orderBy('created_at', 'desc').limit(1).executeTakeFirst();
  if (!row) return null;
  return {
    holdId: row.id, regionId: row.region_id, expiresAt: new Date(row.expires_at).toISOString(),
    claimedAt: row.claimed_at ? new Date(row.claimed_at).toISOString() : null, state: holdState(row),
  };
}

export async function getHoldByToken(db: PlatformDB, token: string, at: Date, maxProvisionAttempts?: number): Promise<(HoldView & { clerkUserId: string }) | null> {
  if (!CLAIM_TOKEN_PATTERN.test(token)) return null;
  const hash = hashClaimToken(token);
  const row = await db.executor.selectFrom('growth_waitlist_holds')
    .select(['id', 'region_id', 'clerk_user_id', 'token_hash', 'expires_at', 'claimed_at',
      usedHold.as('used'), ownerHoldIsLive(db, { at, maxProvisionAttempts }).as('live')])
    .where('token_hash', '=', hash).executeTakeFirst();
  // The index lookup finds the row; the constant-time compare keeps the check uniform.
  if (!row?.token_hash || !timingSafeEqual(Buffer.from(row.token_hash, 'hex'), Buffer.from(hash, 'hex'))) return null;
  return {
    holdId: row.id, regionId: row.region_id, clerkUserId: row.clerk_user_id,
    expiresAt: new Date(row.expires_at).toISOString(),
    claimedAt: row.claimed_at ? new Date(row.claimed_at).toISOString() : null, state: holdState(row),
  };
}

export type ClaimResult =
  | { kind: 'claimed'; holdId: string; regionId: string }
  | { kind: 'used' }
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
  input: HoldTime & { clerkUserId: string; committedAt?: Date } & ({ holdId: string } | { regionId: string }),
): Promise<ClaimResult> {
  return withAccountDeletionOwnerLock(db, input.clerkUserId, async (trx, admission) => {
    if (!admission.newWorkAllowed) return { kind: 'not_found' };
    await takeFreeCapacityLock(trx);
    let holdQuery = trx.executor.selectFrom('growth_waitlist_holds')
      .select(['id', 'region_id', 'entry_id', 'claimed_at', ownerSetupComplete.as('used')])
      .where('clerk_user_id', '=', input.clerkUserId);
    holdQuery = 'holdId' in input
      ? holdQuery.where('id', '=', input.holdId)
      : holdQuery.where('region_id', '=', input.regionId).where('released_at', 'is', null);
    const hold = await holdQuery.orderBy('created_at', 'desc').limit(1).forUpdate().executeTakeFirst();
    if (!hold) return { kind: 'not_found' };
    if (hold.used) return { kind: 'used' };
    const committed = input.committedAt ? sql`${input.committedAt.toISOString()}::timestamptz` : sql`clock_timestamp()`;
    if (hold.claimed_at) {
      const at = input.committedAt ?? (await sql<{ at: Date }>`SELECT ${committed} AS at`.execute(trx.executor)).rows[0]!.at;
      const live = await trx.executor.selectFrom('growth_waitlist_holds').select('id')
        .where('id', '=', hold.id).where(ownerHoldIsLive(trx, { ...input, at: new Date(at) })).executeTakeFirst();
      return live ? { kind: 'already_claimed', holdId: hold.id, regionId: hold.region_id } : { kind: 'expired' };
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

/** Reconcile historical redemptions and report only newly expired reservations. */
export async function releaseExpiredHolds(
  db: PlatformDB,
  input: HoldTime & { limit?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal; onReleased?: (hold: ExpiredHold) => void },
): Promise<ExpiredHold[]> {
  if (input.signal?.aborted) return [];
  // Select without locks. Each release rechecks eligibility after the deletion
  // fence and capacity lock, then commits before the next owner is locked.
  // A pre-D49 ordinary admission recorded consumption but left the hold and entry invited.
  // Shared regional generations do not identify which place was taken.
  const legacy = sql<boolean>`claimed_at IS NULL AND growth_invite_id IS NOT NULL AND (${usedHold})`;
  const candidates = await db.executor.selectFrom('growth_waitlist_holds').select(['id', 'clerk_user_id'])
    .where(eb => eb.or([legacy, releasableHold(db, input)])).orderBy('expires_at').orderBy('id').limit(input.limit ?? 500).execute();
  const expired: ExpiredHold[] = [];
  for (const candidate of candidates) {
    if (input.signal?.aborted) break;
    const hold = await withAccountDeletionOwnerLock(db, candidate.clerk_user_id, async (trx, admission) => {
      await takeFreeCapacityLock(trx);
      if (admission.newWorkAllowed) {
        const repaired = await trx.executor.updateTable('growth_waitlist_holds').where('id', '=', candidate.id).where(legacy)
          .set({ claimed_at: consumedAt,
            revision: sql<number>`LEAST(revision + 1, ${MAX_HOLD_REVISION})` }).returning(['entry_id', 'claimed_at']).executeTakeFirst();
        if (repaired) {
          await trx.executor.updateTable('growth_waitlist_entries').where('id', '=', repaired.entry_id).where('status', '=', 'invited')
            .set({ status: 'claimed', claimed_at: repaired.claimed_at, updated_at: input.at.toISOString() }).execute();
          return;
        }
      }
      return releaseHold(trx, sql<boolean>`id = ${candidate.id} AND ${releasableHold(trx, input)}`, input.at);
    }, input.env);
    if (hold) {
      const event = { holdId: hold.id, clerkUserId: hold.clerk_user_id, regionId: hold.region_id };
      expired.push(event);
      input.onReleased?.(event);
    }
  }
  return expired;
}

type ExpiredHold = { holdId: string; clerkUserId: string; regionId: string };

/** Recheck a lapsed reservation under the owner and capacity locks before rejoining the queue. */
export async function releaseExpiredHoldForRejoin(trx: PlatformDB, input: HoldTime & {
  clerkUserId: string; regionId: string;
}): Promise<void> {
  const eligible = releasableHold(trx, input);
  const hold = await trx.executor.selectFrom('growth_waitlist_holds').select('id')
    .where('clerk_user_id', '=', input.clerkUserId).where('region_id', '=', input.regionId)
    .where(eligible).orderBy('created_at', 'desc').orderBy('id').limit(1).executeTakeFirst();
  if (!hold) return;
  await takeFreeCapacityLock(trx);
  await releaseHold(trx, sql<boolean>`id = ${hold.id} AND ${eligible}`, input.at);
}

function releasableHold(db: PlatformDB, input: HoldTime) {
  return sql<boolean>`released_at IS NULL AND NOT ${ownerHoldIsLive(db, input)} AND NOT (${usedHold})`;
}

function ownerHoldIsLive(db: PlatformDB, { at, maxProvisionAttempts }: HoldTime) {
  const admitted = freeOwnerAdmissionExists(db, at, 'growth_waitlist_holds.clerk_user_id', maxProvisionAttempts);
  return sql<boolean>`((${liveHoldWindow(at)}) OR (released_at IS NULL AND claimed_at IS NOT NULL AND ${admitted}))`;
}

/** The owner and capacity locks are held. Expiring the entry preserves its place for rejoin. */
async function releaseHold(trx: PlatformDB, eligible: ReturnType<typeof releasableHold>, at: Date) {
  const atIso = at.toISOString();
  const hold = await trx.executor.updateTable('growth_waitlist_holds')
    .set({ released_at: atIso, revision: sql<number>`LEAST(revision + 1, ${MAX_HOLD_REVISION})` })
    .where(eligible)
    .returning(['id', 'entry_id', 'clerk_user_id', 'region_id', 'growth_invite_id', 'claimed_at']).executeTakeFirst();
  if (!hold) return undefined;
  const entry = await trx.executor.updateTable('growth_waitlist_entries')
    .set({ status: 'expired', updated_at: atIso })
    .where('id', '=', hold.entry_id).where('status', '=', hold.claimed_at ? 'claimed' : 'invited')
    .returning('seq').executeTakeFirst();
  if (entry) {
    await trx.executor.insertInto('growth_waitlist_rejoin_positions')
      .values({ clerk_user_id: hold.clerk_user_id, region_id: hold.region_id, seq: String(entry.seq) })
      .onConflict((oc) => oc.columns(['clerk_user_id', 'region_id']).doUpdateSet({
        seq: sql<string>`GREATEST(growth_waitlist_rejoin_positions.seq, excluded.seq)`,
      })).execute();
  }
  if (hold.growth_invite_id) {
    await trx.executor.deleteFrom('free_tier_invites')
      .where('clerk_user_id', '=', hold.clerk_user_id)
      .where('growth_invite_id', '=', hold.growth_invite_id)
      .where('consumed_at', 'is', null)
      .where((eb) => eb.not(eb.exists(eb.selectFrom('growth_waitlist_holds').select('id')
        .whereRef('growth_waitlist_holds.growth_invite_id', '=', 'free_tier_invites.growth_invite_id')
        .where('released_at', 'is', null))))
      .execute();
  }
  return hold;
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
  holdId: string; outboxId: string; generation: number; leaseToken: string; key: Buffer; at: Date;
}): Promise<string | null> {
  const derive = (generation: number) => createHmac('sha256', input.key)
    .update(`${input.holdId}:${generation}`).digest('base64url');
  const token = derive(input.generation);
  const hash = hashClaimToken(token);
  const recognizedHashes = [hash];
  if (input.generation > 1) recognizedHashes.push(hashClaimToken(derive(input.generation - 1)));
  const row = await db.executor.updateTable('growth_waitlist_holds').set({ token_hash: hash })
    .where('id', '=', input.holdId).where('claimed_at', 'is', null).where('released_at', 'is', null)
    .where(sql<boolean>`expires_at > ${input.at.toISOString()}::timestamptz`)
    // Keep an older randomly issued link valid if this worker cannot recover it.
    .where((eb) => eb.or([eb('token_hash', 'is', null), eb('token_hash', 'in', recognizedHashes)]))
    .where((eb) => eb.exists(eb.selectFrom('growth_outbox').select('id')
      .where('id', '=', input.outboxId).where('hold_id', '=', input.holdId)
      .where('generation', '=', input.generation).where('lease_token', '=', input.leaseToken)))
    .returning('id').executeTakeFirst();
  return row ? token : null;
}
