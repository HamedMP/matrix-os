import { sql } from 'kysely';
import type { FreeAiPolicy } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { AiFundedPolicyError } from '../ai-funded-policy-errors.js';
import type { GrowthGates } from './flags.js';
import {
  backfillCampaignFromLedger, claimCampaignInTransaction, lockCampaignFundingPolicy,
  type CampaignClaimResult, type CampaignGrantInput, type CampaignLedgerGrant,
} from './campaign-claim.js';

/**
 * The free AI policy (spec 2793 R-CR-4, Figma 81.4/81.8). A singleton row:
 * a per-owner daily cap on promotional credit and the starter campaign free
 * owners claim once. A null cap and no starter campaign keep today's
 * behaviour (the $5 daily allowance), so the row ships inert until Q1 is
 * switched on.
 */

type Executor = PlatformDB['executor'];

/**
 * The live switch for the policy (growth umbrella + `growth-starter-campaigns`),
 * registered by the growth composition. Unset means off (fail closed): the
 * saved policy then changes nothing and today's daily allowance applies.
 */
type PolicyGate = Pick<GrowthGates, 'enabled'>;
let policyGate: PolicyGate | null = null;

export function setFreeAiPolicyGate(gate: PolicyGate | null): void {
  policyGate = gate;
}

async function policyLive(ownerId: string, gate: PolicyGate | null): Promise<boolean> {
  if (!gate) return false;
  try {
    return await gate.enabled('starterCampaigns', ownerId);
  } catch (error: unknown) {
    console.warn('[growth] free AI policy gate failed', error instanceof Error ? error.name : 'unknown');
    return false;
  }
}

/** The saved policy as it applies right now: an off switch reads as the inert policy. */
export async function getLiveFreeAiPolicy(executor: Executor, ownerId: string, gate = policyGate): Promise<FreeAiPolicy> {
  const policy = await getFreeAiPolicy(executor);
  return await policyLive(ownerId, gate) ? policy : { ...policy, dailyOwnerCapMicrousd: null, starterCampaignId: null };
}

export async function getFreeAiPolicy(executor: Executor): Promise<FreeAiPolicy> {
  const row = await executor.selectFrom('growth_free_ai_policy')
    .select(['daily_owner_cap_microusd', 'starter_campaign_id', 'revision'])
    .where('policy_id', '=', 'default').executeTakeFirst();
  if (!row) return { dailyOwnerCapMicrousd: null, starterCampaignId: null, revision: 1 };
  return {
    dailyOwnerCapMicrousd: row.daily_owner_cap_microusd === null ? null : Number(row.daily_owner_cap_microusd),
    starterCampaignId: row.starter_campaign_id,
    revision: Number(row.revision),
  };
}

export async function patchFreeAiPolicy(db: PlatformDB, input: {
  baseRevision: number; dailyOwnerCapMicrousd?: number | null; starterCampaignId?: string | null; updatedBy: string; at: Date;
}): Promise<FreeAiPolicy | null> {
  return db.transaction(async (trx) => {
    await lockCampaignFundingPolicy(trx);
    let update = trx.executor.updateTable('growth_free_ai_policy').set({
      ...(input.dailyOwnerCapMicrousd === undefined ? {} : { daily_owner_cap_microusd: input.dailyOwnerCapMicrousd }),
      ...(input.starterCampaignId === undefined ? {} : { starter_campaign_id: input.starterCampaignId }),
      revision: sql<number>`revision + 1`, updated_by: input.updatedBy, updated_at: input.at.toISOString(),
    }).where('policy_id', '=', 'default').where('revision', '=', input.baseRevision);
    const campaignId = input.starterCampaignId;
    if (campaignId) {
      update = update.where((eb) => eb.exists(trx.executor.selectFrom('ai_funded_promotion_campaigns')
        .select('campaign_id').where('campaign_id', '=', campaignId).where('audience', '=', 'free')));
    }
    if (!await update.returning('revision').executeTakeFirst()) return null;
    if (campaignId) await backfillCampaignFromLedger(trx, campaignId);
    return getFreeAiPolicy(trx.executor);
  });
}

