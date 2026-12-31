import { MATRIX_HOSTED_BILLING_PLANS, type MatrixBillingPublicEntitlementV2 } from "@matrix-os/contracts";

/**
 * What Billing shows an owner whose plan was bought in the iOS app (spec 2796,
 * layer E3), from billing status v2. Web Desktop, Web Canvas, Web Mobile and
 * Electron Desktop share it. States and copy follow Native Mobile's Billing
 * (`apps/mobile/lib/app-store/billing.ts`). Pure.
 */

/** Where Apple lets the owner cancel the subscription or change how they pay. */
export const APPLE_SUBSCRIPTIONS_URL = "https://apps.apple.com/account/subscriptions";

export const APP_STORE_BILLING_COPY = {
  billedBy: "Billed by the App Store, manage it on your iPhone or iPad.",
  howToManage: "Cancel or update payment in the App Store, or in Settings on your iPhone or iPad.",
} as const;

/**
 * - `live`: the plan works; renewal may be off.
 * - `grace`: a renewal failed and access goes on until Apple's grace period ends.
 * - `paused`: the grace period is over and Apple still retries the payment.
 * - `ended`: Apple bills nothing any more.
 */
export type AppStoreBillingState = "live" | "grace" | "paused" | "ended";

export interface AppStoreBillingView {
  state: AppStoreBillingState;
  /** Apple bills the plan or still tries to, so the server refuses Stripe checkout and the portal. */
  billsOwner: boolean;
  planLabel: string;
  statusLabel: "Active" | "Paused" | "Ended";
  facts: Array<{ label: string; value: string }>;
  notice: { tone: "neutral" | "warning"; title: string; body: string } | null;
  /** The label of the link to {@link APPLE_SUBSCRIPTIONS_URL}. */
  manageLabel: "Manage subscription" | "Update payment method";
}

/** The App Store view of an entitlement; null when Apple did not sell the plan. */
export function appStoreBillingView(
  entitlement: MatrixBillingPublicEntitlementV2 | null | undefined,
): AppStoreBillingView | null {
  if (entitlement?.source !== "app_store") return null;
  const state = billingState(entitlement);
  const planLabel = MATRIX_HOSTED_BILLING_PLANS.find((plan) => plan.slug === entitlement.planSlug)?.label ?? "Matrix";
  const date = stateDate(state, entitlement);
  return {
    state,
    billsOwner: state !== "ended",
    planLabel,
    statusLabel: state === "paused" ? "Paused" : state === "ended" ? "Ended" : "Active",
    facts: [...(date ? [date] : []), { label: "Billed by", value: "App Store" }],
    notice: billingNotice(state, planLabel, date?.value ?? null, entitlement.appStore?.autoRenew),
    manageLabel: state === "grace" || state === "paused" ? "Update payment method" : "Manage subscription",
  };
}

function billingState({ status, appStore }: MatrixBillingPublicEntitlementV2): AppStoreBillingState {
  if (status === "active" || status === "trialing") return "live";
  if (status === "past_due") return appStore?.inGracePeriod ? "grace" : "paused";
  return "ended";
}

function stateDate(
  state: AppStoreBillingState,
  { appStore, gracePeriodEndsAt, effectiveUntil }: MatrixBillingPublicEntitlementV2,
): { label: string; value: string } | null {
  const [label, at] = state === "live"
    ? [appStore?.autoRenew ? "Renews" : "Ends", appStore?.expiresAt]
    : state === "grace"
      ? ["Payment due", gracePeriodEndsAt]
      : state === "ended"
        ? ["Ended", effectiveUntil ?? appStore?.expiresAt]
        : ["", null];
  const value = billingDate(at);
  return value ? { label, value } : null;
}

function billingNotice(
  state: AppStoreBillingState,
  planLabel: string,
  date: string | null,
  autoRenew: boolean | undefined,
): AppStoreBillingView["notice"] {
  switch (state) {
    case "live":
      if (autoRenew !== false) return null;
      return {
        tone: "neutral",
        title: date ? `Your ${planLabel} plan ends on ${date}` : `Your ${planLabel} plan won’t renew`,
        body: "Its renewal is off, so Apple won’t charge you again.",
      };
    case "grace":
      return {
        tone: "warning",
        title: "Apple couldn’t renew your plan",
        body: date
          ? `Update your payment method in the App Store by ${date} to keep ${planLabel}. Your computer keeps running until then.`
          : `Update your payment method in the App Store to keep ${planLabel}.`,
      };
    case "paused":
      return {
        tone: "warning",
        title: "Your App Store payment didn’t go through",
        body: `Your computer is paused. Update your payment method in the App Store to keep ${planLabel}.`,
      };
    case "ended": {
      // Apple leaves renewal on for a subscription that stopped because a payment failed.
      const why = autoRenew
        ? "Apple couldn’t take the payment, so the subscription stopped."
        : "The subscription ended.";
      return {
        tone: "neutral",
        title: `Your ${planLabel} plan has ended`,
        body: `${why} Your computer is paused until you subscribe again.`,
      };
    }
  }
}

const dateFormatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

function billingDate(iso: string | null | undefined): string | null {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? dateFormatter.format(date) : null;
}
