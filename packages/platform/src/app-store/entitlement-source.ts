import { sql, type Expression, type ExpressionBuilder, type SqlBool } from 'kysely';
import {
  MATRIX_APP_STORE_RUNTIME_SLOT,
  type MatrixBillingPublicEntitlement,
  type MatrixBillingPublicEntitlementV2,
} from '@matrix-os/contracts';
import { getRuntimeAccessDecision, type BillingEntitlement } from '../billing.js';
import type { PlatformDatabase } from '../db.js';
import { grantsNoPaidRights } from '../free-tier/free-entitlement.js';

/**
 * How the `app_store` entitlement source sits beside `stripe` (spec 2796).
 * An owner is billed by one paid source at a time. A live entitlement from
 * one source is never replaced by a plain write from the other; the App Store
 * takeover of a Stripe computer is its own named write, never this guard.
 */

/** Statuses during which a paid source still bills or may bill the owner. */
export const LIVE_PAID_STATUSES = ['active', 'trialing', 'past_due'] as const;

/**
 * Extra conditions the stored `billing_entitlements` row must meet before an
 * upsert of `record` may replace it:
 * - a Stripe record never replaces a live App Store entitlement, and one that
 *   grants no paid rights never replaces an App Store entitlement at all;
 * - an App Store record that gives access never replaces a live entitlement
 *   from a different App Store subscription, nor a live Stripe entitlement
 *   for the primary slot. A stored row that another slot's Stripe
 *   subscription last wrote does not bill the primary computer, so it may be
 *   replaced while no live Stripe subscription bills the primary slot;
 * - an App Store record that gives no access (expired, refunded, revoked, in
 *   billing retry) only updates its own subscription's entitlement;
 * - a free record never replaces a live App Store entitlement.
 */
export function paidSourceReplacementGuard(
  eb: ExpressionBuilder<PlatformDatabase, 'billing_entitlements'>,
  record: BillingEntitlement,
  at: Date,
): Expression<SqlBool>[] {
  const storedIsLive = eb('billing_entitlements.status', 'in', LIVE_PAID_STATUSES);
  const storedIsLiveAppStore = eb.and([eb('billing_entitlements.source', '=', 'app_store'), storedIsLive]);
  if (record.source === 'stripe') {
    if (grantsNoPaidRights(record, at)) return [eb('billing_entitlements.source', '!=', 'app_store')];
    return [eb.not(storedIsLiveAppStore)];
  }
  if (record.source === 'app_store') {
    if (!getRuntimeAccessDecision(record, at).runtimeProxyAllowed) {
      return record.appStoreOriginalTransactionId
        ? [
          eb('billing_entitlements.source', '=', 'app_store'),
          eb('billing_entitlements.app_store_original_transaction_id', '=', record.appStoreOriginalTransactionId),
        ]
        : [sql<SqlBool>`false`];
    }
    return [eb.not(eb.and([
      storedIsLive,
      eb.or([
        eb.and([eb('billing_entitlements.source', '=', 'stripe'), stripeBillsPrimarySlot(eb)]),
        eb.and([
          eb('billing_entitlements.source', '=', 'app_store'),
          eb(
            'billing_entitlements.app_store_original_transaction_id',
            'is distinct from',
            record.appStoreOriginalTransactionId ?? null,
          ),
        ]),
      ]),
    ]))];
  }
  if (record.source === 'free') return [eb.not(storedIsLiveAppStore)];
  return [];
}

/**
 * True unless the stored Stripe row was written by a subscription for
 * another slot while no live Stripe subscription bills the primary slot.
 * A row with no known subscription counts as the primary slot's.
 */
function stripeBillsPrimarySlot(eb: ExpressionBuilder<PlatformDatabase, 'billing_entitlements'>): Expression<SqlBool> {
  const otherSlot = eb.exists(eb.selectFrom('billing_subscriptions as written')
    .select('written.stripe_subscription_id')
    .whereRef('written.stripe_subscription_id', '=', 'billing_entitlements.stripe_subscription_id')
    .whereRef('written.clerk_user_id', '=', 'billing_entitlements.clerk_user_id')
    .where('written.runtime_slot', '!=', MATRIX_APP_STORE_RUNTIME_SLOT));
  const primaryLive = eb.exists(eb.selectFrom('billing_subscriptions as primary_slot')
    .select('primary_slot.stripe_subscription_id')
    .whereRef('primary_slot.clerk_user_id', '=', 'billing_entitlements.clerk_user_id')
    .where('primary_slot.runtime_slot', '=', MATRIX_APP_STORE_RUNTIME_SLOT)
    .where('primary_slot.status', 'in', LIVE_PAID_STATUSES));
  return eb.or([eb.not(otherSlot), primaryLive]);
}

/**
 * Slot resolution reads Stripe subscriptions, which an App Store subscriber
 * has none of. The stored App Store entitlement stands for its slot (the
 * primary computer) while it grants paid rights. Once it has ended, a live
 * Stripe subscription for the slot wins; otherwise the ended App Store
 * entitlement is kept so the owner sees that their App Store plan ended.
 */
export function appStoreEntitlementForSlot(
  stored: BillingEntitlement | null,
  runtimeSlot: string,
  slotEntitlement: BillingEntitlement | null,
  now: Date,
): BillingEntitlement | null {
  if (stored?.source !== 'app_store' || runtimeSlot !== MATRIX_APP_STORE_RUNTIME_SLOT) return slotEntitlement;
  if (!grantsNoPaidRights(stored, now)) return stored;
  return slotEntitlement && !grantsNoPaidRights(slotEntitlement, now) ? slotEntitlement : stored;
}

/**
 * Released app builds parse the status response strictly with the original
 * source enum. Without `entitlementSourceVersion=2` an App Store entitlement is
 * shown as `override` with no portal: support-managed, nothing to manage here.
 */
export function projectLegacyEntitlementSource(
  entitlement: Omit<MatrixBillingPublicEntitlementV2, 'appStore'>,
): MatrixBillingPublicEntitlement {
  if (entitlement.source !== 'app_store') return { ...entitlement, source: entitlement.source };
  return { ...entitlement, source: 'override', portalAvailable: false };
}
