// A Matrix account behind the App Store world: the journey, billing status,
// the region route and build starts, for suites that drive the real gate
// (`app/index.tsx`) through 6.1 and back. Faked at `fetch`, like the platform.
import {
  MATRIX_APP_STORE_CREDIT_PRODUCTS,
  MATRIX_APP_STORE_PLAN_PRODUCTS,
  resolveMatrixAppStoreProduct,
  type MatrixHostedBillingPlanSlug,
  type MatrixHostedBillingRegionSlug,
} from "@matrix-os/contracts";

import { createAppStoreWorld } from "./app-store-test-world";

/** Where each plan is sold in these tests, and its machine there. */
export const PLAN_REGIONS: Record<MatrixHostedBillingPlanSlug, Array<{ regionSlug: MatrixHostedBillingRegionSlug; vcpus: number; memoryGb: number; diskGb: number }>> = {
  matrix_starter: [
    { regionSlug: "region_fsn1", vcpus: 2, memoryGb: 4, diskGb: 80 },
    { regionSlug: "region_ash", vcpus: 2, memoryGb: 4, diskGb: 80 },
    { regionSlug: "region_hil", vcpus: 3, memoryGb: 4, diskGb: 80 },
  ],
  matrix_builder: [
    { regionSlug: "region_fsn1", vcpus: 8, memoryGb: 16, diskGb: 320 },
    { regionSlug: "region_hel1", vcpus: 8, memoryGb: 16, diskGb: 320 },
  ],
  matrix_max: [{ regionSlug: "region_fsn1", vcpus: 12, memoryGb: 24, diskGb: 480 }],
};

const NOW = "2026-12-15T10:00:00.000Z";
const RENEWS = "2027-01-15T10:00:00.000Z";

/** What the platform knows about the signed-in owner. */
export class FakeMatrixAccount {
  /** An App Store plan; `regionSlug` null when it reached the server without one. */
  plan: { planSlug: MatrixHostedBillingPlanSlug; regionSlug: MatrixHostedBillingRegionSlug | null } | null = null;
  /** The plan's entitlement status; `canceled` once Apple stopped renewing it. */
  planStatus: "active" | "past_due" | "canceled" = "active";
  /** When Apple's billing grace period ends, while `past_due`. */
  graceEndsAt: string | null = null;
  free: "eligible" | "invite_required" | "none" = "eligible";
  building = false;
  /** A build start the platform refuses, as `{ status, error }`. */
  startRefusal: { status: number; error: string } | null = null;
  regionRefusal: "capacity_unavailable" | null = null;
  /** The region route answers once this settles. */
  regionHeld: Promise<void> | null = null;
  /** The region request fails on the network. */
  regionDown = false;
  /** Overrides where the plan is sold, as status names it (`allowedSelections`); `[]` for nowhere. */
  soldRegions: MatrixHostedBillingRegionSlug[] | null = null;
  /** Billing status answers 503 while set. */
  statusDown = false;
  /** Billing status answers once this settles. */
  statusHeld: Promise<void> | null = null;
  readonly starts: Array<"free" | "paid"> = [];
  readonly regionChoices: string[] = [];
  statusChecks = 0;

  /**
   * The plan while it gives the owner a computer, as the platform decides
   * (`getRuntimeAccessDecision`): active, or Apple's billing retry while its
   * grace period lasts. Billing retry after grace gives none.
   */
  get livePlan() {
    if (this.planStatus === "canceled") return null;
    if (this.planStatus === "past_due" && this.graceEndsAt === null) return null;
    return this.plan;
  }

  journey() {
    if (this.building) {
      return { phase: "provisioning", detail: "Building", nextAction: { kind: "wait" }, progress: { stage: "creating_server", startedAt: NOW } };
    }
    if (this.livePlan) {
      return this.livePlan.regionSlug
        ? { phase: "install_choices_required", detail: "Set up your Matrix computer.", nextAction: { kind: "start_provision" } }
        : { phase: "install_choices_required", detail: "Choose where your Matrix computer runs.", nextAction: { kind: "choose_region" } };
    }
    if (this.free === "eligible") {
      return { phase: "install_choices_required", detail: "Set up your free Matrix computer.", nextAction: { kind: "start_provision" } };
    }
    return {
      phase: "plan_required",
      detail: "Choose a plan to create your Matrix computer.",
      nextAction: { kind: "open_plans", url: "https://app.matrix-os.com/?plans=1" },
      ...(this.free === "invite_required" ? { freePlan: { status: "invite_required" } } : {}),
    };
  }

