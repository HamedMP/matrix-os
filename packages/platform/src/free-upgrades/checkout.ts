import { MATRIX_HOSTED_BILLING_PLAN_SLUGS } from '@matrix-os/contracts';
import { z } from 'zod/v4';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';
import { CheckoutBillingRegionSlugSchema } from '../billing/checkout-schemas.js';
import { resolveBillingReturnUrl } from '../billing/checkout-support.js';
import { MAX_STRIPE_API_TIMEOUT_MS, type StripeBillingClient } from '../billing/stripe-client.js';
import { claimCheckoutAttempt, finalizeCheckoutAttempt, getBillingCustomerByClerkUserId, type PlatformDB } from '../db.js';
import { parseDeveloperToolsJson } from '../developer-tools.js';
import { FREE_RUNTIME_SLOT } from '../free-tier/free-entitlement.js';
import { resolveReturnPath } from '../origins.js';
import { createRedditAttributionExpiry } from '../reddit-purchase-attribution.js';
import { activeFreeSource } from './holds.js';

const UpgradeCheckoutRequest = z.strictObject({
  mode: z.literal('upgrade'),
  upgradeId: z.uuid(),
  planSlug: z.enum(MATRIX_HOSTED_BILLING_PLAN_SLUGS),
  regionSlug: CheckoutBillingRegionSlugSchema,
  returnPath: z.string().min(1).max(2048).refine((value) => resolveReturnPath(value) === value).optional(),
});

export interface FreeUpgradePrebilling {
  canStart?(owner: string, upgradeId: string): Promise<boolean>;
  /** Schedules preparation against the staged slot. A capacity refusal leaves payment available. */
  startPreparation(input: {
    upgradeId: string;
    owner: string;
    serverType: string;
    regionSlug: string;
    sessionId: string;
    sessionExpiresAt: string;
  }): Promise<boolean>;
}

