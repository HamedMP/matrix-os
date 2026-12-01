import { randomUUID } from 'node:crypto';
import type { FreeUpgradeQuote, UpgradeStatus } from '@matrix-os/contracts';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import type { PlatformDB } from '../db.js';
import { FREE_RUNTIME_SLOT } from '../free-tier/free-entitlement.js';

export const FREE_UPGRADE_HOLD_LIFETIME_MS = 30 * 60_000;

function ownerHolds(db: PlatformDB, owner: string) {
  return db.executor.selectFrom('free_upgrades')
    .innerJoin('upgrade_holds', 'upgrade_holds.upgrade_id', 'free_upgrades.id')
    .where('free_upgrades.clerk_user_id', '=', owner)
    .where('free_upgrades.state', 'not in', ['abandoned', 'source_retired']);
}

export async function getFreeUpgradeStatus(db: PlatformDB, owner: string, now: Date): Promise<UpgradeStatus> {
  await db.ready;
  const latest = await db.executor.selectFrom('free_upgrades')
    .leftJoin('upgrade_holds', 'upgrade_holds.upgrade_id', 'free_upgrades.id')
    .where('free_upgrades.clerk_user_id', '=', owner)
    .orderBy('free_upgrades.created_at', 'desc')
    .select(['free_upgrades.quote', 'free_upgrades.state', 'free_upgrades.stripe_checkout', 'free_upgrades.stripe_payment',
      'free_upgrades.source_machine_id', 'free_upgrades.source_generation',
      'free_upgrades.failed_at', 'free_upgrades.activated_at', 'free_upgrades.rollback_requested_at', 'free_upgrades.rollback_failed_at', 'upgrade_holds.expires_at'])
    .executeTakeFirst();
  if (!latest) return { status: 'idle' };
  const { state, quote: { planSlug } } = latest;
  if (state === 'verified' || state === 'source_retired'
    || (state === 'switched' && latest.activated_at && (!latest.rollback_requested_at || latest.rollback_failed_at))) {
    const source = await activeFreeSource(db, owner);
    if (source && (source.machine_id !== latest.source_machine_id || source.generation !== latest.source_generation)) {
      return { status: 'idle' };
    }
    return { status: 'complete', planSlug };
  }
  if (state === 'abandoned') return latest.failed_at ? { status: 'failed', planSlug } : { status: 'idle' };
  if (state === 'held' && (!latest.expires_at || latest.expires_at <= now.toISOString())) return { status: 'idle' };
  if (state === 'held' || state === 'checkout_pending') {
    return { status: latest.stripe_checkout || latest.stripe_payment ? 'confirming_payment' : 'awaiting_payment', planSlug };
  }
  return { status: 'moving', planSlug };
}

async function releaseQuote(db: PlatformDB, quote: { id: string; generation: number }): Promise<void> {
  await db.executor.updateTable('free_upgrades')
    .set({ state: 'abandoned', generation: quote.generation + 1 })
    .where('id', '=', quote.id)
    .where('state', '=', 'held')
    .where('generation', '=', quote.generation)
    .returning('id')
    .executeTakeFirstOrThrow();
  await db.executor.deleteFrom('upgrade_holds').where('upgrade_id', '=', quote.id).execute();
}

function existingQuote(db: PlatformDB, owner: string) {
  return ownerHolds(db, owner)
    .select(['free_upgrades.id', 'free_upgrades.generation', 'free_upgrades.quote',
      'free_upgrades.state', 'upgrade_holds.expires_at'])
    .executeTakeFirst();
}

function matchQuote(
  existing: NonNullable<Awaited<ReturnType<typeof existingQuote>>>, requested: FreeUpgradeQuote['quote'],
): HoldResult {
  const sameSelection = existing.quote.planSlug === requested.planSlug && existing.quote.regionSlug === requested.regionSlug;
  if ((existing.state !== 'held' && existing.state !== 'checkout_pending') || !sameSelection) return { outcome: 'checkout_pending' };
  return { outcome: 'existing', hold: { upgradeId: existing.id, expiresAt: existing.expires_at, quote: existing.quote } };
}

type HoldResult =
  | { outcome: 'created' | 'existing'; hold: FreeUpgradeQuote }
  | { outcome: 'checkout_pending' | 'capacity_unavailable' };

export async function holdFreeUpgrade(
  db: PlatformDB,
  input: { owner: string; quote: FreeUpgradeQuote['quote']; priceId: string; now: Date },
  env: NodeJS.ProcessEnv,
): Promise<HoldResult> {
  const now = input.now.toISOString();
  return withAccountDeletionOwnerLock(db, input.owner, async (trx, admission) => {
    if (!admission.newWorkAllowed) return { outcome: 'capacity_unavailable' };
    const source = await activeFreeSource(trx, input.owner);
    if (!source) return { outcome: 'capacity_unavailable' };
    const existing = await existingQuote(trx, input.owner);
    if (existing) {
      const result = matchQuote(existing, input.quote);
      if (existing.state !== 'held' || (existing.expires_at > now && result.outcome === 'existing')) return result;
      await releaseQuote(trx, existing);
    }

    const settling = await trx.executor.selectFrom('billing_free_owner_compensations as compensation')
      .innerJoin('billing_checkout_attempts as attempt', 'attempt.id', 'compensation.checkout_attempt_id')
      .select('attempt.id').where('attempt.clerk_user_id', '=', input.owner)
      .where('compensation.status', 'not in', ['done', 'not_blocked']).executeTakeFirst();
    if (settling) return { outcome: 'checkout_pending' };
    const id = randomUUID();
    const inserted = await trx.executor.insertInto('free_upgrades').values({
      id,
      clerk_user_id: input.owner,
      source_machine_id: source.machine_id,
      source_generation: source.generation,
      quote: JSON.stringify(input.quote),
      stripe_price_id: input.priceId,
      state: 'held',
      generation: 1,
      created_at: now,
    }).onConflict((oc) => oc.doNothing()).returning('id').executeTakeFirst();

    if (inserted) {
      const expiresAt = new Date(input.now.getTime() + FREE_UPGRADE_HOLD_LIFETIME_MS).toISOString();
      await trx.executor.insertInto('upgrade_holds').values({ upgrade_id: id, expires_at: expiresAt }).execute();
      return { outcome: 'created', hold: { upgradeId: id, expiresAt, quote: input.quote } };
    }

    const winner = await existingQuote(trx, input.owner);
    if (!winner) throw new Error('free_upgrade_hold_conflict');
    return matchQuote(winner, input.quote);
  }, env);
}

export async function activeFreeSource(db: PlatformDB, owner: string) {
  return db.executor.selectFrom('user_machines')
    .innerJoin('billing_entitlements', 'billing_entitlements.clerk_user_id', 'user_machines.clerk_user_id')
    .select(['user_machines.machine_id', 'user_machines.generation'])
    .where('user_machines.clerk_user_id', '=', owner)
    .where('user_machines.runtime_slot', '=', FREE_RUNTIME_SLOT)
    .where('user_machines.substrate', '=', 'metal')
    .where('user_machines.activation_state', '=', 'authorized')
    .where('user_machines.status', 'in', ['running', 'suspended', 'waking'])
    .where('user_machines.deleted_at', 'is', null)
    .where('billing_entitlements.source', '=', 'free')
    .where('billing_entitlements.status', '=', 'active')
    .executeTakeFirst();
}
