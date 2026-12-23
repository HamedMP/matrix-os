// What 6.1 "Choose your computer" shows for an offer, and what the paywall
// does after each purchase or restore outcome. Pure, so every case is a line.
import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";

import type { AppStoreProducts } from "../lib/app-store/products";
import {
  machineLine,
  paywallPlans,
  planRegion,
  priceLabel,
  purchaseDisclosure,
  regionChoices,
  subscribeLabel,
} from "../lib/app-store/plans";
import { afterPurchase, afterRestore } from "../lib/app-store/paywall";

const products: AppStoreProducts = {
  // Listed out of order, as a server may send them.
  plans: [
    {
      planSlug: "matrix_max",
      productId: "com.matrixos.mobile.plan.max.monthly",
      displayPrice: "$199.99",
      machines: [{ regionSlug: "region_fsn1", vcpus: 12, memoryGb: 24, diskGb: 480 }],
    },
    {
      planSlug: "matrix_starter",
      productId: "com.matrixos.mobile.plan.starter.monthly",
      displayPrice: "$19.99",
      machines: [
        { regionSlug: "region_fsn1", vcpus: 2, memoryGb: 4, diskGb: 80 },
        { regionSlug: "region_ash", vcpus: 2, memoryGb: 4, diskGb: 80 },
        { regionSlug: "region_hil", vcpus: 3, memoryGb: 4, diskGb: 80 },
      ],
    },
    {
      planSlug: "matrix_builder",
      productId: "com.matrixos.mobile.plan.builder.monthly",
      displayPrice: "$99.99",
      machines: [
        { regionSlug: "region_ash", vcpus: 8, memoryGb: 16, diskGb: 320 },
        { regionSlug: "region_hel1", vcpus: 8, memoryGb: 16, diskGb: 320 },
      ],
    },
  ],
  creditPacks: [],
};

describe("6.1 plans", () => {
  it("lists the paid plans smallest first, named from the catalog with StoreKit's price", () => {
    expect(paywallPlans(products).map((plan) => [plan.label, plan.displayPrice])).toEqual([
      ["Starter", "$19.99"],
      ["Builder", "$99.99"],
      ["Max", "$199.99"],
    ]);
  });

  it("describes each machine in the region it would run in", () => {
    const starter = paywallPlans(products)[0]!;
    expect(machineLine(starter, "region_fsn1")).toBe("2 vCPU · 4 GB RAM · 80 GB disk");
    expect(machineLine(starter, "region_hil")).toBe("3 vCPU · 4 GB RAM · 80 GB disk");
  });

  it("starts in the closest region the plan is sold in", () => {
    const [starter, builder] = paywallPlans(products);
    expect(planRegion(starter!, null, "America/New_York")).toBe("region_ash");
    expect(planRegion(starter!, null, "Europe/Berlin")).toBe("region_fsn1");
    // Nuremberg is closest to Paris, but Starter is not sold there.
    expect(planRegion(starter!, null, "Europe/Paris")).toBe("region_fsn1");
    // No time zone and the default region not sold: the plan's first region in the catalog.
    expect(planRegion(builder!, null, undefined)).toBe("region_hel1");
  });

  it("falls back to the nearest region the plan is sold in, not the catalog's first", () => {
    const machine = { vcpus: 2, memoryGb: 4, diskGb: 80 };
    const plan = { machines: [{ regionSlug: "region_fsn1" as const, ...machine }, { regionSlug: "region_hil" as const, ...machine }] };
    // Ashburn is closest to New York; of the two sold, Hillsboro is nearer than Falkenstein.
    expect(planRegion(plan, null, "America/New_York")).toBe("region_hil");
    expect(planRegion(plan, null, "Europe/Helsinki")).toBe("region_fsn1");
  });

  it("keeps the chosen region while the next plan is sold there, and moves when it is not", () => {
    const [starter, builder, max] = paywallPlans(products);
    expect(planRegion(builder!, "region_ash", "Europe/Berlin")).toBe("region_ash");
    expect(planRegion(max!, "region_ash", "America/New_York")).toBe("region_fsn1");
    expect(planRegion(starter!, "region_hel1", "Europe/Helsinki")).toBe("region_fsn1");
  });

  it("offers only the regions a plan is sold in, marking the closest", () => {
    const starter = paywallPlans(products)[0]!;
    expect(regionChoices(starter, "America/Los_Angeles")).toEqual([
      { regionSlug: "region_fsn1", label: "Falkenstein, Germany", flag: "🇩🇪", closest: false },
      { regionSlug: "region_ash", label: "Ashburn, Virginia", flag: "🇺🇸", closest: false },
      { regionSlug: "region_hil", label: "Hillsboro, Oregon", flag: "🇺🇸", closest: true },
    ]);
  });

  it("states the price as a month, in the button and in Apple's disclosure (guideline 3.1.2)", () => {
    expect(priceLabel("$19.99")).toBe("$19.99/month");
    expect(subscribeLabel("$19.99")).toBe("Subscribe for $19.99/month");
    expect(purchaseDisclosure("Starter", "$19.99")).toBe(
      "Starter, 1 month at $19.99. Renews automatically each month until you cancel in Settings at least 24 hours before renewal.",
    );
  });
});