export async function createFreeUpgradeCheckout(
  options: {
    db: PlatformDB;
    stripe: StripeBillingClient;
    env: NodeJS.ProcessEnv;
    now: Date;
    admission?: (owner: string) => Promise<boolean>;
    preparation?: FreeUpgradePrebilling;
  },
  owner: string,
  body: unknown,
) {
  const unavailable = { status: 503, body: { code: 'unavailable' } } as const;
  const pending = { status: 409, body: { code: 'checkout_pending' } } as const;
  const invalid = { status: 400, body: { code: 'invalid_request' } } as const;
  const request = UpgradeCheckoutRequest.safeParse(body);
  if (!request.success) return invalid;
  try {
    if (!options.preparation || !await options.admission?.(owner)
      || options.stripe.apiTimeoutMs > MAX_STRIPE_API_TIMEOUT_MS) return unavailable;

    const preparation = options.preparation;
    const { upgradeId, planSlug, regionSlug, returnPath } = request.data;
    const at = options.now.toISOString();
    if (preparation.canStart) {
      const current = await options.db.executor.selectFrom('free_upgrades')
        .innerJoin('upgrade_holds', 'upgrade_holds.upgrade_id', 'free_upgrades.id')
        .select(['free_upgrades.state', 'free_upgrades.quote', 'upgrade_holds.expires_at'])
        .where('free_upgrades.id', '=', upgradeId).where('free_upgrades.clerk_user_id', '=', owner)
        .executeTakeFirst();
      if (!current || current.quote.planSlug !== planSlug || current.quote.regionSlug !== regionSlug) return pending;
      if (current.state === 'held' && (current.expires_at <= at || !await preparation.canStart(owner, upgradeId))) return unavailable;
    }
    const claim = await withAccountDeletionOwnerLock(options.db, owner, async (trx, admission) => {
      if (!admission.newWorkAllowed) return null;
      const source = await activeFreeSource(trx, owner);
      if (!source) return null;
      const upgrade = await trx.executor.selectFrom('free_upgrades')
        .innerJoin('upgrade_holds', 'upgrade_holds.upgrade_id', 'free_upgrades.id')
        .selectAll('free_upgrades').select('upgrade_holds.expires_at')
        .where('free_upgrades.id', '=', upgradeId).where('free_upgrades.clerk_user_id', '=', owner)
        .where('free_upgrades.state', 'in', ['held', 'checkout_pending'])
        .executeTakeFirst();
      if (!upgrade || upgrade.source_machine_id !== source.machine_id || upgrade.source_generation !== source.generation
        || upgrade.quote.planSlug !== planSlug || upgrade.quote.regionSlug !== regionSlug
        || (upgrade.state === 'held' && upgrade.expires_at <= at)) return null;

      const { developer_tools } = await trx.executor.selectFrom('user_machines').select('developer_tools')
        .where('machine_id', '=', source.machine_id).executeTakeFirstOrThrow();
      const attempt = await claimCheckoutAttempt(trx, {
        id: upgradeId, clerkUserId: owner, runtimeSlot: FREE_RUNTIME_SLOT, planSlug, regionSlug,
        billingInterval: 'monthly', serverType: upgrade.quote.serverType, trialPeriodDays: null,
        developerTools: parseDeveloperToolsJson(developer_tools), createdAt: at,
      }, true);
      if (attempt.attempt.id !== upgradeId || !attempt.selectionMatches) return null;
      if (upgrade.state === 'checkout_pending') return { upgrade, attempt };

      const customer = await getBillingCustomerByClerkUserId(trx, owner);
      const updated = await trx.executor.updateTable('free_upgrades').set({
        state: 'checkout_pending', generation: upgrade.generation + 1,
        checkout_customer_id: customer?.stripeCustomerId ?? null, checkout_return_path: returnPath ?? null,
      }).where('id', '=', upgradeId).where('state', '=', 'held').where('generation', '=', upgrade.generation)
        .returningAll().executeTakeFirstOrThrow();
      return { upgrade: updated, attempt };
    }, options.env);
    if (!claim) return pending;
    const schedulePreparation = async (sessionId: string, expiresAt: string | null | undefined) => {
      if (!expiresAt || expiresAt <= at) return;
      try {
        await preparation.startPreparation({
          upgradeId, owner, serverType: claim.upgrade.quote.serverType, regionSlug,
          sessionId, sessionExpiresAt: expiresAt,
        });
      } catch (error: unknown) {
        console.warn('[billing] free upgrade preparation deferred:', error instanceof Error ? error.name : typeof error);
      }
    };
    const attempt = claim.attempt.attempt;
    if (attempt.status === 'open' && attempt.checkoutUrl && attempt.stripeSessionId) {
      if (claim.upgrade.stripe_checkout || (claim.upgrade.checkout_expires_at && claim.upgrade.checkout_expires_at <= at)) return pending;
      await schedulePreparation(attempt.stripeSessionId, claim.upgrade.checkout_expires_at);
      return { status: 200, body: { url: attempt.checkoutUrl } } as const;
    }
    if (!claim.attempt.claimed) return pending;

    const session = await options.stripe.createCheckoutSession({
      idempotencyKey: upgradeId, clerkUserId: owner, customerId: claim.upgrade.checkout_customer_id ?? undefined,
      priceId: claim.upgrade.stripe_price_id, mode: 'subscription', automaticTax: true, allowPromotionCodes: false,
      regionSlug, runtimeSlot: FREE_RUNTIME_SLOT, planSlug, interval: 'monthly', trialPeriodDays: null,
      freeUpgradeId: upgradeId, redditAttributionExpiresAt: createRedditAttributionExpiry(claim.attempt.attempt.createdAt, null),
      successUrl: resolveBillingReturnUrl(options.env, 'success', claim.upgrade.checkout_return_path ?? undefined),
      cancelUrl: resolveBillingReturnUrl(options.env, 'canceled', claim.upgrade.checkout_return_path ?? undefined),
    });
    const finalized = await withAccountDeletionOwnerLock(options.db, owner, async (trx, admission) => {
      if (!admission.newWorkAllowed || !await finalizeCheckoutAttempt(trx, upgradeId, session.id, session.url)) return false;
      const updated = await trx.executor.updateTable('free_upgrades').set({ checkout_expires_at: session.expiresAt ?? null })
        .where('id', '=', upgradeId).where('state', '=', 'checkout_pending')
        .returning('id').executeTakeFirst();
      if (!updated) throw new Error('free_upgrade_checkout_changed');
      return true;
    }, options.env);
    if (!finalized) return pending;
    await schedulePreparation(session.id, session.expiresAt);
    return { status: 200, body: { url: session.url } } as const;
  } catch (error: unknown) {
    console.error('[billing] free upgrade Checkout failed:', error instanceof Error ? error.name : typeof error);
    return unavailable;
  }
}
