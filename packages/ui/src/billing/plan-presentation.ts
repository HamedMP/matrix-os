import {
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
  MATRIX_HOSTED_MACHINE_PROFILES,
  MATRIX_SOLD_PLAN_SLUGS,
  MATRIX_STUDIO_V2_MACHINE_PROFILES,
  resolveMatrixMachineProfile,
  type MatrixHostedBillingPlanSlug,
  type MatrixHostedBillingRegion,
  type MatrixHostedBillingRegionSlug,
} from "@matrix-os/contracts";
import { FREE_PLAN_PRESENTATION, PLAN_PRESENTATIONS, freePlanCardSummary, type MachineCatalog, type OfferedMachine } from "@matrix-os/contracts/lifecycle";
import { isBillingPlanOffered } from "./plan-availability.js";

/**
 * Plan and region cards derived only from the bundled catalog (spec 2792
 * LC-3, LC-4): they render with no network, on every surface, from one place.
 */
export interface PlanCardModel {
  slug: MatrixHostedBillingPlanSlug;
  label: string;
  priceLabel: string | null;
  detail: string;
  badge: string | null;
  /** The server answered with what checkout sells and did not name this plan here: it cannot be picked. */
  unavailable: boolean;
}

/**
 * Cards follow what checkout sells. `machines` (from `/billing/offers`) is the
 * memory per plan and region and wins when present; a plan it does not name in
 * that answer is unavailable in this region. With no answer at all, cards show
 * today's shapes, never more memory than delivered.
 * Checkout shows the sold catalog. Checkout-free setup uses the plans granted to the owner.
 */
export function planCardModels(
  regionSlug: MatrixHostedBillingRegionSlug,
  catalog: MachineCatalog = "current",
  machines?: readonly OfferedMachine[],
  grantedPlans?: readonly MatrixHostedBillingPlanSlug[],
): PlanCardModel[] {
  const soldMachines = grantedPlans ? undefined : machines;
  const profiles = !grantedPlans && catalog === "studio-v2" && !machines
    ? MATRIX_STUDIO_V2_MACHINE_PROFILES : MATRIX_HOSTED_MACHINE_PROFILES;
  const visiblePlans = grantedPlans ?? MATRIX_SOLD_PLAN_SLUGS;
  return MATRIX_HOSTED_BILLING_PLANS.filter((plan) => visiblePlans.includes(plan.slug)).flatMap((plan) => {
    const machine = resolveMatrixMachineProfile(plan.slug, regionSlug, profiles);
    if (!machine) return [];
    const sold = soldMachines?.find((entry) => entry.planSlug === plan.slug && entry.regionSlug === regionSlug);
    const unavailable = !isBillingPlanOffered(plan.slug, regionSlug, soldMachines);
    const presentation = PLAN_PRESENTATIONS[plan.slug];
    const parts = unavailable
      ? ["Not offered in this region"]
      : [`${sold?.memoryGb ?? machine.memoryGb} GB`, presentation.alwaysOn ? "always on" : "sleeps when idle", presentation.agentsEstimate];
    return [{
      slug: plan.slug,
      label: plan.label,
      priceLabel: grantedPlans ? null : `$${plan.monthlyUsd}`,
      detail: parts.join(" · "),
      badge: presentation.badge ?? null,
      unavailable,
    }];
  });
}

export const FREE_CARD_MODEL = {
  label: FREE_PLAN_PRESENTATION.label,
  priceLabel: `$${FREE_PLAN_PRESENTATION.monthlyUsd}`,
  detail: FREE_PLAN_PRESENTATION.summary,
  hosting: FREE_PLAN_PRESENTATION.hostingLabel,
  ownMachinesNote: FREE_PLAN_PRESENTATION.ownMachinesNote,
} as const;

/** The Free card line for the threshold `/billing/offers` reported; without one, the Studio v2 default. */
export function freeCardDetail(idleSleepMinutes?: number): string {
  return idleSleepMinutes === undefined ? FREE_CARD_MODEL.detail : freePlanCardSummary(idleSleepMinutes);
}

export interface RegionOptionModel {
  slug: MatrixHostedBillingRegionSlug;
  title: string;
  /** "About 18 ms from you" only when a probe finished; otherwise absent, never a guess. */
  detail: string;
}

const ZONE_TITLES: Record<MatrixHostedBillingRegion["networkZone"], string> = {
  "eu-central": "Europe",
  "us-east": "US East",
  "us-west": "US West",
};

/** Latency is shown only for a finished probe, rounded to whole milliseconds and bounded. */
export function latencyLabel(latencyMs: number | undefined): string | null {
  if (latencyMs === undefined || !Number.isFinite(latencyMs) || latencyMs < 0 || latencyMs > 2_000) return null;
  return `About ${Math.max(1, Math.round(latencyMs))} ms from you`;
}

export function regionOptionModels(
  latencies: Partial<Record<MatrixHostedBillingRegionSlug, number>> = {},
): RegionOptionModel[] {
  return MATRIX_HOSTED_BILLING_REGIONS.map((region) => {
    const city = region.label.split(",")[0]!.trim();
    const residency = region.networkZone === "eu-central" ? "EU data residency" : null;
    const detail = [latencyLabel(latencies[region.slug]), residency].filter(Boolean).join(" · ");
    return {
      slug: region.slug,
      title: `${ZONE_TITLES[region.networkZone]} · ${city}`,
      detail: detail || region.countryLabel,
    };
  });
}
