import { sql } from 'kysely';
import type { Campaign, CampaignCreate, CampaignPatch } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { backfillCampaignFromLedger, campaignWindowOpen, lockCampaignFundingPolicy } from './campaign-claim.js';

/** Promotion campaign rows (spec 2793 §6, R-CR-1). Writes are revision-checked in the statement. */

type Row = {
  campaign_id: string; audience: Campaign['audience']; amount_microusd: string; budget_microusd: string;
  max_claims: number; claimed_count: number; claimed_microusd: string; state: Campaign['state'];
  valid_from: string; valid_until: string | null; credit_ttl_days: number | null; revision: number;
};

function iso(value: string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

export function toCampaign(row: Row): Campaign {
  return {
    campaignId: row.campaign_id, audience: row.audience, amountMicrousd: Number(row.amount_microusd),
    budgetMicrousd: Number(row.budget_microusd), maxClaims: Number(row.max_claims), claimedCount: Number(row.claimed_count),
    claimedMicrousd: Number(row.claimed_microusd), state: row.state, validFrom: iso(row.valid_from)!,
    validUntil: iso(row.valid_until), creditTtlDays: row.credit_ttl_days, revision: Number(row.revision),
  };
}

function readCampaignRow(db: PlatformDB, campaignId: string) {
  return db.executor.selectFrom('ai_funded_promotion_campaigns').selectAll()
    .where('campaign_id', '=', campaignId);
}

export async function getCampaign(db: PlatformDB, campaignId: string, claimAt?: Date): Promise<Campaign | null> {
  let query = readCampaignRow(db, campaignId);
  if (claimAt) query = query.where(campaignWindowOpen(claimAt.toISOString()));
  const row = await query.executeTakeFirst();
  return row ? toCampaign(row) : null;
}

export async function listCampaigns(db: PlatformDB): Promise<Campaign[]> {
  const rows = await db.executor.selectFrom('ai_funded_promotion_campaigns').selectAll()
    .orderBy('campaign_id').limit(200).execute();
  return rows.map(toCampaign);
}

/** Creates a campaign once; an existing id is left untouched and returned. */
export async function createCampaign(db: PlatformDB, input: CampaignCreate & {
  updatedBy: string; at: Date; creditExpiresAt?: string;
}): Promise<Campaign> {
  const at = input.at.toISOString();
  return db.transaction(async (trx) => {
    await lockCampaignFundingPolicy(trx);
    await trx.executor.insertInto('ai_funded_promotion_campaigns').values({
      campaign_id: input.campaignId, audience: input.audience, amount_microusd: input.amountMicrousd,
      budget_microusd: input.budgetMicrousd, max_claims: input.maxClaims, valid_from: input.validFrom ?? at,
      valid_until: input.validUntil ?? null, credit_ttl_days: input.creditTtlDays ?? null,
      credit_expires_at: input.creditExpiresAt ?? null,
      updated_by: input.updatedBy, created_at: at, updated_at: at,
    }).onConflict((oc) => oc.column('campaign_id').doNothing()).execute();
    const stored = await trx.executor.selectFrom('ai_funded_promotion_campaigns').selectAll()
      .where('campaign_id', '=', input.campaignId).executeTakeFirstOrThrow();
    if (stored.history_backfilled) return toCampaign(stored);
    await backfillCampaignFromLedger(trx, input.campaignId);
    return (await getCampaign(trx, input.campaignId))!;
  });
}

export type PatchResult = { kind: 'ok'; campaign: Campaign } | { kind: 'conflict'; current: Campaign } | { kind: 'not_found' } | { kind: 'invalid' };

/**
 * A stale revision returns the current row (409 keeps the editor's values).
 * Lowering the budget or claim cap below what is claimed is refused by the
 * table CHECKs and reported as invalid.
 */
export async function patchCampaign(db: PlatformDB, input: { campaignId: string; patch: CampaignPatch; updatedBy: string; at: Date }): Promise<PatchResult> {
  const { patch } = input;
  try {
    return await db.transaction(async (trx) => {
      await lockCampaignFundingPolicy(trx);
      const rowBeforeEdit = await readCampaignRow(trx, input.campaignId)
        .select(sql<boolean | null>`COALESCE(${patch.validUntil ?? null}::timestamptz, 'infinity') > credit_expires_at`
          .as('exceeds_award_expiry')).executeTakeFirst();
      if (!rowBeforeEdit) return { kind: 'not_found' };
      let revision = rowBeforeEdit.revision;
      if (revision !== patch.baseRevision) return { kind: 'conflict', current: toCampaign(rowBeforeEdit) };
      if (patch.validUntil !== undefined && rowBeforeEdit.exceeds_award_expiry) {
        return { kind: 'invalid' };
      }
      if (patch.state === 'active') {
        await backfillCampaignFromLedger(trx, input.campaignId);
        revision = (await getCampaign(trx, input.campaignId))!.revision;
      }
      const row = await trx.executor.updateTable('ai_funded_promotion_campaigns').set({
        ...(patch.state === undefined ? {} : { state: patch.state }),
        ...(patch.budgetMicrousd === undefined ? {} : { budget_microusd: patch.budgetMicrousd }),
        ...(patch.maxClaims === undefined ? {} : { max_claims: patch.maxClaims }),
        ...(patch.validUntil === undefined ? {} : { valid_until: patch.validUntil }),
        revision: sql<number>`revision + 1`, updated_by: input.updatedBy, updated_at: input.at.toISOString(),
      }).where('campaign_id', '=', input.campaignId).where('revision', '=', revision)
        .returningAll().executeTakeFirstOrThrow();
      return { kind: 'ok', campaign: toCampaign(row) };
    });
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === '23514') return { kind: 'invalid' };
    throw error;
  }
}
