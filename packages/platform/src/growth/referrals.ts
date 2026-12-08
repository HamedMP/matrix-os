import { randomInt } from 'node:crypto';
import { sql } from 'kysely';
import {
  REFERRAL_MONTHLY_CAP_MICROUSD,
  type ReferralAttachResponse,
  type ReferralSummary,
} from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { claimCampaignInTransaction, type CampaignLedgerGrant } from './campaign-claim.js';
import { REFERRAL_CAMPAIGN_ID } from './campaign-seed.js';

/**
 * Referrals (spec 2793 R-REF-1..4). Codes are random (Q17). A referral is
 * attached once per referee, never to oneself or to the same email (HMAC).
 * Rewards go through the `referral` campaign (A3), keyed by the referee, so
 * each is granted at most once; the referrer's are capped at $50 per calendar
 * month counted from the claim rows. An exhausted campaign records `rejected`
 * with no ledger write. A reward that needs a running computer waits for one.
 */
const ALPHABET_LOWER = 'abcdefghijklmnopqrstuvwxyz0123456789';
const ALPHABET_MIXED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** A friend must attach within this window after their first platform record. */
export const REFERRAL_ATTACH_WINDOW_MS = 7 * 86_400_000;

function randomFrom(alphabet: string, length: number): string {
  let out = '';
  for (let index = 0; index < length; index += 1) out += alphabet[randomInt(alphabet.length)];
  return out;
}

export function newReferralCode(): string {
  return `${randomFrom(ALPHABET_LOWER, 6)}-${randomFrom(ALPHABET_MIXED, 3)}`;
}

export async function ensureReferralCode(db: PlatformDB, clerkUserId: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const inserted = await db.executor.insertInto('growth_referral_codes')
      .values({ code: newReferralCode(), clerk_user_id: clerkUserId })
      .onConflict((oc) => oc.doNothing()).returning('code').executeTakeFirst();
    if (inserted) return inserted.code;
    const existing = await db.executor.selectFrom('growth_referral_codes').select('code')
      .where('clerk_user_id', '=', clerkUserId).executeTakeFirst();
    if (existing) return existing.code;
  }
  throw new Error('referral code allocation failed');
}

export async function attachReferral(db: PlatformDB, input: {
  refereeId: string; code: string; refereeEmailHmac: string | null; signedUpAt: Date; at: Date;
  emailHmacFor: (clerkUserId: string) => Promise<string | null>;
}): Promise<ReferralAttachResponse> {
  const owner = await db.executor.selectFrom('growth_referral_codes').select('clerk_user_id')
    .where('code', '=', input.code).executeTakeFirst();
  if (!owner || owner.clerk_user_id === input.refereeId) return { state: 'rejected' };
  if (input.at.getTime() - input.signedUpAt.getTime() > REFERRAL_ATTACH_WINDOW_MS) return { state: 'rejected' };
  // Same inbox on both sides (dot and +tag variants collide): not a new friend.
  const referrerHmac = await input.emailHmacFor(owner.clerk_user_id);
  if (input.refereeEmailHmac && referrerHmac && referrerHmac === input.refereeEmailHmac) return { state: 'rejected' };
  const inserted = await db.executor.insertInto('growth_referrals').values({
    referee_clerk_user_id: input.refereeId, code: input.code, referrer_clerk_user_id: owner.clerk_user_id,
    signed_up_at: input.signedUpAt.toISOString(), computer_ready_at: null, activated_at: null, reject_reason: null,
  }).onConflict((oc) => oc.column('referee_clerk_user_id').doNothing()).returning('code').executeTakeFirst();
  return { state: inserted ? 'attached' : 'already_attached' };
}

type Identity = { ownerId: string; machineId: string; runtimeSlot: string };

async function runningIdentity(db: PlatformDB, clerkUserId: string): Promise<Identity | null> {
  const machine = await db.executor.selectFrom('user_machines').select(['machine_id', 'runtime_slot'])
    .where('clerk_user_id', '=', clerkUserId).where('status', '=', 'running').where('deleted_at', 'is', null)
    .orderBy('runtime_slot').limit(1).executeTakeFirst();
  return machine ? { ownerId: clerkUserId, machineId: machine.machine_id, runtimeSlot: machine.runtime_slot } : null;
}

async function referrerEarnedThisMonth(db: PlatformDB, referrerId: string, at: Date): Promise<number> {
  const monthStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString();
  const row = await db.executor.selectFrom('ai_funded_promotion_claims')
    .select(sql<string>`COALESCE(SUM(amount_microusd), 0)`.as('earned'))
    .where('campaign_id', '=', REFERRAL_CAMPAIGN_ID).where('clerk_user_id', '=', referrerId)
    .where('reason_key', 'like', 'referrer_%')
    .where(sql<boolean>`claimed_at >= ${monthStart}::timestamptz`)
    .executeTakeFirstOrThrow();
  return Number(row.earned);
}

export type RewardOutcome = 'granted' | 'rejected' | 'waiting';

/**
 * One pass over a referral's pending rewards. The friend's credit needs their
 * computer running; the referrer's needs the friend activated and a running
 * computer of the referrer's. Each runs in its own transaction.
 */
