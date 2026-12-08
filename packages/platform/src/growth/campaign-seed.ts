import {
  FIGMA_FREE_DAILY_CAP_MICROUSD,
  FIGMA_FREE_STARTER_MICROUSD,
  FREE_STARTER_CAMPAIGN_ID,
} from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { backfillCampaignFromLedger } from './campaign-claim.js';
import { createCampaign } from './campaign-repository.js';
import { getFreeAiPolicy, patchFreeAiPolicy } from './free-ai-policy.js';

/** Q1 (accepted): $5 starter × 1,000 claims (≈ ENG-701's $5k budget) and a $1.00 daily cap. */
export const FREE_STARTER_MAX_CLAIMS = 1_000;
export const REFERRAL_CAMPAIGN_ID = 'referral';

/**
 * Seeds the Figma free AI policy once, when `growth-starter-campaigns` is on.
 * Never overwrites an operator's choice: campaigns are insert-if-absent and
 * the policy is set only while it still has no starter campaign.
 */
export async function seedFigmaFreeAiPolicy(db: PlatformDB, at: Date): Promise<void> {
  await db.transaction(async (trx) => {
    await createCampaign(trx, {
      campaignId: FREE_STARTER_CAMPAIGN_ID, audience: 'free', amountMicrousd: FIGMA_FREE_STARTER_MICROUSD,
      budgetMicrousd: FIGMA_FREE_STARTER_MICROUSD * FREE_STARTER_MAX_CLAIMS, maxClaims: FREE_STARTER_MAX_CLAIMS,
      creditTtlDays: null, updatedBy: 'growth-seed', at,
    });
    await createCampaign(trx, {
      campaignId: REFERRAL_CAMPAIGN_ID, audience: 'referral', amountMicrousd: FIGMA_FREE_STARTER_MICROUSD,
      budgetMicrousd: 5_000_000_000, maxClaims: 1_000, creditTtlDays: null, updatedBy: 'growth-seed', at,
    });
    // Only the untouched policy (revision 1) is set up; an operator's saved
    // choice, including clearing the starter campaign, is never reversed.
    const policy = await getFreeAiPolicy(trx.executor);
    if (policy.revision === 1 && policy.starterCampaignId === null) {
      await patchFreeAiPolicy(trx, {
        baseRevision: 1, starterCampaignId: FREE_STARTER_CAMPAIGN_ID,
        dailyOwnerCapMicrousd: FIGMA_FREE_DAILY_CAP_MICROUSD, updatedBy: 'growth-seed', at,
      });
    } else if (policy.starterCampaignId && policy.starterCampaignId !== FREE_STARTER_CAMPAIGN_ID) {
      await backfillCampaignFromLedger(trx, policy.starterCampaignId);
    }
  });
}
