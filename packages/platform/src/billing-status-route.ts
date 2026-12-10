import type { Context, Handler } from 'hono';
import { z } from 'zod/v4';
import {
  MATRIX_HOSTED_BILLING_REGIONS,
  MATRIX_BILLING_DEFAULT_PLAN_HEADER,
  MatrixBillingStatusSchema,
  type MatrixBillingPublicEntitlement,
} from '@matrix-os/contracts';
import {
  getBillingCustomerByClerkUserId, getBillingEntitlementState, getBillingSubscription,
  getActiveCheckoutAttempt, isCardTrialOfferEligible, getActiveUserMachineByClerkId,
  type PlatformDB, type BillingSubscriptionRecord,
} from './db.js';
import {
  parseBillingEntitlementRecord, deriveStripeEntitlement, loadStripePriceCatalog,
  loadRuntimeCatalog, computeEffectiveEntitlement, parseBillingOverrideRecord,
  getRuntimeAccessDecision, projectPublicBillingEntitlement, catalogDefaultCheckoutPlan,
} from './billing.js';
import type { StripeBillingClient } from './billing-routes.js';
import { RuntimeSlotSchema } from './customer-vps-schema.js';
import { newCardTrialsEnabledFor, projectCardTrialOffer } from './billing/trial-policy.js';
import { entitlementForSlot } from './free-tier/free-entitlement.js';
import { resolveBuilderAvailability, type BuilderAvailabilityReader } from './lifecycle/builder-availability.js';

const BillingStatusQuerySchema = z.object({
  runtimeSlot: RuntimeSlotSchema.optional(),
  trialOfferVersion: z.enum(['1', '2']).optional(),
}).strict();
const BILLING_UNAVAILABLE_RESPONSE = { error: 'Billing unavailable', code: 'billing_unavailable' } as const;

