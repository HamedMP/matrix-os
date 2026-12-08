import { LARGE_PLAN_SLUGS, largePlanSalesOpen } from './lifecycle/large-plans.js';
import { matrixServerTypesForPlan } from '@matrix-os/contracts';
import { rememberGoogleAttribution } from './billing/google-attribution-store.js';
import { createStripeWebhookHandler } from './billing/webhook-handler.js';
import { createBillingTrackingRoutes } from './billing/tracking-routes.js';
import { newCardTrialsEnabledFor, resolveNewCardTrialDays } from './billing/trial-policy.js';
import { Hono, type Context } from 'hono';
import { createBillingStatusHandler } from './billing-status-route.js';
import { bodyLimit } from 'hono/body-limit';
import { randomUUID } from 'node:crypto';
import { MATRIX_TELEMETRY_EVENTS } from '@matrix-os/observability';
import type { OwnerPlanSync } from './owner-plan-identity.js';

import {
  abandonCreatingCheckoutAttempt,
  claimCardTrialCheckoutAttempt,
  claimCheckoutAttempt,
  finalizeCheckoutAttempt,
  getBillingCustomerByClerkUserId,
  getBillingSubscription,
  getActiveCheckoutAttempt,
  getSettlingCheckoutAttempt,
  resolveCheckoutAttempt,
  upsertBillingEntitlement,
  type BillingCheckoutAttemptRecord,
  type PlatformDB,
} from './db.js';
import {
  DEFAULT_BILLING_PLAN_DEFINITIONS,
  deriveStripeEntitlement,
  getRuntimeAccessDecision,
  loadRuntimeCatalog,
  loadStripePriceCatalog,
  resolveServerType,
  type MatrixBillingPlanSlug,
  type MatrixBillingInterval,
} from './billing.js';
import {
  defaultDeveloperToolsForServerType,
  developerToolsAllowedForServerType,
  type DeveloperToolId,
} from './developer-tools.js';

import { loadAiCreditCheckoutConfig } from './ai-credit-checkout.js';

import { createAiCreditCheckoutHandler } from './billing/ai-credit-checkout-route.js';
import { createAiCreditHistoryHandler } from './billing/ai-credit-history-route.js';
import type { RedditConversionsClient } from './reddit-conversions.js';
import { createRedditAttributionExpiry } from './reddit-purchase-attribution.js';

import {
  MAX_STRIPE_API_TIMEOUT_MS,
  type StripeBillingClient,
  type StripeCheckoutSessionProjection,
  type StripeWebhookEvent,
} from './billing/stripe-client.js';
import {
  CheckoutAbandonRequestSchema,
  CheckoutPreparationStatusQuerySchema,
  CheckoutRequestSchema,
  HistoricalBillingRegionSlugSchema,
  MATRIX_CARD_TRIAL_DAYS,
  PortalRequestSchema,
} from './billing/checkout-schemas.js';
import {
  buildCheckoutTelemetryProperties,
  resolveBillingReturnUrl,
  resolveCardTrialDays,
  resolveStarterTrialDays,
  resolvePriceId,
  resolvePublicRecurringPrice,
  resolveRuntimePlacement,
} from './billing/checkout-support.js';
import {
  FREE_UPGRADE_UNAVAILABLE_RESPONSE,
  FreeUpgradeUnavailableError,
  ownerOnFreePlan,
} from './free-tier/free-checkout-guard.js';

// S01 / T007: keep the public surface of billing-routes.ts stable for existing consumers.
export { MATRIX_CARD_TRIAL_DAYS } from './billing/checkout-schemas.js';
export type { MarketingAttribution } from './billing/checkout-schemas.js';
export type {
  StripeAiCreditCheckoutSessionInput,
  StripeBillingClient,
  StripeCheckoutSessionInput,
  StripeCheckoutSessionProjection,
  StripeRecurringPriceProjection,
  StripeWebhookEvent,
} from './billing/stripe-client.js';
import { errorCodeOf, errorNameOf, logEvent, logOperatorDetail } from './structured-log.js';
import { resolveBuilderAvailability } from './lifecycle/builder-availability.js';
import { METAL_SERVER_TYPE } from './substrates/metal-paid-builder.js';

const BILLING_BODY_LIMIT = 16 * 1024;
const STRIPE_WEBHOOK_BODY_LIMIT = 1024 * 1024;
const BILLING_UNAVAILABLE_RESPONSE = {
  error: 'Billing unavailable',
  code: 'billing_unavailable',
} as const;