export function utcDayStartIso(at: Date): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())).toISOString();
}

export function nextUtcMidnight(at: Date): { at: string; afterSeconds: number } {
  const next = new Date(Date.parse(utcDayStartIso(at)) + 86_400_000);
  return { at: next.toISOString(), afterSeconds: Math.max(1, Math.ceil((next.getTime() - at.getTime()) / 1000)) };
}

/**
 * An upper bound on the owner's promotional spend in the current UTC day,
 * across every runtime: the promotional part of each funded reservation
 * created today, reduced to its actual cost once settled or released, and
 * zero for one that expired before it started.
 */
export async function readOwnerPromotionalSpendToday(executor: Executor, ownerId: string, at: Date): Promise<number> {
  const result = await sql<{ spent: string | null }>`
    SELECT COALESCE(SUM(CASE
      WHEN r.status = 'released' THEN LEAST(r.promotional_reserved_microusd, COALESCE(r.actual_microusd, 0))
      WHEN r.status = 'settled' THEN LEAST(r.promotional_reserved_microusd, COALESCE(r.actual_microusd, r.reserved_microusd))
      -- Expired before it started: nothing ran, its hold was returned. Started ones keep the hold (usage unknown).
      WHEN r.status = 'expired' AND r.started_at IS NULL THEN 0
      ELSE r.promotional_reserved_microusd
    END), 0) AS spent
    FROM ai_funded_usage_reservations r
    WHERE r.owner_id = ${ownerId} AND r.free_funded AND r.created_at >= ${utcDayStartIso(at)}
  `.execute(executor);
  return Number(result.rows[0]?.spent ?? 0);
}

/**
 * R-CR-4, called once from free reservation admission while it holds the
 * funded owner lock (so an owner's reservations are serialised here). Only
 * promotional credit is capped; an owner holding purchased add-on credit has
 * no cap ("Add $10 of credit · Lifts today's cap"); own keys never reach this
 * path. The reservation that would cross the cap is refused until the next
 * UTC midnight. A null cap is a no-op.
 */
export async function enforceFreeOwnerDailyCap(executor: Executor, input: {
  ownerId: string; promotionalMicrousd: number; addonBalanceMicrousd: number; at: Date; dailyOwnerCapMicrousd: number | null;
}): Promise<void> {
  if (input.promotionalMicrousd <= 0 || input.addonBalanceMicrousd > 0) return;
  const { dailyOwnerCapMicrousd: cap } = input;
  if (cap === null) return;
  const spent = await readOwnerPromotionalSpendToday(executor, input.ownerId, input.at);
  if (spent + input.promotionalMicrousd > cap) {
    throw new AiFundedPolicyError('daily_limit', undefined, nextUtcMidnight(input.at));
  }
}

/**
 * Free starter credit (Figma 81.2/81.4: "$5 of starter AI credit"): claimed
 * once per owner from the policy's starter campaign, inside the funding read
 * or admission transaction that would otherwise grant the daily allowance.
 * Returns null when no starter campaign is configured (today's behaviour).
 */
export async function claimFreeStarterIfConfigured(
  trx: PlatformDB,
  input: { identity: CampaignGrantInput['identity']; at: Date; grant: CampaignLedgerGrant; starterCampaignId: string | null },
): Promise<CampaignClaimResult | null> {
  const { starterCampaignId, ...claim } = input;
  if (!starterCampaignId) return null;
  // Refusals (exhausted/inactive) are results, not rollbacks: the caller's
  // funding read still succeeds when the starter budget is used up.
  return claimCampaignInTransaction(trx, { campaignId: starterCampaignId, requiredAudience: 'free', ...claim });
}
