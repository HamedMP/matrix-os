import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Campaign } from '@matrix-os/contracts/growth';
import type { PlatformDB } from '../db.js';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { AiFundedPolicyError } from '../ai-funded-policy-errors.js';
import { isFreeMetalRuntime } from '../free-tier/free-runtime.js';

/**
 * Campaign claims (spec 2793 R-CR-1, R-CR-2; ENG-275), in the caller's
 * transaction and in the program lock order (account-deletion owner lock →
 * funded owner lock → campaign row):
 *   1. both owner locks (re-entrant; the ledger grant takes them again),
 *   2. an existing claim for (campaign, owner, reason) answers `already_claimed`,
 *   3. the guarded counter update reserves the place: `state = 'active'`,
 *      inside the window, under the claim cap and the budget. Zero rows means
 *      refused and nothing was written,
 *   4. the ledger grant,
 *   5. the claim row; a concurrent winner makes it conflict, and the counter
 *      reservation is given back in the same transaction.
 * Nothing throws to signal a refusal, so it is safe inside an outer funding
 * transaction without savepoints. The table CHECKs refuse over-granting even
 * if a caller skips step 3.
 *
 * Ledger entry ids use the env campaign's scheme (`promotion:` +
 * sha256(campaign \0 owner)), so the seeded env campaign row is idempotent with
 * grants made before campaigns existed, and the owner-wide promotion handoff
 * between runtimes keeps working.
 */
export interface CampaignGrantInput {
  entryId: string;
  identity: { ownerId: string; machineId: string; runtimeSlot: string };
  kind: 'promotional_grant';
  amountMicrousd: number;
  sourceReference: string;
  expiresAt: string | null;
}

/** `grantCreditInTransaction` from the funded metering repository. */
export type CampaignLedgerGrant = (trx: PlatformDB, input: CampaignGrantInput, createdAt: string) => Promise<unknown>;

export type CampaignClaimResult =
  | { kind: 'claimed'; amountMicrousd: number; ledgerEntryId: string }
  | { kind: 'already_claimed'; ledgerEntryId: string }
  | { kind: 'exhausted' }
  | { kind: 'inactive' }
  | { kind: 'not_found' };

export function campaignLedgerEntryId(campaignId: string, ownerId: string, reasonKey = ''): string {
  const material = reasonKey ? `${campaignId}\0${ownerId}\0${reasonKey}` : `${campaignId}\0${ownerId}`;
  return `promotion:${createHash('sha256').update(material).digest('hex')}`;
}

function creditExpiry(at: Date, ttlDays: number | null): string | null {
  return ttlDays === null ? null : new Date(at.getTime() + ttlDays * 86_400_000).toISOString();
}

/** Serialize activation/backfill with claims before taking any campaign or policy row lock. */
export async function lockCampaignFundingPolicy(trx: PlatformDB): Promise<void> {
  await sql`SELECT 1 FROM ai_funded_global_policy WHERE policy_id = 'default' FOR UPDATE`.execute(trx.executor);
}