export function createBillingStatusHandler(options: {
  db: PlatformDB;
  stripe: StripeBillingClient;
  env: NodeJS.ProcessEnv;
  now: () => Date;
  cardTrialDays: number;
  starterTrialDays: number;
  /** PostHog switch `studio-v2-lifecycle`; under it no card trial is offered (spec 2792 LC-6). */
  flags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  resolveClerkUserId: (c: Context) => Promise<string | null>;
  resolvePublicRecurringPrice: (db: PlatformDB, stripe: StripeBillingClient, subscription: BillingSubscriptionRecord, now: Date) => Promise<MatrixBillingPublicEntitlement['recurringPrice']>;
  resolveRuntimePlacement: (location: string | null | undefined) => (typeof MATRIX_HOSTED_BILLING_REGIONS)[number] | null;
  resolveFreePlanEligibility?: (clerkUserId: string, runtimeSlot: string) => Promise<boolean>;
  /** Room on Matrix bare metal; the picker defaults past Builder only when checkout would waitlist it. */
  builderAvailability?: BuilderAvailabilityReader;
}): Handler {
  const { env, now, cardTrialDays } = options;
  const runtimeCatalog = loadRuntimeCatalog(env);
  const defaultPlanSlug = catalogDefaultCheckoutPlan(runtimeCatalog);
  return async (c) => {
    const clerkUserId = await options.resolveClerkUserId(c);
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);
    try {
      const currentTime = now();
      const query = BillingStatusQuerySchema.safeParse(c.req.query());
      if (!query.success) return c.json({ error: 'Invalid request' }, 400);
      const runtimeSlot = query.data.runtimeSlot ?? 'primary';
      const customer = await getBillingCustomerByClerkUserId(options.db, clerkUserId);
      const state = await getBillingEntitlementState(options.db, clerkUserId, currentTime.toISOString());
      let stripeEntitlement = parseBillingEntitlementRecord(state.entitlement);
      const selectedSubscription = await getBillingSubscription(
        options.db,
        clerkUserId,
        runtimeSlot,
        currentTime.toISOString(),
      );
      if (query.data.runtimeSlot) {
        stripeEntitlement = entitlementForSlot(stripeEntitlement, runtimeSlot, selectedSubscription
          ? deriveStripeEntitlement({
            clerkUserId: selectedSubscription.clerkUserId,
            stripeCustomerId: selectedSubscription.stripeCustomerId,
            stripeSubscriptionId: selectedSubscription.stripeSubscriptionId,
            status: selectedSubscription.status,
            currentPeriodEnd: selectedSubscription.currentPeriodEnd,
            trialStartedAt: selectedSubscription.trialStartedAt,
            trialEndsAt: selectedSubscription.trialEndsAt,
            trialConvertedAt: selectedSubscription.trialConvertedAt,
            firstTrialPaymentFailedAt: selectedSubscription.firstTrialPaymentFailedAt,
            items: [{ priceId: selectedSubscription.stripePriceId, quantity: 1 }],
          }, {
            priceCatalog: loadStripePriceCatalog(env),
            runtimeCatalog,
            now: currentTime,
          })
          : null, currentTime);
      }
      const entitlement = computeEffectiveEntitlement({
        stripeEntitlement,
        override: parseBillingOverrideRecord(state.override),
        now: currentTime,
      });
      const machine = await getActiveUserMachineByClerkId(
        options.db,
        clerkUserId,
        runtimeSlot,
      );
      // A free entitlement allows only a metal runtime, so the decision names the selected runtime's substrate.
      const paidOrFreeAccess = getRuntimeAccessDecision(entitlement, currentTime, machine?.substrate);
      // Free plan on metal (spec 2691): an owner who can take the free plan has
      // access, so every client gate (BillingGate, native apps) lets them through
      // to the journey instead of paid plans. Paid statuses are never consulted.
      const access = !paidOrFreeAccess.runtimeProxyAllowed && options.resolveFreePlanEligibility
        && await options.resolveFreePlanEligibility(clerkUserId, runtimeSlot)
        ? { runtimeProxyAllowed: true, reason: 'active' as const, gracePeriodEndsAt: null }
        : paidOrFreeAccess;
      const trialsEnabledForSlot = runtimeSlot === 'primary'
        && await newCardTrialsEnabledFor({ env, flags: options.flags }, clerkUserId);
      const activeAttempt = await getActiveCheckoutAttempt(options.db, clerkUserId, runtimeSlot);
      const offerEligible = trialsEnabledForSlot
        ? await isCardTrialOfferEligible(options.db, clerkUserId)
        : false;
      const trialOffer = projectCardTrialOffer({
        enabled: trialsEnabledForSlot,
        eligible: offerEligible,
        durationDays: cardTrialDays,
        starterDurationDays: options.starterTrialDays,
        activeAttempt: runtimeSlot === 'primary' ? activeAttempt : undefined,
      });
      const activeCheckout = activeAttempt?.planSlug
        && activeAttempt.billingInterval
        && activeAttempt.regionSlug
        ? {
          status: activeAttempt.status,
          planSlug: activeAttempt.planSlug,
          interval: activeAttempt.billingInterval,
          regionSlug: activeAttempt.regionSlug,
          developerTools: activeAttempt.developerTools,
        }
        : null;
      const recurringPrice = entitlement?.source === 'stripe'
        && selectedSubscription
        && selectedSubscription.planSlug === entitlement.planSlug
        ? await options.resolvePublicRecurringPrice(
          options.db,
          options.stripe,
          selectedSubscription,
          currentTime,
        )
        : null;
      const placement = options.resolveRuntimePlacement(machine?.location);
      const effectiveDefaultPlan = defaultPlanSlug
        && query.data.trialOfferVersion === '2'
        && c.req.header(MATRIX_BILLING_DEFAULT_PLAN_HEADER) === '1'
        && await resolveBuilderAvailability({ env, read: options.builderAvailability }) !== 'available'
        ? defaultPlanSlug
        : undefined;
      const response = MatrixBillingStatusSchema.safeParse({
        entitlement: entitlement
          ? projectPublicBillingEntitlement(entitlement, runtimeCatalog, {
            portalAvailable: customer !== undefined,
            recurringPrice,
            runtimePlacement: placement ? {
              regionSlug: placement.slug,
              label: placement.label,
              countryLabel: placement.countryLabel,
              networkZone: placement.networkZone,
            } : null,
          })
          : null,
        access,
        // Released native clients validate the legacy object strictly. Only
        // upgraded clients explicitly requesting v2 receive plan-aware fields.
        trialOffer: query.data.trialOfferVersion === '2'
          ? {
              ...trialOffer,
              ...(effectiveDefaultPlan ? { defaultPlanSlug: effectiveDefaultPlan } : {}),
            }
          : { eligible: trialOffer.eligible, durationDays: trialOffer.durationDays },
        activeCheckout,
      });
      if (!response.success) {
        console.error('[billing] status response validation failed');
        return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
      }
      c.header('Vary', MATRIX_BILLING_DEFAULT_PLAN_HEADER, { append: true });
      return c.json(response.data, 200);
    } catch (err: unknown) {
      console.error('[billing] status lookup failed:', err instanceof Error ? err.message : String(err));
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }

  };
}