  status(canPurchaseInApp: boolean) {
    const plan = this.plan;
    const product = plan ? MATRIX_APP_STORE_PLAN_PRODUCTS.find((candidate) => candidate.planSlug === plan.planSlug)! : null;
    return {
      entitlement: plan && product ? {
        source: "app_store",
        planSlug: plan.planSlug,
        status: this.planStatus,
        maxRuntimeSlots: 1,
        includedRuntimeSlots: 1,
        addonRuntimeSlots: 0,
        allowedPlanSlugs: [plan.planSlug],
        allowedSelections: (this.soldRegions ?? PLAN_REGIONS[plan.planSlug].map((machine) => machine.regionSlug))
          .map((regionSlug) => ({ planSlug: plan.planSlug, regionSlug })),
        portalAvailable: false,
        billingInterval: "monthly",
        recurringPrice: null,
        runtimePlacement: null,
        gracePeriodEndsAt: this.planStatus === "past_due" ? this.graceEndsAt : null,
        trialStartedAt: null,
        trialEndsAt: null,
        trialConvertedAt: null,
        firstTrialPaymentFailedAt: null,
        effectiveFrom: NOW,
        effectiveUntil: RENEWS,
        updatedAt: NOW,
        appStore: { productId: product.productId, autoRenew: true, expiresAt: RENEWS, inGracePeriod: this.planStatus === "past_due" && this.graceEndsAt !== null },
      } : null,
      // An owner who can take the free plan has access whatever their paid plan says (billing-status-route.ts).
      access: this.livePlan || this.free === "eligible"
        ? { runtimeProxyAllowed: true, reason: "active" }
        : { runtimeProxyAllowed: false, reason: this.plan && this.planStatus === "past_due" ? "payment_required" : "no_entitlement" },
      trialOffer: { eligible: false, durationDays: 7 },
      activeCheckout: null,
      canPurchaseInApp,
      appStoreOffer: canPurchaseInApp ? {
        plans: MATRIX_APP_STORE_PLAN_PRODUCTS.map((candidate) => ({
          planSlug: candidate.planSlug,
          productId: candidate.productId,
          machines: PLAN_REGIONS[candidate.planSlug],
        })),
        creditPacks: plan
          ? MATRIX_APP_STORE_CREDIT_PRODUCTS.map((candidate) => ({ pack: candidate.pack, productId: candidate.productId }))
          : [],
      } : null,
    };
  }
}

/** StoreKit, the App Store routes and the owner's account, all behind `fetch`. */
export function createPaywallWorld() {
  const world = createAppStoreWorld();
  const account = new FakeMatrixAccount();
  const platformFetch = world.platform.fetch;

  world.fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    switch (url.pathname) {
      case "/api/journey":
        return json(200, account.journey());
      case "/api/journey/retry-provision":
        if (account.startRefusal) return json(account.startRefusal.status, { error: account.startRefusal.error });
        if (account.livePlan && !account.livePlan.regionSlug) return json(409, { error: "region_required" });
        if (!account.livePlan && account.free !== "eligible") return json(402, { error: "plan_required" });
        account.starts.push(account.livePlan ? "paid" : "free");
        account.building = true;
        return json(202, { status: "provisioning" });
      case "/billing/status":
        account.statusChecks += 1;
        world.platform.statusQueries.push(url.searchParams);
        if (account.statusHeld) await account.statusHeld;
        if (account.statusDown) return json(503, { error: "Billing unavailable", code: "billing_unavailable" });
        return json(200, account.status(world.platform.canPurchaseInApp));
      case "/billing/app-store/region":
        account.regionChoices.push(String(body.regionSlug));
        if (account.regionHeld) await account.regionHeld;
        if (account.regionDown) throw new TypeError("Network request failed");
        if (!account.plan) return json(409, { error: "Purchase unavailable", code: "unavailable" });
        if (account.regionRefusal) return json(409, { error: "Purchase unavailable", code: account.regionRefusal });
        account.plan.regionSlug ??= body.regionSlug as MatrixHostedBillingRegionSlug;
        return json(200, { regionSlug: account.plan.regionSlug });
      case "/billing/app-store/transactions": {
        const response = await platformFetch(input, init);
        // The server applied a plan purchase: the owner has the plan, in the intent's region.
        const answer = response.ok ? await response.clone().json() as { status?: string } : {};
        const transactionId = String(body.signedTransaction ?? "").replace(/^jws\./, "");
        const productId = world.storeKit.unfinished.get(transactionId)?.productId ?? world.storeKit.entitlements.get(transactionId)?.productId;
        const product = productId ? resolveMatrixAppStoreProduct(productId) : undefined;
        if (answer.status === "active" && product?.kind === "plan") {
          const intent = [...world.platform.intents].reverse().find((candidate) => candidate.kind === "plan");
          account.plan = {
            planSlug: product.planSlug,
            regionSlug: (intent?.regionSlug as MatrixHostedBillingRegionSlug | undefined) ?? null,
          };
        }
        return response;
      }
      default:
        return platformFetch(input, init);
    }
  });

  return { ...world, account };
}

export type PaywallWorld = ReturnType<typeof createPaywallWorld>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
