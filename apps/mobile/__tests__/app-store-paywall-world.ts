// A Matrix account behind the App Store world: the journey, billing status,
// the region route and build starts, for suites that drive the real gate
// (`app/index.tsx`) through 6.1 and back. Faked at `fetch`, like the platform.
import {
  MATRIX_APP_STORE_CREDIT_PRODUCTS,
  MATRIX_APP_STORE_PLAN_PRODUCTS,
  MATRIX_HOSTED_BILLING_REGIONS,
  resolveMatrixAppStoreProduct,
  type MatrixHostedBillingPlanSlug,
  type MatrixHostedBillingRegionSlug,
} from "@matrix-os/contracts";

import { createAppStoreWorld, sessionToken } from "./app-store-test-world";

type PlanRegions = Record<MatrixHostedBillingPlanSlug, Array<{ regionSlug: MatrixHostedBillingRegionSlug; vcpus: number; memoryGb: number; diskGb: number }>>;

/** Where each plan is sold in these tests, and its machine there. */
export const PLAN_REGIONS: PlanRegions = {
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

/** Every plan sold in Nuremberg and Hillsboro, where the same plan has a smaller machine (the catalog's sizes). */
export const PLANS_IN_EUROPE_AND_US: PlanRegions = {
  matrix_starter: [
    { regionSlug: "region_nbg1", vcpus: 2, memoryGb: 4, diskGb: 80 },
    { regionSlug: "region_hil", vcpus: 3, memoryGb: 4, diskGb: 80 },
  ],
  matrix_builder: [
    { regionSlug: "region_nbg1", vcpus: 8, memoryGb: 16, diskGb: 320 },
    { regionSlug: "region_hil", vcpus: 4, memoryGb: 8, diskGb: 160 },
  ],
  matrix_max: [
    { regionSlug: "region_nbg1", vcpus: 12, memoryGb: 24, diskGb: 480 },
    { regionSlug: "region_hil", vcpus: 8, memoryGb: 16, diskGb: 240 },
  ],
};

const NOW = "2026-12-15T10:00:00.000Z";
const RENEWS = "2027-01-15T10:00:00.000Z";
const ENDED = "2026-12-10T10:00:00.000Z";

function placementOf(regionSlug: MatrixHostedBillingRegionSlug) {
  const region = MATRIX_HOSTED_BILLING_REGIONS.find((candidate) => candidate.slug === regionSlug)!;
  const networkZone = regionSlug === "region_ash" ? "us-east" : regionSlug === "region_hil" ? "us-west" : "eu-central";
  return { regionSlug, label: region.label, countryLabel: region.label, networkZone };
}

/** What the platform knows about the signed-in owner. */
export class FakeMatrixAccount {
  /** An App Store plan; `regionSlug` null when it reached the server without one. */
  plan: { planSlug: MatrixHostedBillingPlanSlug; regionSlug: MatrixHostedBillingRegionSlug | null } | null = null;
  /** The plan's entitlement status; `canceled` once Apple stopped renewing it. */
  planStatus: "active" | "past_due" | "canceled" = "active";
  /** When Apple's billing grace period ends, while `past_due`. */
  graceEndsAt: string | null = null;
  /** The computer exists: billing status names where it runs (`runtimePlacement`). */
  computer = false;
  /**
   * Whether the App Store plan renews; off once the owner cancelled in Apple's
   * sheet. Apple leaves it on for a plan that ended because a payment failed.
   */
  autoRenew = true;
  /** The plan the next renewal moves to, once Apple told the platform (status v3). */
  renewalPlan: MatrixHostedBillingPlanSlug | null = null;
  /** A platform from before status v3, which refuses to be asked for it. */
  beforeStatusV3 = false;
  /**
   * The size of the computer as it runs, when it differs from the plan's in
   * its region: a plan change does not resize it. `unknown` for a machine the
   * server's catalog no longer names.
   */
  computerSize: { vcpus: number; memoryGb: number; diskGb: number } | "unknown" | null = null;
  /** Where each plan is sold, and its machine there. */
  planRegions: PlanRegions = PLAN_REGIONS;
  /** A plan billed by Stripe on the web, in place of an App Store plan. */
  webPlan: MatrixHostedBillingPlanSlug | null = null;
  webPlanStatus: "active" | "canceled" = "active";
  /** A plan Matrix granted (`override`), in place of an App Store plan. */
  grantedPlan: MatrixHostedBillingPlanSlug | "internal" | null = null;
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
  /** Credit sales (`app-store-credit-purchases`) are on: a paid owner is offered the packs. */
  creditForSale = true;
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

  /** The entitlement billing status v3 names: the App Store plan, a plan billed on the web, or a free computer. */
  entitlement() {
    const common = {
      maxRuntimeSlots: 1,
      includedRuntimeSlots: 1,
      addonRuntimeSlots: 0,
      recurringPrice: null,
      trialStartedAt: null,
      trialEndsAt: null,
      trialConvertedAt: null,
      firstTrialPaymentFailedAt: null,
      effectiveFrom: NOW,
      updatedAt: NOW,
    };
    const plan = this.plan;
    if (plan) {
      const product = MATRIX_APP_STORE_PLAN_PRODUCTS.find((candidate) => candidate.planSlug === plan.planSlug)!;
      const ended = this.planStatus === "canceled";
      return {
        ...common,
        source: "app_store",
        planSlug: plan.planSlug,
        status: this.planStatus,
        allowedPlanSlugs: [plan.planSlug],
        allowedSelections: (this.soldRegions ?? this.planRegions[plan.planSlug].map((machine) => machine.regionSlug))
          .map((regionSlug) => ({ planSlug: plan.planSlug, regionSlug })),
        portalAvailable: false,
        billingInterval: "monthly",
        runtimePlacement: this.computer && plan.regionSlug ? placementOf(plan.regionSlug) : null,
        gracePeriodEndsAt: this.planStatus === "past_due" ? this.graceEndsAt : null,
        effectiveUntil: ended ? ENDED : RENEWS,
        appStore: {
          productId: product.productId,
          autoRenew: this.autoRenew,
          expiresAt: ended ? ENDED : RENEWS,
          inGracePeriod: this.planStatus === "past_due" && this.graceEndsAt !== null,
          machine: this.computer && plan.regionSlug ? this.runningSize(plan.planSlug, plan.regionSlug) : null,
        },
      };
    }
    if (this.grantedPlan) {
      return {
        ...common,
        source: "override",
        planSlug: this.grantedPlan,
        status: "active",
        allowedPlanSlugs: [],
        allowedSelections: [],
        portalAvailable: false,
        billingInterval: null,
        runtimePlacement: null,
        gracePeriodEndsAt: null,
        effectiveUntil: null,
        appStore: null,
      };
    }
    if (this.webPlan) {
      return {
        ...common,
        source: "stripe",
        planSlug: this.webPlan,
        status: this.webPlanStatus,
        allowedPlanSlugs: [this.webPlan],
        allowedSelections: [],
        portalAvailable: true,
        billingInterval: "monthly",
        runtimePlacement: null,
        gracePeriodEndsAt: null,
        effectiveUntil: RENEWS,
        appStore: null,
      };
    }
    if (this.computer && this.free === "eligible") {
      return {
        ...common,
        source: "free",
        planSlug: "matrix_free",
        status: "active",
        allowedPlanSlugs: [],
        allowedSelections: [],
        portalAvailable: false,
        billingInterval: null,
        runtimePlacement: null,
        gracePeriodEndsAt: null,
        effectiveUntil: null,
        appStore: null,
      };
    }
    return null;
  }

  private runningSize(planSlug: MatrixHostedBillingPlanSlug, regionSlug: MatrixHostedBillingRegionSlug) {
    if (this.computerSize === "unknown") return null;
    if (this.computerSize) return this.computerSize;
    const machine = this.planRegions[planSlug].find((candidate) => candidate.regionSlug === regionSlug);
    return machine ? { vcpus: machine.vcpus, memoryGb: machine.memoryGb, diskGb: machine.diskGb } : null;
  }

  status(canPurchaseInApp: boolean, version: string | null) {
    const paid = this.livePlan !== null || (this.webPlan !== null && this.webPlanStatus === "active") || this.grantedPlan !== null;
    const entitlement = this.entitlement();
    return {
      entitlement: version === "3" && entitlement?.appStore
        ? { ...entitlement, appStore: { ...entitlement.appStore, renewalPlanSlug: this.renewalPlan } }
        : entitlement,
      // An owner who can take the free plan has access whatever their paid plan says (billing-status-route.ts).
      access: paid || this.free === "eligible"
        ? { runtimeProxyAllowed: true, reason: "active" }
        : { runtimeProxyAllowed: false, reason: this.plan && this.planStatus === "past_due" ? "payment_required" : "no_entitlement" },
      trialOffer: { eligible: false, durationDays: 7 },
      activeCheckout: null,
      canPurchaseInApp,
      appStoreOffer: canPurchaseInApp ? {
        plans: MATRIX_APP_STORE_PLAN_PRODUCTS.map((candidate) => ({
          planSlug: candidate.planSlug,
          productId: candidate.productId,
          machines: this.planRegions[candidate.planSlug],
        })),
        // Credit is sold, while its flag is on, to owners with a live paid plan from any source (spec: Credit).
        creditPacks: paid && this.creditForSale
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
  /** Other Matrix accounts by user ID; billing status answers for the one the session token names. */
  const otherAccounts = new Map<string, FakeMatrixAccount>();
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
      case "/billing/status": {
        const authorization = new Headers(init?.headers).get("Authorization");
        const asked = [...otherAccounts].find(([userId]) => authorization === `Bearer ${sessionToken(userId)}`)?.[1] ?? account;
        asked.statusChecks += 1;
        world.platform.statusQueries.push(url.searchParams);
        if (asked.statusHeld) await asked.statusHeld;
        if (asked.statusDown) return json(503, { error: "Billing unavailable", code: "billing_unavailable" });
        if (asked.beforeStatusV3 && url.searchParams.get("entitlementSourceVersion") === "3") {
          return json(400, { error: "Invalid billing status request", code: "invalid_request" });
        }
        return json(200, asked.status(world.platform.canPurchaseInApp, url.searchParams.get("entitlementSourceVersion")));
      }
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
          account.planStatus = "active";
        }
        return response;
      }
      default:
        return platformFetch(input, init);
    }
  });

  /** Adds another account, signed in once the screen's session token names it. */
  function addAccount(userId: string): FakeMatrixAccount {
    const added = new FakeMatrixAccount();
    otherAccounts.set(userId, added);
    return added;
  }

  return { ...world, account, addAccount };
}

export type PaywallWorld = ReturnType<typeof createPaywallWorld>;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
