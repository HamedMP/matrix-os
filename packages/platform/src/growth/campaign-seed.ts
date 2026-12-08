import {
  FIGMA_FREE_DAILY_CAP_MICROUSD,
  FIGMA_FREE_STARTER_MICROUSD,
  FREE_STARTER_CAMPAIGN_ID,
} from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import type { AiFundedPromotionalGrantConfig } from '../ai-funded-policy-routes.js';
import { backfillCampaignFromLedger } from './campaign-claim.js';
import { createCampaign } from './campaign-repository.js';
import { getFreeAiPolicy, patchFreeAiPolicy } from './free-ai-policy.js';

/** Q1 (accepted): $5 starter × 1,000 claims (≈ ENG-701's $5k budget) and a $1.00 daily cap. */
export const FREE_STARTER_MAX_CLAIMS = 1_000;
export const REFERRAL_CAMPAIGN_ID = 'referral';

/**
 * Seeds the Figma free AI policy independently of the owner's rollout.
 * Never overwrites an operator's choice: campaigns are insert-if-absent and
 * the policy is set only while it still has no starter campaign.
 */
export async function seedFigmaFreeAiPolicy(db: PlatformDB, at: Date, legacy?: AiFundedPromotionalGrantConfig): Promise<void> {
  await db.transaction(async (trx) => {
    const starterId = legacy?.enabled ? legacy.campaignId : FREE_STARTER_CAMPAIGN_ID;
    const amountMicrousd = legacy?.enabled ? legacy.amountMicrousd : FIGMA_FREE_STARTER_MICROUSD;
    const starter = await createCampaign(trx, {
      campaignId: starterId, audience: 'free', amountMicrousd,
      budgetMicrousd: Math.min(amountMicrousd * FREE_STARTER_MAX_CLAIMS, Number.MAX_SAFE_INTEGER),
      maxClaims: FREE_STARTER_MAX_CLAIMS,
      ...(legacy?.enabled ? { validUntil: legacy.expiresAt, creditExpiresAt: legacy.expiresAt } : {}),
      creditTtlDays: null, updatedBy: 'growth-seed', at,
    });
    if (starterId !== REFERRAL_CAMPAIGN_ID) {
      await createCampaign(trx, {
        campaignId: REFERRAL_CAMPAIGN_ID, audience: 'referral', amountMicrousd: FIGMA_FREE_STARTER_MICROUSD,
        budgetMicrousd: 5_000_000_000, maxClaims: 1_000, creditTtlDays: null, updatedBy: 'growth-seed', at,
      });
    }
    // Only the untouched policy (revision 1) is set up; an operator's saved
    // choice, including clearing the starter campaign, is never reversed.
    const policy = await getFreeAiPolicy(trx.executor);
    if (policy.revision === 1 && policy.starterCampaignId === null && starter.audience === 'free') {
      await patchFreeAiPolicy(trx, {
        baseRevision: 1, starterCampaignId: starterId,
        dailyOwnerCapMicrousd: FIGMA_FREE_DAILY_CAP_MICROUSD, updatedBy: 'growth-seed', at,
      });
    } else if (policy.starterCampaignId) {
      await backfillCampaignFromLedger(trx, policy.starterCampaignId);
    }
  });
}