const BILLING_CHECKOUT_STARTED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_CHECKOUT_STARTED ?? 'matrix_billing_checkout_started';
const BILLING_CHECKOUT_CREATED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_CHECKOUT_CREATED ?? 'matrix_billing_checkout_created';
const BILLING_CHECKOUT_FAILED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_CHECKOUT_FAILED ?? 'matrix_billing_checkout_failed';
const BILLING_CHECKOUT_EXPIRED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_CHECKOUT_EXPIRED ?? 'matrix_billing_checkout_expired';
export interface PrebillingCheckoutCoordinator {
  createIntent(input: {
    checkoutAttemptId: string;
    clerkUserId: string;
    runtimeSlot: 'primary';
    planSlug: MatrixBillingPlanSlug;
    billingInterval: MatrixBillingInterval;
    serverType: string;
    regionSlug: string;
    developerTools: DeveloperToolId[];
    now: string;
  }): Promise<{ intentId: string; expiresAt: string } | undefined>;
  startPreparation(input: {
    intentId: string;
    stripeSessionId: string;
    stripeSessionExpiresAt: string;
  }): Promise<boolean>;
  getPreparationStatus(input: {
    checkoutAttemptId: string;
    clerkUserId: string;
  }): Promise<'preparing' | 'ready' | 'failed'>;
  retryPreparation(input: {
    checkoutAttemptId: string;
    clerkUserId: string;
  }): Promise<boolean>;
  resumePreparation(input: {
    intentId: string;
    clerkUserId: string;
  }): Promise<boolean>;
  reconcilePreparations(): Promise<{ checked: number; resumed: number }>;
  authorizeSubscription(
    db: PlatformDB,
    input: { intentId: string; clerkUserId: string; runtimeSlot: string; now: string },
  ): Promise<{ authorized: boolean; machineId: string | null }>;
  expireCheckout(
    db: PlatformDB,
    input: { stripeSessionId: string; intentId?: string; clerkUserId?: string; now: string },
  ): Promise<{ cleaned: boolean; intentId: string | null }>;
}

/** A billing telemetry event's distinct id and properties. */
export interface BillingTelemetryOptions {
  distinctId?: string;
  properties?: Record<string, string | number | boolean | undefined>;
}