export async function claimCampaignInTransaction(
  trx: PlatformDB,
  input: {
    campaignId: string;
    identity: CampaignGrantInput['identity'];
    reasonKey?: string;
    requiredAudience?: Campaign['audience'];
    at: Date;
    grant: CampaignLedgerGrant;
  },
): Promise<CampaignClaimResult> {
  const reasonKey = input.reasonKey ?? '';
  const ownerId = input.identity.ownerId;
  const ledgerEntryId = campaignLedgerEntryId(input.campaignId, ownerId, reasonKey);
  const atIso = input.at.toISOString();
  await withAccountDeletionOwnerLock(trx, ownerId, async () => undefined);
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`funded-ai-owner:${ownerId}`}, 0))`.execute(trx.executor);
  // Program lock order for funded rows: the global policy row before the
  // campaign row, as free admission takes it, so a funding read and an
  // admission for two owners can never wait on each other.
  await lockCampaignFundingPolicy(trx);
  const campaign = await trx.executor.selectFrom('ai_funded_promotion_campaigns')
    .select(['state', 'valid_from', 'valid_until', 'credit_expires_at', 'audience', 'history_backfilled'])
    .where('campaign_id', '=', input.campaignId).executeTakeFirst();
  if (!campaign) return { kind: 'not_found' };
  if (!campaign.history_backfilled || (input.requiredAudience && campaign.audience !== input.requiredAudience)) {
    return { kind: 'inactive' };
  }
  const existing = await trx.executor.selectFrom('ai_funded_promotion_claims').select('ledger_entry_id')
    .where('campaign_id', '=', input.campaignId).where('clerk_user_id', '=', ownerId)
    .where('reason_key', '=', reasonKey).executeTakeFirst();
  if (existing) {
    // Replaying the original grant (same entry, amount and expiry) moves any
    // unallocated remainder to this runtime when the owner replaced their
    // computer; it never reserves another claim or mints credit.
    const stored = await trx.executor.selectFrom('ai_funded_credit_ledger').select(['amount_microusd', 'expires_at'])
      .where('entry_id', '=', existing.ledger_entry_id).executeTakeFirst();
    if (stored) {
      try {
        await input.grant(trx, {
          entryId: existing.ledger_entry_id, identity: input.identity, kind: 'promotional_grant',
          amountMicrousd: Number(stored.amount_microusd), sourceReference: input.campaignId, expiresAt: stored.expires_at,
        }, atIso);
      } catch (error: unknown) {
        // A runtime without funded access cannot take the remainder; the credit stays where it is.
        // The ledger refuses before writing, so the transaction is still usable.
        if (!(error instanceof AiFundedPolicyError && error.code === 'access_disabled')) throw error;
      }
    }
    return { kind: 'already_claimed', ledgerEntryId: existing.ledger_entry_id };
  }
  // Older operator edits could extend the claim window beyond the fixed award expiry.
  if (campaign.credit_expires_at !== null && new Date(campaign.credit_expires_at).getTime() <= input.at.getTime()) {
    return { kind: 'inactive' };
  }
  // Billing can change while a claim waits. Check the recipient under the owner
  // lock after replaying any historical receipt, before reserving new credit.
  if (campaign.audience === 'free' && !await isFreeMetalRuntime(trx.executor, input.identity.machineId)) {
    return { kind: 'inactive' };
  }
  let reserve = trx.executor.updateTable('ai_funded_promotion_campaigns').set({
    claimed_count: sql<number>`claimed_count + 1`,
    claimed_microusd: sql<number>`claimed_microusd + amount_microusd`,
  }).where('campaign_id', '=', input.campaignId)
    .where('state', '=', 'active')
    .where('history_backfilled', '=', true)
    .where(sql<boolean>`valid_from <= ${atIso}::timestamptz`)
    .where(sql<boolean>`(valid_until IS NULL OR valid_until > ${atIso}::timestamptz)`)
    .where(sql<boolean>`claimed_count < max_claims`)
    .where(sql<boolean>`claimed_microusd + amount_microusd <= budget_microusd`);
  if (input.requiredAudience) reserve = reserve.where('audience', '=', input.requiredAudience);
  const reserved = await reserve.returning(['amount_microusd', 'credit_ttl_days', 'credit_expires_at']).executeTakeFirst();
  if (!reserved) {
    const open = campaign.state === 'active' && Date.parse(campaign.valid_from) <= input.at.getTime()
      && (campaign.valid_until === null || Date.parse(campaign.valid_until) > input.at.getTime());
    return { kind: open ? 'exhausted' : 'inactive' };
  }
  const amountMicrousd = Number(reserved.amount_microusd);
  await input.grant(trx, {
    entryId: ledgerEntryId, identity: input.identity, kind: 'promotional_grant', amountMicrousd,
    sourceReference: input.campaignId, expiresAt: reserved.credit_expires_at
      ? new Date(reserved.credit_expires_at).toISOString() : creditExpiry(input.at, reserved.credit_ttl_days),
  }, atIso);
  const inserted = await trx.executor.insertInto('ai_funded_promotion_claims').values({
    campaign_id: input.campaignId, clerk_user_id: ownerId, reason_key: reasonKey, ledger_entry_id: ledgerEntryId,
    amount_microusd: amountMicrousd, claimed_at: atIso,
  }).onConflict((oc) => oc.doNothing())
    .returning('ledger_entry_id').executeTakeFirst();
  if (!inserted) {
    // A concurrent claim won; the ledger grant above was an idempotent replay.
    await trx.executor.updateTable('ai_funded_promotion_campaigns').set({
      claimed_count: sql<number>`claimed_count - 1`,
      claimed_microusd: sql<number>`claimed_microusd - ${amountMicrousd}`,
    }).where('campaign_id', '=', input.campaignId).execute();
    return { kind: 'already_claimed', ledgerEntryId };
  }
  return { kind: 'claimed', amountMicrousd, ledgerEntryId };
}

/** Standalone claim in its own transaction. */
export async function claimCampaign(
  db: PlatformDB,
  input: Parameters<typeof claimCampaignInTransaction>[1],
): Promise<CampaignClaimResult> {
  return db.transaction((trx) => claimCampaignInTransaction(trx, input));
}

async function insertHistoricalClaims(trx: PlatformDB, campaignId: string): Promise<{ count: number; total: string }> {
  const executor = trx.executor;
  for (let attempt = 1; ; attempt += 1) {
    await sql`SAVEPOINT campaign_backfill`.execute(executor);
    try {
      const { rows } = await sql<{ count: number; total: string }>`
        WITH added AS (
          INSERT INTO ai_funded_promotion_claims (campaign_id, clerk_user_id, reason_key, ledger_entry_id, amount_microusd, claimed_at)
          SELECT ${campaignId}, l.owner_id, '', l.entry_id, l.amount_microusd, l.created_at::timestamptz
          FROM ai_funded_credit_ledger l
          WHERE l.kind = 'promotional_grant' AND l.source_reference = ${campaignId} AND l.entry_id LIKE 'promotion:%'
            AND l.owner_id ~ '^user_[A-Za-z0-9_-]{1,150}$'
          ON CONFLICT DO NOTHING
          RETURNING amount_microusd
        )
        SELECT count(*)::int AS count, COALESCE(sum(amount_microusd), 0)::text AS total FROM added
      `.execute(executor);
      await sql`RELEASE SAVEPOINT campaign_backfill`.execute(executor);
      return rows[0]!;
    } catch (error: unknown) {
      // If erasure won, re-read only the surviving grants. The savepoint
      // keeps the caller's transaction and the campaign locks intact.
      if (attempt === 3 || !(error instanceof Error && 'code' in error && error.code === '23503'
        && 'constraint' in error && error.constraint === 'ai_funded_promotion_claims_ledger_entry_id_fkey')) throw error;
      await sql`ROLLBACK TO SAVEPOINT campaign_backfill`.execute(executor);
      await sql`RELEASE SAVEPOINT campaign_backfill`.execute(executor);
    }
  }
}

/**
 * R-CR-3 backfill: counts grants the env campaign already made, read from the
 * `promotion:` ledger entries whose source is that campaign, and records them
 * as claims so the counters start true. Idempotent. Never grants anything.
 */
export async function backfillCampaignFromLedger(db: PlatformDB, campaignId: string): Promise<number> {
  return db.transaction(async (trx) => {
    await lockCampaignFundingPolicy(trx);
    // Same lock order as live claims: the campaign row before any claim row.
    await sql`SELECT 1 FROM ai_funded_promotion_campaigns WHERE campaign_id = ${campaignId} FOR UPDATE`.execute(trx.executor);
    const { count, total } = await insertHistoricalClaims(trx, campaignId);
    // Budget and cap are raised to fit history, never refused: these grants already happened.
    await sql`
      UPDATE ai_funded_promotion_campaigns SET
        history_backfilled = true,
        claimed_count = claimed_count + ${count},
        claimed_microusd = claimed_microusd + ${total},
        max_claims = GREATEST(max_claims, claimed_count + ${count}),
        budget_microusd = GREATEST(budget_microusd, claimed_microusd + ${total}),
        revision = revision + ${count > 0 ? 1 : 0}
      WHERE campaign_id = ${campaignId} AND (NOT history_backfilled OR ${count} > 0)
    `.execute(trx.executor);
    return count;
  });
}