describe("after a purchase", () => {
  it.each([
    // Built only once status shows the plan live; until then 6.4 asks again.
    ["a completed plan", { kind: "completed", status: "active" }, { kind: "check-plan", otherwise: { kind: "show", screen: { kind: "confirming" } } }],
    ["an earlier purchase of the same plan", { kind: "completed", status: "already_processed" }, { kind: "check-plan", otherwise: { kind: "show", screen: { kind: "confirming" } } }],
    // With no live plan here, the subscription Apple changed is another account's.
    ["a plan Apple switches at renewal", { kind: "scheduled" }, { kind: "check-plan", otherwise: { kind: "show", screen: { kind: "linked-elsewhere" } } }],
    ["a purchase waiting for approval (6.3)", { kind: "awaiting_approval" }, { kind: "show", screen: { kind: "waiting" } }],
    ["a charge the server has not confirmed (6.4)", { kind: "confirming" }, { kind: "show", screen: { kind: "confirming" } }],
    ["a purchase no account has claimed", { kind: "needs_restore" }, { kind: "show", screen: { kind: "needs-restore" } }],
    ["a cancelled sheet (back to 6.1, no message)", { kind: "cancelled" }, { kind: "stay" }],
    ["a StoreKit error (6.5)", { kind: "failed" }, { kind: "show", screen: { kind: "failed" } }],
    ["a build that is not an App Store build (6.7b)", { kind: "unavailable" }, { kind: "show", screen: { kind: "purchases-off" } }],
  ] as const)("%s", (_name, outcome, step) => {
    expect(afterPurchase(outcome)).toEqual(step);
  });

  it.each([
    ["linked_to_another_account", { kind: "show", screen: { kind: "linked-elsewhere" } }],
    ["billed_elsewhere", { kind: "show", screen: { kind: "billed-elsewhere" } }],
    // Another device already bought the plan: the journey builds it once status shows it.
    ["billed_by_app_store", { kind: "check-plan", otherwise: { kind: "show", screen: { kind: "failed" } } }],
    ["capacity_unavailable", { kind: "show", screen: { kind: "failed", message: "That region is full right now. Pick another region, or try again later." } }],
    ["rate_limited", { kind: "show", screen: { kind: "failed", message: "You’ve tried a few times. Wait a few minutes, then try again." } }],
    ["free_upgrade_unavailable", { kind: "show", screen: { kind: "failed", message: FREE_PLAN_COPY.morePlans } }],
    // The flag turned off since 6.1 loaded (6.7b), or no answer (6.5): status tells which.
    ["unavailable", { kind: "check-offer" }],
    ["invalid_purchase", { kind: "show", screen: { kind: "failed" } }],
    ["unknown", { kind: "show", screen: { kind: "failed" } }],
  ] as const)("a refusal before Apple charged: %s", (code, step) => {
    expect(afterPurchase({ kind: "refused", code, charged: false })).toEqual(step);
  });

  it("never says 'you haven't been charged' after Apple charged: support takes it from there", () => {
    for (const code of ["unavailable", "invalid_purchase", "billed_elsewhere", "capacity_unavailable", "unknown"] as const) {
      expect(afterPurchase({ kind: "refused", code, charged: true })).toEqual({ kind: "show", screen: { kind: "needs-support" } });
    }
    // Still the account's own screen: sign in with the account that bought it.
    expect(afterPurchase({ kind: "refused", code: "linked_to_another_account", charged: true }))
      .toEqual({ kind: "show", screen: { kind: "linked-elsewhere" } });
  });
});

describe("after Restore", () => {
  const counts = { restored: 0, linkedElsewhere: 0, nothingFound: 0, pending: 0, notApplied: 0, unclaimed: 0 };

  it("goes on with the journey once status shows a live plan, since credit packs count as restored too", () => {
    expect(afterRestore({ kind: "restored", ...counts, restored: 1, pending: 1 })).toEqual({
      kind: "check-plan",
      otherwise: { kind: "alert", title: "No plan to restore", message: "This Apple Account has no active Matrix plan for this account." },
    });
  });

  it("shows 6.6b when the only purchases belong to another account", () => {
    expect(afterRestore({ kind: "restored", ...counts, linkedElsewhere: 1, nothingFound: 1 }))
      .toEqual({ kind: "show", screen: { kind: "linked-elsewhere" } });
  });

  it("says purchases still being confirmed finish later", () => {
    expect(afterRestore({ kind: "restored", ...counts, pending: 2 })).toEqual({
      kind: "alert",
      title: "Still confirming",
      message: "Some purchases are still being confirmed. They finish on their own the next time you open Matrix.",
    });
  });

  it("says there is nothing to restore (6.6a)", () => {
    const nothing = { kind: "alert", title: "Nothing to restore", message: "This Apple Account has no Matrix subscription to restore." };
    expect(afterRestore({ kind: "restored", ...counts })).toEqual(nothing);
    expect(afterRestore({ kind: "restored", ...counts, nothingFound: 3 })).toEqual(nothing);
  });

  it("asks to try again when Restore could not finish", () => {
    const again = { kind: "alert", title: "Couldn’t restore purchases", message: "Check your connection, then try again." };
    expect(afterRestore({ kind: "failed" })).toEqual(again);
    expect(afterRestore({ kind: "refused", code: "rate_limited" })).toEqual(again);
    expect(afterRestore({ kind: "refused", code: "linked_to_another_account" }))
      .toEqual({ kind: "show", screen: { kind: "linked-elsewhere" } });
    expect(afterRestore({ kind: "unavailable" })).toEqual({ kind: "show", screen: { kind: "purchases-off" } });
  });
});
