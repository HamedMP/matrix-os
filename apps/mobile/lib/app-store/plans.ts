// What 6.1 "Choose your computer" shows (spec 2796): the server's offer, in
// the catalog's order, with StoreKit's localized prices. Pure.
import {
  MATRIX_HOSTED_BILLING_PLANS,
  MATRIX_HOSTED_BILLING_REGIONS,
  closestMatrixRegionSlug,
  type MatrixHostedBillingRegionSlug,
} from "@matrix-os/contracts";

import type { AppStoreProducts } from "./products";

export type PaywallPlan = AppStoreProducts["plans"][number] & { label: string };
export type PaywallRegionChoice = { regionSlug: MatrixHostedBillingRegionSlug; label: string; flag: string; closest: boolean };

/** The paid plans for sale, smallest first. */
export function paywallPlans(products: AppStoreProducts): PaywallPlan[] {
  return MATRIX_HOSTED_BILLING_PLANS.flatMap((catalog) => {
    const plan = products.plans.find((offered) => offered.planSlug === catalog.slug);
    return plan ? [{ ...plan, label: catalog.label }] : [];
  });
}

/** "2 vCPU · 4 GB RAM · 80 GB disk": the plan's machine in that region. */
export function machineLine(plan: PaywallPlan, regionSlug: MatrixHostedBillingRegionSlug): string {
  return machineSpec(plan.machines.find((candidate) => candidate.regionSlug === regionSlug) ?? plan.machines[0]!);
}

/** "2 vCPU · 4 GB RAM · 80 GB disk" */
export function machineSpec(machine: { vcpus: number; memoryGb: number; diskGb: number }): string {
  return `${machine.vcpus} vCPU · ${machine.memoryGb} GB RAM · ${machine.diskGb} GB disk`;
}

/** The regions the plan is sold in, in the catalog's order. */
export function regionChoices(plan: Pick<PaywallPlan, "machines">, timeZone: string | null | undefined): PaywallRegionChoice[] {
  return soldRegions(plan.machines.map((machine) => machine.regionSlug), timeZone);
}

/** Regions by slug, in the catalog's order, the one closest to the device marked. */
export function soldRegions(slugs: readonly string[], timeZone: string | null | undefined): PaywallRegionChoice[] {
  const closest = closestMatrixRegionSlug(timeZone);
  const sold = new Set(slugs);
  return MATRIX_HOSTED_BILLING_REGIONS
    .filter((region) => sold.has(region.slug))
    .map((region) => ({ regionSlug: region.slug, label: region.label, flag: region.flag, closest: region.slug === closest }));
}

/** Where each region is, for "closest": regions in one area are near each other, and the US coasts nearer than Europe. */
const REGION_AREA: Record<MatrixHostedBillingRegionSlug, "eu" | "us-east" | "us-west"> = {
  region_fsn1: "eu",
  region_nbg1: "eu",
  region_hel1: "eu",
  region_ash: "us-east",
  region_hil: "us-west",
};

function regionDistance(from: MatrixHostedBillingRegionSlug, to: MatrixHostedBillingRegionSlug): number {
  if (from === to) return 0;
  const [a, b] = [REGION_AREA[from], REGION_AREA[to]];
  if (a === b) return 1;
  return a.startsWith("us-") && b.startsWith("us-") ? 2 : 3;
}

/** The choice closest to the device: its own region when sold there, else the nearest one sold (catalog order breaks ties). */
export function nearestRegion<T extends { regionSlug: MatrixHostedBillingRegionSlug }>(choices: readonly T[], timeZone: string | null | undefined): T | undefined {
  const device = closestMatrixRegionSlug(timeZone);
  let nearest: T | undefined;
  for (const choice of choices) {
    if (!nearest || regionDistance(device, choice.regionSlug) < regionDistance(device, nearest.regionSlug)) nearest = choice;
  }
  return nearest;
}

/**
 * Where the plan's computer would run: the region already chosen while this
 * plan is sold there, else the closest one it is sold in.
 */
export function planRegion(
  plan: Pick<PaywallPlan, "machines">,
  chosen: MatrixHostedBillingRegionSlug | null,
  timeZone: string | null | undefined,
): MatrixHostedBillingRegionSlug {
  const choices = regionChoices(plan, timeZone);
  return (choices.find((choice) => choice.regionSlug === chosen) ?? nearestRegion(choices, timeZone)!).regionSlug;
}

/** The device's time zone, for the closest region; undefined where Intl has none. */
export function deviceTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch (error: unknown) {
    console.warn("[mobile] time zone unavailable", error instanceof Error ? error.name : typeof error);
    return undefined;
  }
}

export function priceLabel(displayPrice: string): string {
  return `${displayPrice}/month`;
}

export function subscribeLabel(displayPrice: string): string {
  return `Subscribe for ${priceLabel(displayPrice)}`;
}

/** App Store guideline 3.1.2: the subscription's name, length and price, and how it renews. */
export function purchaseDisclosure(label: string, displayPrice: string): string {
  return `${label}, 1 month at ${displayPrice}. Renews automatically each month until you cancel in Settings at least 24 hours before renewal.`;
}