export function createBillingRoutes(options: {
  db: PlatformDB;
  stripe: StripeBillingClient;
  /** WS-11 org billing (D7): org events are routed here by an explicit discriminator, never to per-user branches. */
  orgBillingWebhook?: {
    match(event: StripeWebhookEvent): Promise<import('./org-billing/webhook.js').OrgBillingEvent | null>;
    handle(event: import('./org-billing/webhook.js').OrgBillingEvent): Promise<void>;
  } | null;
  env?: NodeJS.ProcessEnv;
  resolveClerkUserId: (c: Context) => Promise<string | null>;
  now?: () => Date;
  upsertEntitlement?: typeof upsertBillingEntitlement;
  prebilling?: PrebillingCheckoutCoordinator;
  fundedAiRepository?: Pick<import('./ai-funded-policy-repository.js').AiFundedPolicyRepository,
    'grantCreditInTransaction' | 'getCheckoutFundingSummary'>;
  fundedModelProbes?: import('./ai-funded-model-probes.js').FundedModelProbeService;
  redditConversions?: RedditConversionsClient;
  /** Free plan on metal (spec 2691): an eligible owner's status reports access. Absent when the free tier is off. */
  resolveFreePlanEligibility?: (clerkUserId: string, runtimeSlot: string) => Promise<boolean>;
  /**
   * Optional product telemetry sink. Fire-and-forget: implementations must
   * never throw into the request path. Properties are PII-free product facts
   * such as plan, price amounts, runtime placement, and internal machine shape;
   * Stripe object IDs, provider server IDs, and IP addresses stay excluded.
   */
  captureEvent?: (
    event: string,
    options?: BillingTelemetryOptions,
  ) => void;
  /** Writes an owner's plan to Clerk metadata after their entitlement write commits (ENG-520). */
  planSync?: Pick<OwnerPlanSync, 'schedule'>;
  /**
   * Server PostHog flags: `studio-v2-lifecycle` (spec 2792 LC-6: no card trials
   * under it; absent means env decides) and `large-plan-sales` (plans above
   * Builder; absent means not sold).
   */
  flags?: import('./feature-flags/server-flags.js').ServerFeatureFlags;
  /** Read-only metal capacity for one Builder (spec 2792 LC-3); absent means this deployment has no metal. */
  builderAvailability?: import('./lifecycle/builder-availability.js').BuilderAvailabilityReader;
}): Hono {
  const app = new Hono();
  const env = options.env ?? process.env;
  const runtimeCatalog = loadRuntimeCatalog(env);
  const cardTrialDays = resolveCardTrialDays(env);
  const starterTrialDays = resolveStarterTrialDays(env);
  const primaryPrebillingRequired = env.CUSTOMER_VPS_ENABLED === 'true'
    && env.MATRIX_BILLING_PROVIDER === 'stripe';
  const now = options.now ?? (() => new Date());
  const persistEntitlement = options.upsertEntitlement ?? upsertBillingEntitlement;
  const aiCreditCheckout = loadAiCreditCheckoutConfig(env);

  function emitTelemetry(
    event: string,
    captureOptions?: BillingTelemetryOptions,
  ): void {
    if (!options.captureEvent) return;
    try {
      options.captureEvent(event, captureOptions);
    } catch (err: unknown) {
      logEvent('WARNING', 'billing.telemetry_capture_failed', {
        clerkUserId: captureOptions?.distinctId, telemetryEvent: event, errorName: errorNameOf(err),
      });
    }
  }

  async function resolveRouteClerkUserId(c: Context, route: string): Promise<string | null> {
    try {
      return await options.resolveClerkUserId(c);
    } catch (err: unknown) {
      logEvent('WARNING', 'billing.auth_resolution_failed', { route, errorName: errorNameOf(err) });
      return null;
    }
  }

  async function retrieveOwnedCheckout(stripeSessionId: string, clerkUserId: string) {
    if (options.stripe.apiTimeoutMs > MAX_STRIPE_API_TIMEOUT_MS) {
      throw new Error('stripe_timeout_exceeds_budget');
    }
    const session = await options.stripe.retrieveCheckoutSession(stripeSessionId);
    if (session.clerkUserId !== clerkUserId) throw new Error('checkout_session_owner_mismatch');
    return session;
  }

  function checkoutPricePlan(session: StripeCheckoutSessionProjection) {
    return session.priceId ? loadStripePriceCatalog(env).priceToPlan.get(session.priceId) : undefined;
  }

  async function settleProviderCheckout(
    stripeSessionId: string,
    clerkUserId: string,
    status: 'complete' | 'expired',
  ): Promise<boolean> {
    const resolvedAt = now().toISOString();
    if (status === 'complete') return resolveCheckoutAttempt(options.db, stripeSessionId, 'paid', resolvedAt);
    return options.db.transaction(async (trx) => {
      const resolved = await resolveCheckoutAttempt(trx, stripeSessionId, 'expired', resolvedAt, true);
      if (!resolved) return false;
      await options.prebilling?.expireCheckout(trx, { stripeSessionId, clerkUserId, now: resolvedAt });
      return true;
    });
  }

  async function expireOpenCheckout(stripeSessionId: string, clerkUserId: string) {
    if (options.stripe.apiTimeoutMs > MAX_STRIPE_API_TIMEOUT_MS) {
      throw new Error('stripe_timeout_exceeds_budget');
    }
    if (!options.stripe.expireCheckoutSession) throw new Error('stripe_checkout_expiry_unavailable');
    const session = await options.stripe.expireCheckoutSession(stripeSessionId);
    if (session.clerkUserId !== clerkUserId) throw new Error('checkout_session_owner_mismatch');
    if (session.status === 'open') throw new Error('checkout_session_still_open');
    const resolved = await settleProviderCheckout(stripeSessionId, clerkUserId, session.status);
    return { status: session.status, resolved };
  }

  async function refuseClosedLargeCheckout(c: Context, attempt: BillingCheckoutAttemptRecord) {
    const result = attempt.status === 'open' && attempt.stripeSessionId
      ? await expireOpenCheckout(attempt.stripeSessionId, attempt.clerkUserId)
      : undefined;
    if (result?.status === 'complete') {
      return c.json({ error: 'Checkout is already starting', code: 'checkout_pending' }, 409);
    }
    return c.json({ error: 'plan_unavailable' }, 409);
  }

  async function preparedCheckoutResponse(
    c: Context,
    clerkUserId: string,
    attempt: NonNullable<Awaited<ReturnType<typeof getActiveCheckoutAttempt>>>,
    retryFailed = false,
  ) {
    let { planSlug, checkoutUrl } = attempt;
    if (!planSlug) {
      if (!attempt.stripeSessionId || attempt.status !== 'open') {
        return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
      }
      const session = await retrieveOwnedCheckout(attempt.stripeSessionId, clerkUserId);
      if (session.status !== 'open') {
        await settleProviderCheckout(attempt.stripeSessionId, clerkUserId, session.status);
        if (session.status === 'complete') {
          return c.json({ error: 'Checkout is already starting', code: 'checkout_pending' }, 409);
        }
        return c.json({ error: 'Checkout unavailable' }, 404);
      }
      planSlug = checkoutPricePlan(session)?.planSlug ?? null;
      if (!planSlug) throw new Error('checkout_session_selection_missing');
      checkoutUrl = session.url;
    }
    if (LARGE_PLAN_SLUGS.has(planSlug) && !await largePlanSalesOpen(options.flags, clerkUserId)) {
      return refuseClosedLargeCheckout(c, attempt);
    }
    // A metal plan is built after payment: it has no server prepared before billing.
    if (attempt.serverType === METAL_SERVER_TYPE) {
      if (!checkoutUrl) throw new Error('checkout_url_missing');
      return c.json({ url: checkoutUrl }, 200);
    }
    if (attempt.runtimeSlot !== 'primary' || !options.prebilling) {
      if (attempt.runtimeSlot === 'primary' && primaryPrebillingRequired) {
        return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
      }
      if (!checkoutUrl) throw new Error('checkout_url_missing');
      return c.json({ url: checkoutUrl }, 200);
    }
    let status = await options.prebilling.getPreparationStatus({
      checkoutAttemptId: attempt.id,
      clerkUserId,
    });
    if (status === 'failed' && retryFailed) {
      const restarted = await options.prebilling.retryPreparation({
        checkoutAttemptId: attempt.id,
        clerkUserId,
      });
      if (restarted) {
        status = await options.prebilling.getPreparationStatus({
          checkoutAttemptId: attempt.id,
          clerkUserId,
        });
      }
    }
    if (status === 'preparing') {
      return c.json({ status: 'preparing', attemptId: attempt.id }, 202);
    }
    if (status !== 'ready' || !checkoutUrl) {
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }
    return c.json({ url: checkoutUrl }, 200);
  }

  app.post('/checkout', bodyLimit({ maxSize: BILLING_BODY_LIMIT }), async (c) => {
    const clerkUserId = await resolveRouteClerkUserId(c, 'checkout');
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);

    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return c.json({ error: 'Invalid request' }, 400);
      throw err;
    }
    const parsed = CheckoutRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    // 64 GB is contact-us / waitlist only while large-plan-sales is off (fail closed).
    if (LARGE_PLAN_SLUGS.has(parsed.data.planSlug) && !await largePlanSalesOpen(options.flags, clerkUserId)) {
      try {
        const attempt = await getActiveCheckoutAttempt(options.db, clerkUserId, parsed.data.runtimeSlot);
        if (attempt?.status === 'open' && attempt.stripeSessionId) {
          let planSlug = attempt.planSlug;
          if (!planSlug) {
            const session = await retrieveOwnedCheckout(attempt.stripeSessionId, clerkUserId);
            if (session.status !== 'open') {
              await settleProviderCheckout(attempt.stripeSessionId, clerkUserId, session.status);
            } else {
              planSlug = checkoutPricePlan(session)?.planSlug ?? null;
            }
          }
          if (planSlug && LARGE_PLAN_SLUGS.has(planSlug)) return await refuseClosedLargeCheckout(c, attempt);
        }
      } catch (err: unknown) {
        logEvent('ERROR', 'billing.closed_checkout_reconciliation_failed', { clerkUserId, errorName: errorNameOf(err) });
        return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
      }
      return c.json({ error: 'plan_unavailable' }, 409);
    }

    const selectedPlan = DEFAULT_BILLING_PLAN_DEFINITIONS.find((plan) => plan.slug === parsed.data.planSlug);
    const serverType = selectedPlan
      ? resolveServerType(runtimeCatalog, selectedPlan.defaultCatalogSku, parsed.data.regionSlug)
      : null;
    // No machine for this plan in this region: refuse before any attempt or Stripe call.
    if (!serverType) return c.json({ error: 'plan_unavailable_in_region' }, 409);
    const developerToolsWereOmitted = typeof body === 'object'
      && body !== null
      && !Object.hasOwn(body, 'developerTools');
    const developerTools = developerToolsWereOmitted
      ? defaultDeveloperToolsForServerType(serverType)
      : parsed.data.developerTools;

    const checkoutProperties = buildCheckoutTelemetryProperties({ ...parsed.data, developerTools });
    emitTelemetry(BILLING_CHECKOUT_STARTED_EVENT, {
      distinctId: clerkUserId,
      properties: checkoutProperties,
    });

    // A plan on Matrix bare metal never runs on Hetzner (spec 2792 LC-3): with
    // no room it is a waitlist, refused here before any Stripe call or attempt.
    const onMetal = serverType === METAL_SERVER_TYPE;
    if (onMetal) {
      // Only Builder has a metal shape to build.
      const refusal = parsed.data.planSlug !== 'matrix_builder'
        ? 'plan_unavailable'
        : await resolveBuilderAvailability({ env, read: options.builderAvailability }) === 'available' ? null : 'builder_waitlist';
      if (refusal) {
        emitTelemetry(BILLING_CHECKOUT_FAILED_EVENT, {
          distinctId: clerkUserId,
          properties: { ...checkoutProperties, failure_code: refusal, http_status: 409 },
        });
        return c.json({ error: refusal }, 409);
      }
    }
    // Prebilling prepares a Hetzner server before payment; a metal plan has none.
    const prebilling = onMetal ? undefined : options.prebilling;

    const refuseFreeOwner = () => {
      emitTelemetry(BILLING_CHECKOUT_FAILED_EVENT, {
        distinctId: clerkUserId,
        properties: { ...checkoutProperties, failure_code: FREE_UPGRADE_UNAVAILABLE_RESPONSE.code, http_status: 409 },
      });
      return c.json(FREE_UPGRADE_UNAVAILABLE_RESPONSE, 409);
    };
    // ENG-520 launch guard: no paid checkout for a free owner until upgrade (ENG-606)
    // exists. Checked again under the owner lock when the attempt is claimed.
    try {
      if (await ownerOnFreePlan(options.db, clerkUserId)) return refuseFreeOwner();
    } catch (err: unknown) {
      logEvent('ERROR', 'billing.checkout_free_plan_check_failed', { clerkUserId, errorName: errorNameOf(err) });
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }

    const priceId = resolvePriceId(env, parsed.data.planSlug, parsed.data.interval);
    if (!priceId) {
      emitTelemetry(BILLING_CHECKOUT_FAILED_EVENT, {
        distinctId: clerkUserId,
        properties: {
          ...checkoutProperties,
          failure_code: 'missing_price_config',
          http_status: 503,
        },
      });
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }

    try {
      if (options.stripe.apiTimeoutMs > MAX_STRIPE_API_TIMEOUT_MS) {
        throw new Error('stripe_timeout_exceeds_budget');
      }
      const currentTime = now();
      const existingSubscription = await getBillingSubscription(
        options.db,
        clerkUserId,
        parsed.data.runtimeSlot,
        currentTime.toISOString(),
      );
      if (existingSubscription) {
        const existingEntitlement = deriveStripeEntitlement({
          clerkUserId: existingSubscription.clerkUserId,
          stripeCustomerId: existingSubscription.stripeCustomerId,
          stripeSubscriptionId: existingSubscription.stripeSubscriptionId,
          status: existingSubscription.status,
          currentPeriodEnd: existingSubscription.currentPeriodEnd,
          trialStartedAt: existingSubscription.trialStartedAt,
          trialEndsAt: existingSubscription.trialEndsAt,
          trialConvertedAt: existingSubscription.trialConvertedAt,
          firstTrialPaymentFailedAt: existingSubscription.firstTrialPaymentFailedAt,
          items: [{ priceId: existingSubscription.stripePriceId, quantity: 1 }],
        }, {
          priceCatalog: loadStripePriceCatalog(env),
          runtimeCatalog,
          now: currentTime,
        });
        if (getRuntimeAccessDecision(existingEntitlement, currentTime).runtimeProxyAllowed) {
          return c.json({
            error: 'Computer already has billing',
            code: 'runtime_already_subscribed',
          }, 409);
        }
      }
      const settlingAttempt = await getSettlingCheckoutAttempt(
        options.db,
        clerkUserId,
        parsed.data.runtimeSlot,
      );
      if (
        settlingAttempt?.status === 'paid'
        && (
          !existingSubscription
          || Date.parse(settlingAttempt.createdAt) > Date.parse(existingSubscription.latestEventCreatedAt)
        )
      ) {
        return c.json({ error: 'Checkout is already starting', code: 'checkout_pending' }, 409);
      }
      // A client may name this plan's shape from either catalog while Studio v2 rolls
      // out (spec 2792 LC-3); the server keeps choosing its own catalog's shape.
      if (parsed.data.serverType && parsed.data.serverType !== serverType
        && !matrixServerTypesForPlan(parsed.data.planSlug, parsed.data.regionSlug).includes(parsed.data.serverType)) {
        return c.json({ error: 'Invalid request' }, 400);
      }
      if (!developerToolsAllowedForServerType(serverType, developerTools)) {
        return c.json({ error: 'Invalid request' }, 400);
      }
      if (primaryPrebillingRequired && !onMetal && parsed.data.runtimeSlot === 'primary' && !prebilling) {
        return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
      }
      const checkoutClaim = {
        clerkUserId,
        createdAt: currentTime.toISOString(),
        developerTools,
        runtimeSlot: parsed.data.runtimeSlot,
        planSlug: parsed.data.planSlug,
        billingInterval: parsed.data.interval,
        regionSlug: parsed.data.regionSlug,
        serverType,
      };
      // Resolved once per request, before the claim transaction (PostHog is never asked inside it).
      const newCardTrials = parsed.data.runtimeSlot === 'primary'
        && await newCardTrialsEnabledFor({ env, flags: options.flags }, clerkUserId);
      const claimAttempt = () => parsed.data.runtimeSlot === 'primary'
        ? claimCardTrialCheckoutAttempt(options.db, {
            id: randomUUID(),
            ...checkoutClaim,
          }, newCardTrials
            ? resolveNewCardTrialDays(parsed.data.planSlug, starterTrialDays, cardTrialDays)
            : null)
        : claimCheckoutAttempt(options.db, {
            id: randomUUID(),
            ...checkoutClaim,
            trialPeriodDays: null,
          });
      let attempt = await claimAttempt();
      if (!attempt.claimed) {
        const isLegacyOpenAttempt = attempt.attempt.status === 'open'
          && attempt.attempt.stripeSessionId !== null
          && (
            !attempt.attempt.planSlug
            || !attempt.attempt.billingInterval
            || !attempt.attempt.regionSlug
          );
        if (isLegacyOpenAttempt) {
          const legacyStripeSessionId = attempt.attempt.stripeSessionId;
          if (!legacyStripeSessionId) throw new Error('checkout_session_id_missing');
          const session = await retrieveOwnedCheckout(legacyStripeSessionId, clerkUserId);
          if (session.status === 'complete') {
            await settleProviderCheckout(legacyStripeSessionId, clerkUserId, session.status);
            return c.json({ error: 'Checkout is already starting', code: 'checkout_pending' }, 409);
          }
          if (session.status === 'expired') {
            await settleProviderCheckout(legacyStripeSessionId, clerkUserId, session.status);
            attempt = await claimAttempt();
          } else {
            const recoveredPlan = checkoutPricePlan(session);
            if (recoveredPlan && LARGE_PLAN_SLUGS.has(recoveredPlan.planSlug)
              && !await largePlanSalesOpen(options.flags, clerkUserId)) {
              return await refuseClosedLargeCheckout(c, attempt.attempt);
            }
            const recoveredRegion = HistoricalBillingRegionSlugSchema.safeParse(session.regionSlug);
            if (!session.url || !recoveredPlan || !recoveredRegion.success) {
              throw new Error('checkout_session_selection_missing');
            }
            if (
              recoveredPlan.planSlug === parsed.data.planSlug
              && recoveredPlan.interval === parsed.data.interval
              && recoveredRegion.data === parsed.data.regionSlug
            ) {
              return c.json({ url: session.url }, 200);
            }
            return c.json({
              error: 'Checkout selection conflicts with an open session',
              code: 'checkout_selection_conflict',
              selection: {
                planSlug: recoveredPlan.planSlug,
                interval: recoveredPlan.interval,
                regionSlug: recoveredRegion.data,
              },
            }, 409);
          }
        }
      }
      if (!attempt.claimed) {
        if (attempt.attempt.planSlug && LARGE_PLAN_SLUGS.has(attempt.attempt.planSlug)
          && !await largePlanSalesOpen(options.flags, clerkUserId)) {
          return await refuseClosedLargeCheckout(c, attempt.attempt);
        }
        if (attempt.selectionMatches && attempt.attempt.status === 'open' && attempt.attempt.checkoutUrl) {
          return c.json({ url: attempt.attempt.checkoutUrl }, 200);
        }
        if (
          !attempt.selectionMatches
          && attempt.attempt.status === 'open'
          && attempt.attempt.planSlug
          && attempt.attempt.billingInterval
          && attempt.attempt.regionSlug
        ) {
          return c.json({
            error: 'Checkout selection conflicts with an open session',
            code: 'checkout_selection_conflict',
            selection: {
              planSlug: attempt.attempt.planSlug,
              interval: attempt.attempt.billingInterval,
              regionSlug: attempt.attempt.regionSlug,
            },
          }, 409);
        }
        return c.json({
          error: 'Checkout is already starting',
          code: 'checkout_pending',
        }, 409);
      }
      const customer = await getBillingCustomerByClerkUserId(options.db, clerkUserId);
      let preparation: { intentId: string; expiresAt: string } | undefined;
      if (prebilling && parsed.data.runtimeSlot === 'primary') {
        try {
          preparation = await prebilling.createIntent({
            checkoutAttemptId: attempt.attempt.id,
            clerkUserId,
            runtimeSlot: 'primary',
            planSlug: parsed.data.planSlug,
            billingInterval: parsed.data.interval,
            serverType,
            regionSlug: parsed.data.regionSlug,
            developerTools,
            now: currentTime.toISOString(),
          });
        } catch (err: unknown) {
          logEvent('WARNING', 'billing.prebilling_intent_unavailable', { clerkUserId, errorName: errorNameOf(err) });
        }
      }
      if (prebilling && parsed.data.runtimeSlot === 'primary' && !preparation) {
        await abandonCreatingCheckoutAttempt(options.db, attempt.attempt.id, currentTime.toISOString());
        return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
      }
      const googleAnalytics = await rememberGoogleAttribution(options.db, attempt.attempt.id, clerkUserId,
        parsed.data.googleAnalytics, currentTime.toISOString());
      const session = await options.stripe.createCheckoutSession({
        idempotencyKey: attempt.attempt.id,
        clerkUserId,
        customerId: customer?.stripeCustomerId,
        priceId,
        mode: 'subscription',
        automaticTax: true,
        allowPromotionCodes: true,
        regionSlug: parsed.data.regionSlug,
        runtimeSlot: parsed.data.runtimeSlot,
        redditAttributionExpiresAt: createRedditAttributionExpiry(
          attempt.attempt.createdAt,
          attempt.attempt.trialPeriodDays,
        ),
        trialPeriodDays: attempt.attempt.trialPeriodDays,
        paymentMethodMode: attempt.attempt.trialPeriodDays ? 'card_required' : 'dynamic',
        ...(preparation ? {
          prebillingIntentId: preparation.intentId,
          expiresAt: preparation.expiresAt,
        } : {}),
        attribution: parsed.data.attribution,
        googleAnalytics,
        planSlug: parsed.data.planSlug,
        interval: parsed.data.interval,
        successUrl: resolveBillingReturnUrl(env, 'success', parsed.data.returnPath),
        cancelUrl: resolveBillingReturnUrl(env, 'canceled', parsed.data.returnPath),
      });
      if (!await finalizeCheckoutAttempt(options.db, attempt.attempt.id, session.id, session.url)) {
        throw new Error('checkout_attempt_finalize_failed');
      }
      if (preparation) {
        try {
          const started = await prebilling?.startPreparation({
            intentId: preparation.intentId,
            stripeSessionId: session.id,
            stripeSessionExpiresAt: session.expiresAt ?? preparation.expiresAt,
          });
          if (!started) {
            logEvent('INFO', 'billing.prebilling_preparation_deferred', { clerkUserId });
          }
        } catch (err: unknown) {
          logEvent('WARNING', 'billing.prebilling_preparation_unavailable', { clerkUserId, errorName: errorNameOf(err) });
        }
      }
      emitTelemetry(BILLING_CHECKOUT_CREATED_EVENT, {
        distinctId: clerkUserId,
        properties: checkoutProperties,
      });
      return c.json({ url: session.url }, 200);
    } catch (err: unknown) {
      if (err instanceof FreeUpgradeUnavailableError) return refuseFreeOwner();
      logOperatorDetail('[billing] checkout creation failed', err);
      logEvent('ERROR', 'billing.checkout_creation_failed', {
        clerkUserId, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      emitTelemetry(BILLING_CHECKOUT_FAILED_EVENT, {
        distinctId: clerkUserId,
        properties: {
          ...checkoutProperties,
          failure_code: 'stripe_unavailable',
          http_status: 503,
        },
      });
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }
  });

  app.post('/checkout/abandon', bodyLimit({ maxSize: BILLING_BODY_LIMIT }), async (c) => {
    const clerkUserId = await resolveRouteClerkUserId(c, 'checkout abandon');
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return c.json({ error: 'Invalid request' }, 400);
      throw err;
    }
    const parsed = CheckoutAbandonRequestSchema.safeParse(body);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);

    try {
      if (options.stripe.apiTimeoutMs > MAX_STRIPE_API_TIMEOUT_MS) {
        throw new Error('stripe_timeout_exceeds_budget');
      }
      const activeAttempt = await getActiveCheckoutAttempt(
        options.db,
        clerkUserId,
        parsed.data.runtimeSlot,
      );
      if (!activeAttempt) return c.json({ abandoned: false }, 200);
      if (activeAttempt.status !== 'open' || !activeAttempt.stripeSessionId) {
        return c.json({ error: 'Checkout is already starting', code: 'checkout_pending' }, 409);
      }
      const { status, resolved: abandoned } = await expireOpenCheckout(activeAttempt.stripeSessionId, clerkUserId);
      if (status === 'complete') {
        return c.json({ error: 'Checkout is already starting', code: 'checkout_pending' }, 409);
      }
      if (abandoned) {
        emitTelemetry(BILLING_CHECKOUT_EXPIRED_EVENT, {
          distinctId: clerkUserId,
          properties: {
            plan_slug: activeAttempt.planSlug ?? undefined,
            billing_interval: activeAttempt.billingInterval ?? undefined,
            region_slug: activeAttempt.regionSlug ?? undefined,
            runtime_slot: activeAttempt.runtimeSlot,
            expiration_source: 'user_abandon',
          },
        });
      }
      return c.json({ abandoned }, 200);
    } catch (err: unknown) {
      logOperatorDetail('[billing] checkout abandonment failed', err);
      logEvent('ERROR', 'billing.checkout_abandonment_failed', {
        clerkUserId, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }
  });

  app.get('/ai-credit/history', createAiCreditHistoryHandler({
    db: options.db,
    resolveClerkUserId: (c) => resolveRouteClerkUserId(c, 'ai-credit history'),
  }));

  app.post('/ai-credit/checkout', bodyLimit({ maxSize: BILLING_BODY_LIMIT }), createAiCreditCheckoutHandler({
    db: options.db,
    stripe: options.stripe,
    env,
    checkout: aiCreditCheckout,
    fundedAiRepository: options.fundedAiRepository,
    fundedModelProbes: options.fundedModelProbes,
    resolveClerkUserId: (c) => resolveRouteClerkUserId(c, 'ai-credit checkout'),
    now,
    unavailableResponse: BILLING_UNAVAILABLE_RESPONSE,
  }));

  app.get('/checkout/status', async (c) => {
    const clerkUserId = await resolveRouteClerkUserId(c, 'checkout status');
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);
    const parsed = CheckoutPreparationStatusQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);
    try {
      // ENG-520 launch guard: never hand a free owner a payable session URL.
      if (await ownerOnFreePlan(options.db, clerkUserId)) return c.json(FREE_UPGRADE_UNAVAILABLE_RESPONSE, 409);
      const attempt = await getActiveCheckoutAttempt(options.db, clerkUserId, 'primary');
      if (!attempt || attempt.id !== parsed.data.attemptId) {
        return c.json({ error: 'Checkout unavailable' }, 404);
      }
      return await preparedCheckoutResponse(c, clerkUserId, attempt);
    } catch (err: unknown) {
      logEvent('ERROR', 'billing.checkout_status_failed', { clerkUserId, errorName: errorNameOf(err) });
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }
  });

  app.post('/portal', bodyLimit({ maxSize: BILLING_BODY_LIMIT }), async (c) => {
    const clerkUserId = await resolveRouteClerkUserId(c, 'portal');
    if (!clerkUserId) return c.json({ error: 'Unauthorized' }, 401);

    let rawBody: unknown = {};
    const raw = await c.req.text();
    if (raw.trim().length > 0) {
      try {
        rawBody = JSON.parse(raw);
      } catch (err: unknown) {
        if (!(err instanceof SyntaxError)) throw err;
        return c.json({ error: 'Invalid request' }, 400);
      }
    }
    const parsed = PortalRequestSchema.safeParse(rawBody);
    if (!parsed.success) return c.json({ error: 'Invalid request' }, 400);

    try {
      if (options.stripe.apiTimeoutMs > MAX_STRIPE_API_TIMEOUT_MS) {
        throw new Error('stripe_timeout_exceeds_budget');
      }
      const customer = await getBillingCustomerByClerkUserId(options.db, clerkUserId);
      if (!customer) return c.json({ error: 'Billing unavailable' }, 404);
      const session = await options.stripe.createPortalSession({
        customerId: customer.stripeCustomerId,
        returnUrl: resolveBillingReturnUrl(env, 'portal', parsed.data.returnPath),
      });
      return c.json({ url: session.url }, 200);
    } catch (err: unknown) {
      logOperatorDetail('[billing] portal creation failed', err);
      logEvent('ERROR', 'billing.portal_creation_failed', {
        clerkUserId, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      return c.json(BILLING_UNAVAILABLE_RESPONSE, 503);
    }
  });

  app.route('/', createBillingTrackingRoutes({ ...options, resolveClerkUserId: (c) => resolveRouteClerkUserId(c, 'tracking') }));

  app.get('/status', createBillingStatusHandler({
    db: options.db,
    stripe: options.stripe,
    env,
    now,
    cardTrialDays,
    starterTrialDays,
    ...(options.flags ? { flags: options.flags } : {}),
    resolveClerkUserId: (c) => resolveRouteClerkUserId(c, 'status'),
    resolvePublicRecurringPrice,
    resolveRuntimePlacement,
    ...(options.resolveFreePlanEligibility ? { resolveFreePlanEligibility: options.resolveFreePlanEligibility } : {}),
    ...(options.builderAvailability ? { builderAvailability: options.builderAvailability } : {}),
  }));

  app.post('/webhooks/stripe', bodyLimit({ maxSize: STRIPE_WEBHOOK_BODY_LIMIT }), createStripeWebhookHandler(options, emitTelemetry));

  app.all('*', bodyLimit({ maxSize: BILLING_BODY_LIMIT }), (c) => {
    return c.json({ error: 'Not found' }, 404);
  });

  return app;
}

export function getPublicBillingPlans() {
  return DEFAULT_BILLING_PLAN_DEFINITIONS.map((plan) => ({
    slug: plan.slug,
    marketingName: plan.marketingName,
    monthlyUsd: plan.monthlyUsd,
    includedRuntimeSlots: plan.includedRuntimeSlots,
  }));
}
