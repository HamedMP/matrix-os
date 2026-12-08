import type { HoldView } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { IDLE_SLEEP_AFTER_MS } from '../substrates/metal-sleeper.js';
import { getCampaign } from './campaign-repository.js';
import type { GrowthGates } from './flags.js';
import { getFreeAiPolicy } from './free-ai-policy.js';

/** Shared projection for the claim link and the in-app hold. */
export async function projectHoldView(input: {
  db: PlatformDB;
  gates: GrowthGates;
  clerkUserId: string;
  hold: Pick<HoldView, 'state' | 'expiresAt'>;
  region: HoldView['region'];
  at: Date;
  sleepAfterMinutes?: number;
}): Promise<HoldView> {
  const { db, gates, clerkUserId, hold, region, at } = input;
  const serverNow = at.toISOString();
  const view: HoldView = {
    region, state: hold.state, expiresAt: hold.expiresAt, serverNow,
    sleepAfterMinutes: input.sleepAfterMinutes ?? IDLE_SLEEP_AFTER_MS / 60_000,
  };
  if (!await gates.enabled('starterCampaigns', clerkUserId)) return view;
  const { starterCampaignId } = await getFreeAiPolicy(db.executor);
  if (!starterCampaignId) return view;
  const campaign = await getCampaign(db, starterCampaignId);
  if (campaign?.audience === 'free' && campaign.state === 'active'
    && campaign.validFrom <= serverNow && (!campaign.validUntil || campaign.validUntil > serverNow)
    && campaign.claimedCount < campaign.maxClaims
    && campaign.claimedMicrousd + campaign.amountMicrousd <= campaign.budgetMicrousd) {
    view.starterCreditMicrousd = campaign.amountMicrousd;
  }
  return view;
}
