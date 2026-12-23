import { sql } from 'kysely';
import type { PlatformDB } from '../db.js';
import { logEvent } from '../structured-log.js';

/**
 * Apple refunds and refund reversals of credit packs (spec 2796). They follow
 * the Stripe credit refund (`reverseClaimCredit`) and won dispute
 * (`settleWonDisputeCredit`): take back only what is still unspent and not
 * held, record the rest as debt that freezes funded AI, and give it back when
 * Apple reverses the refund. Each refund is one ledger entry keyed by the
 * transaction and Apple's revocation date, so a repeated notification changes
 * nothing and a second refund later is still taken. The caller holds the owner's
 * App Store lock; the balance row is locked here.
 */

export const appStoreCreditEntryId = (transactionId: string) => `appstore:${transactionId}`;

interface CreditGrant {
  owner_id: string;
  machine_id: string;
  runtime_slot: string;
  amount_microusd: number;
}

async function grantOf(trx: PlatformDB, transactionId: string): Promise<CreditGrant | undefined> {
  const grant = await trx.executor.selectFrom('ai_funded_credit_ledger')
    .select(['owner_id', 'machine_id', 'runtime_slot', 'amount_microusd'])
    .where('entry_id', '=', appStoreCreditEntryId(transactionId)).executeTakeFirst();
  return grant ? { ...grant, amount_microusd: Number(grant.amount_microusd) } : undefined;
}

/** True once the pack's credit was granted; the entry ID keeps the grant to one. */
export async function hasAppStoreCreditGrant(trx: PlatformDB, transactionId: string): Promise<boolean> {
  return Boolean(await grantOf(trx, transactionId));
}

async function lockedTransaction(trx: PlatformDB, transactionId: string) {
  return trx.executor.selectFrom('app_store_transactions')
    .select(['transaction_id', 'revocation_date', 'credit_reversed_microusd', 'credit_reversal_debt_microusd'])
    .where('transaction_id', '=', transactionId).where('kind', '=', 'credit').forUpdate().executeTakeFirst();
}

/** Apple refunded a credit pack: take back the unspent part; the spent part becomes debt. */
export async function reverseAppStoreCredit(trx: PlatformDB, input: {
  transactionId: string;
  revokedAt: Date;
  now: Date;
}): Promise<void> {
  const at = input.now.toISOString();
  const transaction = await lockedTransaction(trx, input.transactionId);
  if (!transaction) return;
  await trx.executor.updateTable('app_store_transactions')
    .set({ revocation_date: input.revokedAt, outcome: 'revoked', updated_at: input.now })
    .where('transaction_id', '=', input.transactionId).execute();
  if (Number(transaction.credit_reversed_microusd) > 0) return;
  const grant = await grantOf(trx, input.transactionId);
  if (!grant) return;
  const balance = await trx.executor.selectFrom('ai_funded_runtime_balances')
    .select(['credit_balance_microusd', 'addon_balance_microusd', 'reserved_microusd'])
    .where('machine_id', '=', grant.machine_id).forUpdate().executeTakeFirst();
  const removable = balance ? Math.min(
    grant.amount_microusd, Number(balance.addon_balance_microusd),
    Math.max(0, Number(balance.credit_balance_microusd) - Number(balance.reserved_microusd)),
  ) : 0;
  const debt = grant.amount_microusd - removable;
  if (removable > 0) {
    const inserted = await trx.executor.insertInto('ai_funded_credit_ledger').values({
      entry_id: `appstore-reversal:${input.transactionId}:${input.revokedAt.getTime()}`, owner_id: grant.owner_id,
      machine_id: grant.machine_id, runtime_slot: grant.runtime_slot, kind: 'addon_reversal',
      amount_microusd: -removable, source_reference: input.transactionId, reservation_id: null,
      period_start: null, expires_at: null, created_at: at,
    }).onConflict((conflict) => conflict.column('entry_id').doNothing())
      .returning('entry_id').executeTakeFirst();
    if (inserted) {
      await trx.executor.updateTable('ai_funded_runtime_balances').set({
        credit_balance_microusd: sql<number>`credit_balance_microusd - ${removable}`,
        addon_balance_microusd: sql<number>`addon_balance_microusd - ${removable}`,
        updated_at: at,
      }).where('machine_id', '=', grant.machine_id).execute();
    }
  }
  await trx.executor.insertInto('ai_funded_credit_restrictions').values({
    machine_id: grant.machine_id, owner_id: grant.owner_id, runtime_slot: grant.runtime_slot,
    debt_microusd: debt, frozen: debt > 0, updated_at: at,
  }).onConflict((conflict) => conflict.column('machine_id').doUpdateSet({
    debt_microusd: sql<number>`ai_funded_credit_restrictions.debt_microusd + ${debt}`,
    frozen: sql<boolean>`ai_funded_credit_restrictions.frozen OR ${debt > 0}`,
    updated_at: at,
  })).execute();
  await trx.executor.updateTable('app_store_transactions').set({
    credit_reversed_microusd: grant.amount_microusd, credit_reversal_debt_microusd: debt, updated_at: input.now,
  }).where('transaction_id', '=', input.transactionId).execute();
  if (debt > 0) logEvent('WARNING', 'app_store.credit_refund_debt', { clerkUserId: grant.owner_id, debtMicrousd: debt });
}

