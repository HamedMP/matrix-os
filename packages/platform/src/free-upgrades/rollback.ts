import { FREE_UPGRADE_READ_ONLY_MS, FREE_UPGRADE_WATCH_MS } from '@matrix-os/contracts/free-upgrade-transfer';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Selectable } from 'kysely';
import { z } from 'zod/v4';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { hasVerifiedClerkBrowserSession, type ClerkAuth } from '../clerk-auth.js';
import { upsertBillingEntitlement, type PlatformDB } from '../db.js';
import { buildFreeEntitlement } from '../free-tier/free-entitlement.js';
import { enqueueCheckoutCompensation, retireFreeOwnerCheckoutAttempt } from '../free-tier/free-owner-compensation.js';
import { timingSafeTokenEquals } from '../platform-token.js';
import { cleanupExpiredPrebillingCheckout } from '../prebilling-provisioning-store.js';
import { transferFreeUpgradeFunding } from './cutover.js';
import type { FreeUpgradesTable } from './schema.js';
import { FREE_UPGRADE_SOURCE_SLOT, FREE_UPGRADE_TARGET_SLOT } from './slots.js';

export function createFreeUpgradeRollbackRoutes(options: {
  db: PlatformDB;
  clerkAuth?: ClerkAuth;
  platformSecret: string;
  env: NodeJS.ProcessEnv;
}) {
  const { db, clerkAuth, platformSecret, env } = options;
  const operators = (env.FREE_UPGRADE_OPERATOR_USER_IDS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  const app = new Hono();
  app.post('/:id/rollback', bodyLimit({ maxSize: 1024 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) return c.json({ code: 'invalid_upgrade' }, 400);
    if (!platformSecret || !clerkAuth || operators.length === 0) return c.json({ code: 'unavailable' }, 503);
    const authorization = c.req.header('authorization');
    if (!authorization?.startsWith('Bearer ') || !timingSafeTokenEquals(authorization.slice(7), platformSecret)) {
      return c.json({ code: 'unauthorized' }, 401);
    }
    const token = c.req.header('x-matrix-operator-session');
    if (!token || token.length > 8192) return c.json({ code: 'unauthorized' }, 401);
    const verified = await clerkAuth.verify(token);
    const operator = verified.userId;
    if (!operator || !hasVerifiedClerkBrowserSession(verified, operator) || !operators.includes(operator)) {
      return c.json({ code: 'forbidden' }, 403);
    }
    try {
      const existing = await db.executor.selectFrom('free_upgrades').select('clerk_user_id').where('id', '=', id.data).executeTakeFirst();
      if (!existing) return c.json({ code: 'invalid_upgrade' }, 404);
      const accepted = await withAccountDeletionOwnerLock(db, existing.clerk_user_id, async (trx, admission) => {
        if (!admission.newWorkAllowed) return false;
        const row = await trx.executor.selectFrom('free_upgrades').selectAll().where('id', '=', id.data).forUpdate().executeTakeFirst();
        if (!row || row.rollback_failed_at) return false;
        if (row.rollback_requested_at) return true;
        const now = new Date();
        if (row.state !== 'switched' || !row.activated_at || !row.switched_at
          || Date.parse(row.switched_at) + FREE_UPGRADE_WATCH_MS <= now.getTime()) return false;
        await trx.executor.updateTable('free_upgrades').set({
          rollback_requested_by: operator, rollback_requested_at: now.toISOString(), next_attempt_at: now.toISOString(),
          generation: row.generation + 1, lease_id: null, lease_until: null,
        }).where('id', '=', id.data).execute();
        return true;
      }, env);
      return accepted ? c.json({ status: 'accepted' }, 202) : c.json({ code: 'rollback_unavailable' }, 409);
    } catch (error: unknown) {
      console.error('[free-upgrade] operator rollback unavailable', error instanceof Error ? error.name : typeof error);
      return c.json({ code: 'unavailable' }, 503);
    }
  });
  return app;
}

/** The target remains authoritative until its fenced export and the source wake have succeeded. */
export async function reverseFreeUpgrade(db: PlatformDB, upgrade: Selectable<FreeUpgradesTable>, sessionId: string, env: NodeJS.ProcessEnv) {
  const { id, clerk_user_id: owner, source_machine_id: sourceId, target_machine_id: targetId, stripe_payment: payment } = upgrade;
  if (!targetId || !payment || !upgrade.rollback_exported_at || !upgrade.rollback_fence_at) return false;
  return withAccountDeletionOwnerLock(db, owner, async (trx, admission) => {
    const now = new Date();
    const at = now.toISOString();
    if (!admission.newWorkAllowed) return false;
    const moved = await trx.executor.updateTable('free_upgrades').set({
      state: 'reversed', failed_at: at, generation: upgrade.generation + 1, lease_id: null, lease_until: null,
      next_attempt_at: at,
    }).where('id', '=', id).where('state', '=', 'switched').where('generation', '=', upgrade.generation)
      .where('lease_id', '=', upgrade.lease_id).where('lease_until', '>', at).where('rollback_failed_at', 'is', null)
      .where('rollback_exported_at', '=', upgrade.rollback_exported_at)
      .where('rollback_fence_at', '>', new Date(now.getTime() - FREE_UPGRADE_READ_ONLY_MS).toISOString())
      .returning('id').executeTakeFirst();
    if (!moved) return false;
    const target = await trx.executor.updateTable('user_machines').set(eb => ({
      runtime_slot: FREE_UPGRADE_TARGET_SLOT, activation_state: 'awaiting_billing', runtime_token_epoch: eb('runtime_token_epoch', '+', 1),
    })).where('machine_id', '=', targetId).where('clerk_user_id', '=', owner).where('runtime_slot', '=', 'primary')
      .where('activation_state', '=', 'authorized').where('prebilling_intent_id', '=', id)
      .where('deleted_at', 'is', null).returning('handle').executeTakeFirstOrThrow();
    await trx.executor.updateTable('user_machines').set({
      handle: target.handle, runtime_slot: 'primary', activation_state: 'authorized', activation_authorized_at: at,
      status: 'running', awake_since: now, next_wake_at: null,
    }).where('machine_id', '=', sourceId).where('clerk_user_id', '=', owner).where('runtime_slot', '=', FREE_UPGRADE_SOURCE_SLOT)
      .where('substrate', '=', 'metal').where('generation', '=', upgrade.source_generation).where('deleted_at', 'is', null)
      .returning('machine_id').executeTakeFirstOrThrow();
    await transferFreeUpgradeFunding(trx, owner, targetId, sourceId, at);
    await trx.executor.updateTable('billing_subscriptions').set({
      status: 'canceled', current_period_end: at, grace_period_ends_at: null, updated_at: at,
    }).where('clerk_user_id', '=', owner).where('runtime_slot', '=', 'primary')
      .where('stripe_subscription_id', '=', payment.subscriptionId).returning('clerk_user_id').executeTakeFirstOrThrow();
    await upsertBillingEntitlement(trx, buildFreeEntitlement(owner, now));
    await trx.executor.updateTable('prebilling_provisioning_intents').set(eb => ({
      runtime_slot: FREE_UPGRADE_TARGET_SLOT, state: 'ready_waiting_for_billing', payment_confirmed_at: null,
      authorized_at: null, revision: eb('revision', '+', 1), updated_at: at,
    })).where('id', '=', id).where('machine_id', '=', targetId).where('state', '=', 'authorized')
      .returning('id').executeTakeFirstOrThrow();
    const cleanup = await cleanupExpiredPrebillingCheckout(trx, { intentId: id, clerkUserId: owner, stripeSessionId: sessionId, now: at });
    if (!cleanup.cleaned) throw new Error('upgrade_rollback_cleanup_conflict');
    await enqueueCheckoutCompensation(trx, { stripeSessionId: sessionId, checkoutAttemptId: id, stripeSubscriptionId: payment.subscriptionId, at });
    await retireFreeOwnerCheckoutAttempt(trx, sessionId, 'abandoned', at, true);
    return true;
  }, env);
}