export async function settleReferralRewards(db: PlatformDB, input: {
  refereeId: string; at: Date; grant: CampaignLedgerGrant; activated: boolean;
}): Promise<{ friend: RewardOutcome; referrer: RewardOutcome }> {
  const referral = await db.executor.selectFrom('growth_referrals').selectAll()
    .where('referee_clerk_user_id', '=', input.refereeId).executeTakeFirst();
  if (!referral) return { friend: 'rejected', referrer: 'rejected' };
  const result: { friend: RewardOutcome; referrer: RewardOutcome } = {
    friend: referral.friend_reward_state === 'pending' ? 'waiting' : referral.friend_reward_state as RewardOutcome,
    referrer: referral.referrer_reward_state === 'pending' ? 'waiting' : referral.referrer_reward_state as RewardOutcome,
  };
  const atIso = input.at.toISOString();

  if (referral.friend_reward_state === 'pending') {
    const friend = await runningIdentity(db, input.refereeId);
    if (friend) {
      const claim = await db.transaction((trx) => claimCampaignInTransaction(trx, {
        campaignId: REFERRAL_CAMPAIGN_ID, identity: friend, reasonKey: `friend_${input.refereeId.slice(0, 150)}`, at: input.at, grant: input.grant,
      }));
      result.friend = claim.kind === 'claimed' || claim.kind === 'already_claimed' ? 'granted' : 'rejected';
      await db.executor.updateTable('growth_referrals').set({
        friend_reward_state: result.friend, computer_ready_at: referral.computer_ready_at ?? atIso,
        ...(result.friend === 'rejected' ? { reject_reason: `friend_${claim.kind}` } : {}),
      }).where('referee_clerk_user_id', '=', input.refereeId).where('friend_reward_state', '=', 'pending').execute();
    }
  }

  if (referral.referrer_reward_state === 'pending' && (input.activated || referral.activated_at)) {
    if (!referral.activated_at) {
      await db.executor.updateTable('growth_referrals').set({ activated_at: atIso })
        .where('referee_clerk_user_id', '=', input.refereeId).where('activated_at', 'is', null).execute();
    }
    const referrer = await runningIdentity(db, referral.referrer_clerk_user_id);
    if (referrer) {
      let capped = false;
      const claim = await db.transaction(async (trx) => {
        // The cap is read under the referrer's locks (program lock order:
        // account deletion, then the funded owner lock), so concurrent rewards
        // for one referrer cannot both pass it.
        await withAccountDeletionOwnerLock(trx, referrer.ownerId, async () => undefined);
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`funded-ai-owner:${referrer.ownerId}`}, 0))`.execute(trx.executor);
        capped = await referrerEarnedThisMonth(trx, referral.referrer_clerk_user_id, input.at) >= REFERRAL_MONTHLY_CAP_MICROUSD;
        if (capped) return null;
        return claimCampaignInTransaction(trx, {
          campaignId: REFERRAL_CAMPAIGN_ID, identity: referrer, reasonKey: `referrer_${input.refereeId.slice(0, 150)}`, at: input.at, grant: input.grant,
        });
      });
      result.referrer = claim && (claim.kind === 'claimed' || claim.kind === 'already_claimed') ? 'granted' : 'rejected';
      await db.executor.updateTable('growth_referrals').set({
        referrer_reward_state: result.referrer,
        ...(result.referrer === 'rejected' ? { reject_reason: capped ? 'referrer_monthly_cap' : `referrer_${claim?.kind ?? 'unknown'}` } : {}),
      }).where('referee_clerk_user_id', '=', input.refereeId).where('referrer_reward_state', '=', 'pending').execute();
    }
  }
  return result;
}

export async function readReferralProgress(db: PlatformDB, clerkUserId: string): Promise<Pick<ReferralSummary, 'invited' | 'joined' | 'earnedMicrousd'>> {
  const counts = await db.executor.selectFrom('growth_referrals')
    .select([
      sql<string>`count(*)`.as('invited'),
      sql<string>`count(*) FILTER (WHERE computer_ready_at IS NOT NULL)`.as('joined'),
    ])
    .where('referrer_clerk_user_id', '=', clerkUserId).executeTakeFirstOrThrow();
  const earned = await db.executor.selectFrom('ai_funded_promotion_claims')
    .select(sql<string>`COALESCE(SUM(amount_microusd), 0)`.as('earned'))
    .where('campaign_id', '=', REFERRAL_CAMPAIGN_ID).where('clerk_user_id', '=', clerkUserId)
    .where('reason_key', 'like', 'referrer_%').executeTakeFirstOrThrow();
  return { invited: Number(counts.invited), joined: Number(counts.joined), earnedMicrousd: Number(earned.earned) };
}

export async function referralSummary(db: PlatformDB, input: { clerkUserId: string; linkOrigin: string; amounts: { friend: number; referrer: number } }): Promise<ReferralSummary> {
  const code = await ensureReferralCode(db, input.clerkUserId);
  const progress = await readReferralProgress(db, input.clerkUserId);
  return {
    code, link: `${input.linkOrigin}/r/${code}`, ...progress,
    friendMicrousd: input.amounts.friend, referrerMicrousd: input.amounts.referrer,
    monthlyCapMicrousd: REFERRAL_MONTHLY_CAP_MICROUSD,
  };
}
