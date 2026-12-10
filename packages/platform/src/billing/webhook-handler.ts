import { createGooglePurchaseSender } from './google-purchases.js';
import { deliverGooglePurchases, enqueueGooglePurchase, rememberSkippedGoogleAcquisition } from './google-purchase-store.js';
import { invoiceTrackingEvent, invoiceAcquisitionIdentity } from './tracking-events.js';
import { type Context } from 'hono';
import { withAccountDeletionOwnerLock } from '../account-deletion/admission.js';

import { MATRIX_TELEMETRY_EVENTS } from '@matrix-os/observability';

import {
  cancelOutstandingBillingRuntimeActions,
  enqueueBillingRuntimeAction,
  consumeCardTrial,
  getBillingSubscriptionByStripeId,
  getActiveUserMachineByClerkId,
  insertBillingWebhookEvent,
  projectTrialInvoiceEvent,
  resolveCheckoutAttempt,
  runBillingWebhookTransaction,
  upsertBillingEntitlement,
  upsertBillingSubscription,
} from '../db.js';
import {
  deriveStripeEntitlement,
  getRuntimeAccessDecision,
  loadRuntimeCatalog,
  loadStripePriceCatalog,
} from '../billing.js';

import { processAiCreditWebhookEvent } from '../ai-credit-checkout-webhook.js';

import { deliverRedditAttribution } from '../reddit-purchase-attribution.js';

import { type StripeWebhookEvent } from '../billing/stripe-client.js';

import { buildSubscriptionTelemetryProperties } from '../billing/checkout-support.js';
import {
  epochSecondsToIso,
  isFirstPostTrialInvoice,
  isSubscriptionEvent,
  projectSubscription,
  readClerkUserIdFromCheckoutSession,
  readClerkUserIdFromStripeEventObject,
  readClerkUserIdFromStripeMetadata,
  readInvoiceProjection,
  readPrebillingIntentIdFromStripeMetadata,
  readStripeObjectId,
  recomputeStripeSummary,
} from '../billing/stripe-webhook-projection.js';

import type { createBillingRoutes } from '../billing-routes.js';
import { retireFreeOwnerCheckoutAttempt } from '../free-tier/free-owner-billing.js';
import { isFreeMetalRuntime } from '../free-tier/free-runtime.js';
import {
  applyCompensationRefundEvent,
  atOrAfterAdmission,
  blockedCheckoutHoldsSubscription,
  compensatedSubscriptionEnded,
  compensationForSession,
  enqueueCheckoutCompensation,
  FREE_OWNER_CHARGE_COMPENSATION_EVENT,
  freeOwnerSince,
  readInvoiceSubscriptionId,
  rearmCompensationsForSubscription,
  freeEntitlementToRestoreAfterCompensation,
} from '../free-tier/free-owner-compensation.js';
import { errorCodeOf, errorNameOf, logEvent } from '../structured-log.js';
const BILLING_CHECKOUT_COMPLETED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_CHECKOUT_COMPLETED ?? 'matrix_billing_checkout_completed';
const BILLING_CHECKOUT_EXPIRED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_CHECKOUT_EXPIRED ?? 'matrix_billing_checkout_expired';
const BILLING_SUBSCRIPTION_UPDATED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_SUBSCRIPTION_UPDATED ?? 'matrix_billing_subscription_updated';
const BILLING_INVOICE_PAID_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_INVOICE_PAID ?? 'matrix_billing_invoice_paid';
const BILLING_INVOICE_PAYMENT_FAILED_EVENT =
  MATRIX_TELEMETRY_EVENTS.BILLING_INVOICE_PAYMENT_FAILED ?? 'matrix_billing_invoice_payment_failed';
const BILLING_TRIAL_STARTED_EVENT = MATRIX_TELEMETRY_EVENTS.BILLING_TRIAL_STARTED;
const BILLING_TRIAL_WILL_END_EVENT = MATRIX_TELEMETRY_EVENTS.BILLING_TRIAL_WILL_END;
const BILLING_TRIAL_CONVERTED_EVENT = MATRIX_TELEMETRY_EVENTS.BILLING_TRIAL_CONVERTED;
const BILLING_TRIAL_PAYMENT_FAILED_EVENT = MATRIX_TELEMETRY_EVENTS.BILLING_TRIAL_PAYMENT_FAILED;
const TRIAL_PAYMENT_SUSPEND_DELAY_MS = 24 * 60 * 60 * 1000;