/** Apple reversed a refund: give back what was taken, and clear the debt it recorded. */
export async function restoreAppStoreCredit(trx: PlatformDB, input: { transactionId: string; now: Date }): Promise<void> {
  const at = input.now.toISOString();
  const transaction = await lockedTransaction(trx, input.transactionId);
  if (!transaction) return;
  await trx.executor.updateTable('app_store_transactions')
    .set({ revocation_date: null, outcome: 'credited', credit_reversed_microusd: 0, credit_reversal_debt_microusd: 0, updated_at: input.now })
    .where('transaction_id', '=', input.transactionId).execute();
  const reversed = Number(transaction.credit_reversed_microusd);
  if (reversed <= 0) return;
  const grant = await grantOf(trx, input.transactionId);
  if (!grant) return;
  const clearedDebt = Number(transaction.credit_reversal_debt_microusd);
  const restore = reversed - clearedDebt;
  if (restore > 0) {
    const inserted = await trx.executor.insertInto('ai_funded_credit_ledger').values({
      entry_id: `appstore-restore:${input.transactionId}:${transaction.revocation_date?.getTime() ?? 0}`, owner_id: grant.owner_id, machine_id: grant.machine_id,
      runtime_slot: grant.runtime_slot, kind: 'addon_grant', amount_microusd: restore,
      source_reference: input.transactionId, reservation_id: null, period_start: null, expires_at: null, created_at: at,
    }).onConflict((conflict) => conflict.column('entry_id').doNothing())
      .returning('entry_id').executeTakeFirst();
    if (inserted) {
      const restored = await trx.executor.updateTable('ai_funded_runtime_balances').set({
        credit_balance_microusd: sql<number>`credit_balance_microusd + ${restore}`,
        addon_balance_microusd: sql<number>`addon_balance_microusd + ${restore}`,
        updated_at: at,
      }).where('machine_id', '=', grant.machine_id)
        .where(sql<boolean>`credit_balance_microusd <= ${Number.MAX_SAFE_INTEGER - restore}`)
        .where(sql<boolean>`addon_balance_microusd <= ${Number.MAX_SAFE_INTEGER - restore}`)
        .returning('machine_id').executeTakeFirst();
      if (!restored) throw new Error('app_store_credit_restore_out_of_bounds');
    }
  }
  await trx.executor.updateTable('ai_funded_credit_restrictions').set({
    debt_microusd: sql<number>`GREATEST(0, debt_microusd - ${clearedDebt})`,
    frozen: sql<boolean>`
      GREATEST(0, debt_microusd - ${clearedDebt}) > 0
      OR EXISTS (
        SELECT 1 FROM ai_credit_checkout_claims adverse
        WHERE adverse.machine_id = ${grant.machine_id}
          AND adverse.dispute_status IN ('open', 'lost')
      )
    `,
    updated_at: at,
  }).where('machine_id', '=', grant.machine_id).execute();
}
