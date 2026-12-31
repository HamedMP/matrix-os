import {
  MatrixBillingStatusSchema,
  MatrixBillingStatusV2Schema,
  type MatrixBillingPublicEntitlementV2,
  type MatrixBillingStatusV2,
} from "@matrix-os/contracts";
import { projectLegacyEntitlementSource } from "../../packages/platform/src/app-store/entitlement-source.js";

/** What the platform stores for an App Store plan (`deriveAppStoreEntitlement`), named by how Billing shows it. */
export type AppStorePlanFixture = "live" | "renewal-off" | "grace" | "paused" | "ended-unpaid" | "ended";

// Noon UTC, so the calendar day is the same in every test time zone.
const RENEWS_AT = "2027-01-15T12:00:00.000Z";
const GRACE_ENDS_AT = "2027-01-18T12:00:00.000Z";

type Overrides = {
  entitlement: Partial<MatrixBillingPublicEntitlementV2>;
  appStore?: Partial<NonNullable<MatrixBillingPublicEntitlementV2["appStore"]>>;
  access: { runtimeProxyAllowed: boolean; reason: "active" | "grace_period" | "payment_required" };
};

const STATES: Record<AppStorePlanFixture, Overrides> = {
  live: { entitlement: { status: "active" }, access: { runtimeProxyAllowed: true, reason: "active" } },
  "renewal-off": {
    entitlement: { status: "active" },
    appStore: { autoRenew: false },
    access: { runtimeProxyAllowed: true, reason: "active" },
  },
  grace: {
    entitlement: { status: "past_due", gracePeriodEndsAt: GRACE_ENDS_AT },
    appStore: { inGracePeriod: true },
    access: { runtimeProxyAllowed: true, reason: "grace_period" },
  },
  paused: { entitlement: { status: "past_due" }, access: { runtimeProxyAllowed: false, reason: "payment_required" } },
  "ended-unpaid": {
    entitlement: { status: "canceled", effectiveUntil: RENEWS_AT },
    access: { runtimeProxyAllowed: false, reason: "payment_required" },
  },
  ended: {
    entitlement: { status: "canceled", effectiveUntil: RENEWS_AT },
    appStore: { autoRenew: false },
    access: { runtimeProxyAllowed: false, reason: "payment_required" },
  },
};

/** A `/billing/status?entitlementSourceVersion=2` body, checked by the contract the platform answers with. */
export function appStoreBillingStatus(state: AppStorePlanFixture): MatrixBillingStatusV2 {
  const { entitlement, appStore, access } = STATES[state];
  return MatrixBillingStatusV2Schema.parse({
    entitlement: {
      source: "app_store",
      planSlug: "matrix_starter",
      status: "active",
      maxRuntimeSlots: 1,
      includedRuntimeSlots: 1,
      addonRuntimeSlots: 0,
      allowedPlanSlugs: ["matrix_starter"],
      allowedSelections: [],
      portalAvailable: false,
      billingInterval: "monthly",
      recurringPrice: null,
      runtimePlacement: null,
      gracePeriodEndsAt: null,
      trialStartedAt: null,
      trialEndsAt: null,
      trialConvertedAt: null,
      firstTrialPaymentFailedAt: null,
      effectiveFrom: "2026-12-15T12:00:00.000Z",
      effectiveUntil: null,
      updatedAt: "2026-12-15T12:00:00.000Z",
      ...entitlement,
      appStore: {
        productId: "com.matrixos.mobile.plan.starter.monthly",
        autoRenew: true,
        expiresAt: RENEWS_AT,
        inGracePeriod: false,
        machine: null,
        ...appStore,
      },
    },
    access,
    trialOffer: { eligible: false, durationDays: 3 },
    activeCheckout: null,
    canPurchaseInApp: false,
    appStoreOffer: null,
  });
}

/**
 * The platform's answer to the status version a client asked for: without
 * version 2 the plan is projected as `override`, by the platform's own function.
 */
export function answerBillingStatus(requestUrl: string, status: MatrixBillingStatusV2): unknown {
  const { searchParams } = new URL(requestUrl, "https://app.matrix-os.com");
  if (searchParams.get("entitlementSourceVersion") === "2") return status;
  const { canPurchaseInApp: _canPurchaseInApp, appStoreOffer: _appStoreOffer, entitlement, ...released } = status;
  if (!entitlement) return MatrixBillingStatusSchema.parse({ ...released, entitlement });
  const { appStore: _appStore, ...stored } = entitlement;
  return MatrixBillingStatusSchema.parse({ ...released, entitlement: projectLegacyEntitlementSource(stored) });
}

export function appStoreEntitlement(state: AppStorePlanFixture): MatrixBillingPublicEntitlementV2 {
  const { entitlement } = appStoreBillingStatus(state);
  if (!entitlement) throw new Error("App Store billing fixture has no entitlement");
  return entitlement;
}