export function createStripeWebhookHandler(options: Parameters<typeof createBillingRoutes>[0], emitTelemetry: NonNullable<Parameters<typeof createBillingRoutes>[0]['captureEvent']>) {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  const persistStoredEntitlement = options.upsertEntitlement ?? upsertBillingEntitlement;

  /**
   * ENG-520 launch guard, layer 3, strictly attempt-scoped: a completed
   * Checkout session is compensated only when we recorded it as this owner's
   * checkout attempt and it completed while they were free, or the guard's
   * sweep already queued it. Only that session's payment is refunded, by the
   * free owner billing sweep outside this transaction. Anything else, such as
   * a former paid owner's historical subscription, flows through unchanged.
   */
  async function blockedFreeCheckout(trx: Parameters<typeof enqueueCheckoutCompensation>[0], sessionId: string,
    sessionOwner: string | null, completedAt: number /* Stripe epoch seconds */): Promise<{ attemptId: string; owner: string } | null> {
    const attempt = await trx.executor.selectFrom('billing_checkout_attempts').select(['id', 'clerk_user_id'])
      .where('stripe_session_id', '=', sessionId).executeTakeFirst();
    if (!attempt || (sessionOwner && sessionOwner !== attempt.clerk_user_id)) return null;
    if (await compensationForSession(trx, sessionId)) return { attemptId: attempt.id, owner: attempt.clerk_user_id };
    const since = await freeOwnerSince(trx, attempt.clerk_user_id);
    return since && atOrAfterAdmission(completedAt, since) ? { attemptId: attempt.id, owner: attempt.clerk_user_id } : null;
  }

  /**
   * Billing runtime actions (suspend/resume) target the subscription's own
   * paid runtime only. A former paid or trial owner who joined the free plan
   * keeps their free metal runtime in the same slot: late events for their old
   * subscription must never suspend or resume it (ENG-520 launch guard).
   */
  async function enqueuePaidRuntimeAction(
    trx: Parameters<typeof enqueueBillingRuntimeAction>[0],
    action: Parameters<typeof enqueueBillingRuntimeAction>[1],
  ): Promise<void> {
    const machine = await getActiveUserMachineByClerkId(trx, action.clerkUserId, action.runtimeSlot);
    if (machine && await isFreeMetalRuntime(trx.executor, machine.machineId)) {
      logEvent('INFO', 'billing.free_runtime_action_skipped', { clerkUserId: action.clerkUserId, runtimeSlot: action.runtimeSlot });
      return;
    }
    await enqueueBillingRuntimeAction(trx, action);
  }

  return async (c: Context) => {
    const signature = c.req.header('stripe-signature');
    const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
    if (!signature || !webhookSecret) return c.json({ error: 'Invalid webhook' }, 400);

    const rawBody = await c.req.text();
    let event: StripeWebhookEvent;
    try {
      event = options.stripe.constructWebhookEvent(rawBody, signature, webhookSecret);
    } catch (err: unknown) {
      logEvent('WARNING', 'billing.stripe_webhook_invalid_signature', { errorName: errorNameOf(err) });
      emitTelemetry(MATRIX_TELEMETRY_EVENTS.BILLING_WEBHOOK_FAILED, {
        properties: { reason: 'invalid_signature' },
      });
      return c.json({ error: 'Invalid webhook' }, 400);
    }

    // WS-11 org billing (D7, WS-15 review R1/R3): an org event re-reads Stripe outside any transaction,
    // so it is safe to repeat; it never reaches the per-user branches below. A failure answers 500 so
    // Stripe retries; the event id is recorded in the shared store only after it succeeds.
    if (options.orgBillingWebhook) {
      let orgEvent: Awaited<ReturnType<typeof options.orgBillingWebhook.match>>;
      try {
        orgEvent = await options.orgBillingWebhook.match(event);
        if (orgEvent) await options.orgBillingWebhook.handle(orgEvent);
      } catch (error: unknown) {
        console.warn('[billing] org billing webhook failed:', error instanceof Error ? error.name : typeof error);
        return c.json({ error: 'Webhook processing failed' }, 500);
      }
      if (orgEvent) {
        const processedAt = now().toISOString();
        const recorded = await runBillingWebhookTransaction(options.db, (trx) => insertBillingWebhookEvent(trx, {
          stripeEventId: event.id, eventType: event.type, createdAtFromStripe: epochSecondsToIso(event.created),
          processedAt, status: 'processed', errorCode: null,
        }));
        return c.json(recorded.inserted ? { received: true, processed: true } : { received: true, duplicate: true }, 200);
      }
    }

    // Queue the signed invoice immediately; payment-detail lookup belongs to
    // delivery after billing commits, so analytics cannot delay access recovery.
    const googlePurchase = event.type === 'invoice.paid' ? invoiceTrackingEvent(event.data.object) : null;
    const googleAcquisition = event.type === 'invoice.paid' ? invoiceAcquisitionIdentity(event.data.object) : null;
    let preparationToResume: { intentId: string; clerkUserId: string } | undefined;
    // Owners whose stored entitlement this event wrote: after the commit their plan reaches Clerk
    // and PostHog person properties (ENG-520), so a rolled-back plan is never published.
    const entitlementOwners = new Set<string>();
    // The owner this event resolved from stored billing rows, so a later failure still names them.
    let storedOwner: string | undefined;
    const persistEntitlement: typeof persistStoredEntitlement = async (trx, record) => {
      await persistStoredEntitlement(trx, record);
      entitlementOwners.add(record.clerkUserId);
    };
    try {
      const webhookProcessedAt = now();
      const result = await runBillingWebhookTransaction(options.db, async (trx) => {
        const inserted = await insertBillingWebhookEvent(trx, {
          stripeEventId: event.id,
          eventType: event.type,
          createdAtFromStripe: epochSecondsToIso(event.created),
          processedAt: webhookProcessedAt.toISOString(),
          status: 'processed',
          errorCode: null,
        });
        if (!inserted.inserted) {
          return { received: true, duplicate: true };
        }

        if (googleAcquisition) {
          const owner = readClerkUserIdFromStripeMetadata(
            (event.data.object as { parent?: { subscription_details?: { metadata?: unknown } } }).parent?.subscription_details?.metadata,
          );
          if (owner) await withAccountDeletionOwnerLock(trx, owner, async (locked, admission) => {
            if (!admission.newWorkAllowed) return;
            if (googlePurchase) await enqueueGooglePurchase(locked, {
              ...googlePurchase, eventAt: event.created * 1000,
              needsInvoiceLookup: Boolean(options.stripe.retrieveTrackingInvoice),
            }, webhookProcessedAt.toISOString(), owner);
            else await rememberSkippedGoogleAcquisition(locked, googleAcquisition, webhookProcessedAt.toISOString(), owner);
          }, env);
        }

        if ((event.type === 'refund.updated' || event.type === 'refund.failed' || event.type === 'charge.refund.updated')
          && await applyCompensationRefundEvent(trx, event.data.object, webhookProcessedAt.toISOString(),
            (name, captured) => emitTelemetry(name, captured))) {
          return { received: true, processed: true };
        }

        const aiCreditResult = await processAiCreditWebhookEvent({
          event, trx, repository: options.fundedAiRepository, at: webhookProcessedAt.toISOString(),
        });
        if (aiCreditResult) return aiCreditResult;

        // Checkout session lifecycle drives the settling-attempt status: a
        // confirmed payment marks the attempt `paid` (sticky), an expiry marks
        // it `expired` while open. Confirmed completion supersedes expiry.
        if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.expired') {
          const sessionId = readStripeObjectId(event.data.object);
          const sessionOwner = event.type === 'checkout.session.completed'
            ? readClerkUserIdFromCheckoutSession(event.data.object)
            : null;
          const blocked = sessionId && event.type === 'checkout.session.completed'
            ? await blockedFreeCheckout(trx, sessionId, sessionOwner, event.created)
            : null;
          if (sessionId && blocked) {
            const subscription = (event.data.object as { subscription?: unknown }).subscription;
            const subscriptionId = typeof subscription === 'string'
              ? subscription
              : readStripeObjectId(subscription);
            const at = webhookProcessedAt.toISOString();
            // Queue first, then void the attempt so it no longer holds the free plan as a pending checkout.
            const queued = await enqueueCheckoutCompensation(trx, {
              stripeSessionId: sessionId, checkoutAttemptId: blocked.attemptId, stripeSubscriptionId: subscriptionId, at,
            });
            await retireFreeOwnerCheckoutAttempt(trx, sessionId, 'abandoned', at, true);
            await options.prebilling?.expireCheckout(trx, { stripeSessionId: sessionId, clerkUserId: blocked.owner, now: at });
            if (queued) {
              logEvent('ERROR', 'billing.free_owner_paid_blocked_checkout', {
                clerkUserId: blocked.owner, compensation: 'cancel_and_refund_queued',
              });
              emitTelemetry(FREE_OWNER_CHARGE_COMPENSATION_EVENT, {
                distinctId: blocked.owner,
                properties: { stripe_event_type: event.type, compensation: 'cancel_and_refund_queued' },
              });
            }
            return { received: true, processed: true };
          }
          if (sessionId) {
            await resolveCheckoutAttempt(
              trx,
              sessionId,
              event.type === 'checkout.session.completed' ? 'paid' : 'expired',
              webhookProcessedAt.toISOString(),
              true,
            );
            if (event.type === 'checkout.session.expired') {
              const checkoutObject = event.data.object && typeof event.data.object === 'object'
                ? event.data.object as { metadata?: unknown }
                : undefined;
              const intentId = readPrebillingIntentIdFromStripeMetadata(checkoutObject?.metadata);
              const clerkUserId = readClerkUserIdFromCheckoutSession(event.data.object);
              await options.prebilling?.expireCheckout(trx, {
                stripeSessionId: sessionId,
                ...(intentId ? { intentId } : {}),
                ...(clerkUserId ? { clerkUserId } : {}),
                now: webhookProcessedAt.toISOString(),
              });
            }
          }
          emitTelemetry(
            event.type === 'checkout.session.completed'
              ? BILLING_CHECKOUT_COMPLETED_EVENT
              : BILLING_CHECKOUT_EXPIRED_EVENT,
            {
              distinctId: readClerkUserIdFromCheckoutSession(event.data.object) ?? undefined,
              properties: { stripe_event_type: event.type },
            },
          );
          return { received: true, processed: true };
        }

        if (event.type === 'invoice.paid' || event.type === 'invoice.payment_succeeded') {
          // A payment on a subscription being compensated re-arms it so the sweep refunds it.
          const compensatedSubscription = readInvoiceSubscriptionId(event.data.object);
          if (compensatedSubscription
            && await rearmCompensationsForSubscription(trx, compensatedSubscription, webhookProcessedAt.toISOString())) {
            return { received: true, processed: true };
          }
        }

        if (!isSubscriptionEvent(event.type)) {
          if (event.type !== 'invoice.paid' && event.type !== 'invoice.payment_failed') {
            return { received: true, ignored: true };
          }
          const invoice = readInvoiceProjection(event.data.object);
          if (!invoice) return { received: true, ignored: true };
          const subscription = await getBillingSubscriptionByStripeId(trx, invoice.stripeSubscriptionId);
          if (!subscription) return { received: true, ignored: true };
          storedOwner = subscription.clerkUserId;
          emitTelemetry(
            event.type === 'invoice.paid'
              ? BILLING_INVOICE_PAID_EVENT
              : BILLING_INVOICE_PAYMENT_FAILED_EVENT,
            {
              distinctId: subscription.clerkUserId,
              properties: {
                amount_due_minor: invoice.amountDueMinor,
                amount_paid_minor: invoice.amountPaidMinor,
                currency: invoice.currency,
                plan_slug: subscription.planSlug,
                runtime_slot: subscription.runtimeSlot,
              },
            },
          );
          if (!isFirstPostTrialInvoice(invoice, subscription.trialEndsAt, subscription.trialConvertedAt)) {
            return { received: true, ignored: true };
          }
          const paymentIsRecoveringFailedTrial = Boolean(subscription.firstTrialPaymentFailedAt);
          const eventAt = epochSecondsToIso(event.created);
          const invoiceProjection = await projectTrialInvoiceEvent(trx, {
            stripeSubscriptionId: invoice.stripeSubscriptionId,
            type: event.type,
            eventCreatedAt: eventAt,
            eventId: event.id,
            lifecycleAt: eventAt,
            updatedAt: webhookProcessedAt.toISOString(),
          });
          if (!invoiceProjection?.applied) return { received: true, ignored: true };
          if (!invoiceProjection.lifecycleChanged) return { received: true, processed: true };
          const updated = invoiceProjection.subscription;
          if (event.type === 'invoice.payment_failed') {
            const canceledResumes = await cancelOutstandingBillingRuntimeActions(
              trx,
              updated.stripeSubscriptionId,
              'resume',
              webhookProcessedAt.toISOString(),
            );
            await enqueuePaidRuntimeAction(trx, {
              clerkUserId: updated.clerkUserId,
              runtimeSlot: updated.runtimeSlot,
              stripeSubscriptionId: updated.stripeSubscriptionId,
              action: 'suspend',
              reason: 'trial_payment_failed',
              executeAfter: canceledResumes.running > 0
                ? webhookProcessedAt.toISOString()
                : new Date(Date.parse(eventAt) + TRIAL_PAYMENT_SUSPEND_DELAY_MS).toISOString(),
              createdAt: webhookProcessedAt.toISOString(),
            });
            emitTelemetry(BILLING_TRIAL_PAYMENT_FAILED_EVENT, {
              distinctId: updated.clerkUserId,
              properties: { billing_interval: updated.billingInterval ?? undefined },
            });
          } else {
            const canceledSuspensions = await cancelOutstandingBillingRuntimeActions(
              trx,
              updated.stripeSubscriptionId,
              'suspend',
              webhookProcessedAt.toISOString(),
            );
            const machine = paymentIsRecoveringFailedTrial
              ? await getActiveUserMachineByClerkId(trx, updated.clerkUserId, updated.runtimeSlot)
              : undefined;
            const recoveryRequiresResume = paymentIsRecoveringFailedTrial && (
              canceledSuspensions.running > 0
              || machine?.status === 'suspended'
              || machine?.status === 'suspending'
            );
            if (recoveryRequiresResume) {
              await enqueuePaidRuntimeAction(trx, {
                clerkUserId: updated.clerkUserId,
                runtimeSlot: updated.runtimeSlot,
                stripeSubscriptionId: updated.stripeSubscriptionId,
                action: 'resume',
                reason: 'payment_recovered',
                executeAfter: webhookProcessedAt.toISOString(),
                createdAt: webhookProcessedAt.toISOString(),
              });
            }
            emitTelemetry(BILLING_TRIAL_CONVERTED_EVENT, {
              distinctId: updated.clerkUserId,
              properties: { billing_interval: updated.billingInterval ?? undefined },
            });
          }
          const priceCatalog = loadStripePriceCatalog(env);
          const summary = await recomputeStripeSummary(trx, updated.clerkUserId, priceCatalog, env, webhookProcessedAt);
          if (summary) await persistEntitlement(trx, summary);
          return { received: true, processed: true };
        }

        const projection = await projectSubscription(trx, event.data.object, webhookProcessedAt);
        if (!projection) return { received: true, ignored: true };
        storedOwner = projection.clerkUserId;
        // A subscription from a blocked free checkout is never projected (no paid
        // entitlement on the free VM); its checkout's compensation cancels it.
        if (await blockedCheckoutHoldsSubscription(trx, {
          clerkUserId: projection.clerkUserId,
          runtimeSlot: projection.runtimeSlot,
          stripeSubscriptionId: projection.stripeSubscriptionId,
          subscriptionCreated: (event.data.object as { created?: unknown }).created,
        })) {
          await rearmCompensationsForSubscription(trx, projection.stripeSubscriptionId, webhookProcessedAt.toISOString());
          return { received: true, processed: true };
        }

        const priceCatalog = loadStripePriceCatalog(env);
        const entitlement = deriveStripeEntitlement(projection, {
          priceCatalog,
          runtimeCatalog: loadRuntimeCatalog(env),
          now: webhookProcessedAt,
        });
        const priceEntry = entitlement.stripePriceId
          ? priceCatalog.priceToPlan.get(entitlement.stripePriceId)
          : undefined;
        if (!priceEntry || !entitlement.stripePriceId) {
          return { received: true, ignored: true };
        }
        const recurringItem = projection.items.find(
          (item) => item.priceId === entitlement.stripePriceId,
        );
        // ENG-520: a canceled compensated subscription was refunded, so its period end grants no grace period.
        const refundedPeriod = await compensatedSubscriptionEnded(trx, projection.stripeSubscriptionId, entitlement.status);
        const projectionApplied = await upsertBillingSubscription(trx, {
          stripeSubscriptionId: projection.stripeSubscriptionId,
          stripeCustomerId: projection.stripeCustomerId,
          clerkUserId: projection.clerkUserId,
          runtimeSlot: projection.runtimeSlot,
          planSlug: priceEntry.planSlug,
          stripePriceId: entitlement.stripePriceId,
          billingInterval: recurringItem?.interval ?? priceEntry.interval,
          priceUnitAmountMinor: recurringItem?.unitAmountMinor ?? null,
          priceCurrency: recurringItem?.currency ?? null,
          priceIntervalCount: recurringItem?.intervalCount ?? null,
          priceQuantity: recurringItem?.quantity ?? 1,
          status: entitlement.status,
          currentPeriodEnd: refundedPeriod ? null : projection.currentPeriodEnd ?? null,
          gracePeriodEndsAt: refundedPeriod ? null : entitlement.gracePeriodEndsAt,
          trialStartedAt: projection.trialStartedAt ?? null,
          trialEndsAt: projection.trialEndsAt ?? null,
          trialConvertedAt: projection.trialConvertedAt ?? null,
          firstTrialPaymentFailedAt: projection.firstTrialPaymentFailedAt ?? null,
          latestEventCreatedAt: epochSecondsToIso(event.created),
          latestEventId: event.id,
          updatedAt: webhookProcessedAt.toISOString(),
        });
        if (!projectionApplied) return { received: true, processed: true };
        if (projection.status === 'trialing' && !projection.firstTrialPaymentFailedAt) {
          const canceledSuspensions = await cancelOutstandingBillingRuntimeActions(
            trx,
            projection.stripeSubscriptionId,
            'suspend',
            webhookProcessedAt.toISOString(),
          );
          const machine = await getActiveUserMachineByClerkId(
            trx,
            projection.clerkUserId,
            projection.runtimeSlot,
          );
          if (
            canceledSuspensions.running > 0
            || machine?.status === 'suspended'
            || machine?.status === 'suspending'
          ) {
            await enqueuePaidRuntimeAction(trx, {
              clerkUserId: projection.clerkUserId,
              runtimeSlot: projection.runtimeSlot,
              stripeSubscriptionId: projection.stripeSubscriptionId,
              action: 'resume',
              reason: 'billing_recovered',
              executeAfter: webhookProcessedAt.toISOString(),
              createdAt: webhookProcessedAt.toISOString(),
            });
          }
        }
        const summary = await recomputeStripeSummary(trx, projection.clerkUserId, priceCatalog, env, webhookProcessedAt);
        if (summary) await persistEntitlement(trx, summary);
        // ENG-520: a compensated pre-rollout subscription that is now canceled leaves no paid rights.
        const restoredFree = await freeEntitlementToRestoreAfterCompensation(trx, {
          clerkUserId: projection.clerkUserId, stripeSubscriptionId: projection.stripeSubscriptionId, at: webhookProcessedAt,
        });
        if (restoredFree) await persistEntitlement(trx, restoredFree);
        if (
          summary
          && projection.prebillingIntentId
          && getRuntimeAccessDecision(summary, webhookProcessedAt).runtimeProxyAllowed
        ) {
          if (!options.prebilling) throw new Error('prebilling_authorization_unavailable');
          const authorization = await options.prebilling.authorizeSubscription(trx, {
            intentId: projection.prebillingIntentId,
            clerkUserId: projection.clerkUserId,
            runtimeSlot: projection.runtimeSlot,
            now: webhookProcessedAt.toISOString(),
          });
          if (!authorization.authorized) {
            preparationToResume = {
              intentId: projection.prebillingIntentId,
              clerkUserId: projection.clerkUserId,
            };
          }
        }
        const telemetryMachine = await getActiveUserMachineByClerkId(
          trx,
          projection.clerkUserId,
          projection.runtimeSlot,
        );
        emitTelemetry(BILLING_SUBSCRIPTION_UPDATED_EVENT, {
          distinctId: entitlement.clerkUserId,
          properties: buildSubscriptionTelemetryProperties({
            entitlement,
            recurringItem,
            runtimeSlot: projection.runtimeSlot,
            regionSlug: projection.regionSlug,
            machine: telemetryMachine,
          }),
        });
        if (event.type === 'customer.subscription.created' && projection.status === 'trialing') {
          await consumeCardTrial(trx, projection.clerkUserId, webhookProcessedAt.toISOString());
          emitTelemetry(BILLING_TRIAL_STARTED_EVENT, { distinctId: projection.clerkUserId });
        }
        if (event.type === 'customer.subscription.trial_will_end') {
          emitTelemetry(BILLING_TRIAL_WILL_END_EVENT, { distinctId: projection.clerkUserId });
        }
        if (
          projection.trialEndsAt
          && !projection.trialConvertedAt
          && (projection.status === 'canceled' || projection.status === 'unpaid' || projection.status === 'ended')
        ) {
          const canceledResumes = await cancelOutstandingBillingRuntimeActions(
            trx,
            projection.stripeSubscriptionId,
            'resume',
            webhookProcessedAt.toISOString(),
          );
          await enqueuePaidRuntimeAction(trx, {
            clerkUserId: projection.clerkUserId,
            runtimeSlot: projection.runtimeSlot,
            stripeSubscriptionId: projection.stripeSubscriptionId,
            action: 'suspend',
            reason: 'trial_ended_unpaid',
            executeAfter: canceledResumes.running > 0
              ? webhookProcessedAt.toISOString()
              : new Date(
                Date.parse(projection.trialEndsAt) + TRIAL_PAYMENT_SUSPEND_DELAY_MS,
              ).toISOString(),
            createdAt: webhookProcessedAt.toISOString(),
          });
        }
        return { received: true, processed: true };
      });
      for (const owner of entitlementOwners) {
        try {
          options.planSync?.schedule(owner);
        } catch (err: unknown) {
          logEvent('ERROR', 'billing.plan_sync_schedule_failed', { clerkUserId: owner, errorName: errorNameOf(err) });
        }
      }
      if (preparationToResume && options.prebilling) {
        void options.prebilling.resumePreparation(preparationToResume).catch((err: unknown) => {
          logEvent('ERROR', 'billing.paid_preparation_kick_failed', {
            clerkUserId: preparationToResume?.clerkUserId,
            intentId: preparationToResume?.intentId ?? 'unknown',
            errorName: errorNameOf(err),
          });
        });
      }
      if (googlePurchase && env.GOOGLE_ANALYTICS_MEASUREMENT_ID && env.GOOGLE_ANALYTICS_API_SECRET) {
        const delivery = await deliverGooglePurchases(options.db, createGooglePurchaseSender(env, fetch,
          options.stripe.retrieveTrackingInvoice?.bind(options.stripe)), now().toISOString(), googlePurchase.subscriptionId);
        if (delivery.failed || delivery.pending) throw new Error('GooglePurchaseDeliveryError');
      }
      const clearSubscriptionAttribution = options.stripe.clearSubscriptionAttribution?.bind(options.stripe);
      await deliverRedditAttribution(
        event,
        options.redditConversions,
        clearSubscriptionAttribution ? { clearSubscriptionAttribution } : undefined,
      );
      return c.json(result, 200);
    } catch (err: unknown) {
      logEvent('ERROR', 'billing.stripe_webhook_processing_failed', {
        clerkUserId: storedOwner ?? readClerkUserIdFromStripeEventObject(event.data.object) ?? undefined,
        stripeEventType: event.type, errorName: errorNameOf(err), errorCode: errorCodeOf(err),
      });
      emitTelemetry(MATRIX_TELEMETRY_EVENTS.BILLING_WEBHOOK_FAILED, {
        properties: { reason: 'processing_error', event_type: event.type },
      });
      return c.json({ error: 'Webhook processing failed' }, 500);
    }
  };
}
