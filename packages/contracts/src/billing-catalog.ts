export const MATRIX_HOSTED_BILLING_PLAN_SLUGS = [
  "matrix_starter",
  "matrix_builder",
  "matrix_max",
] as const;

export const MATRIX_HOSTED_BILLING_REGION_SLUGS = [
  "region_fsn1",
  "region_nbg1",
  "region_hel1",
  "region_ash",
  "region_hil",
] as const;

export type MatrixHostedBillingPlanSlug = typeof MATRIX_HOSTED_BILLING_PLAN_SLUGS[number];
export type MatrixHostedBillingRegionSlug = typeof MATRIX_HOSTED_BILLING_REGION_SLUGS[number];
export type MatrixHostedPlanFeatureSlug = "server_starter" | "server_builder" | "server_max";

export interface MatrixHostedBillingPlan {
  slug: MatrixHostedBillingPlanSlug;
  featureSlug: MatrixHostedPlanFeatureSlug;
  label: "Starter" | "Builder" | "Max";
  monthlyUsd: number;
  rank: number;
}

export interface MatrixHostedBillingRegion {
  slug: MatrixHostedBillingRegionSlug;
  location: "fsn1" | "nbg1" | "hel1" | "ash" | "hil";
  flag: "🇩🇪" | "🇫🇮" | "🇺🇸";
  label: string;
  countryLabel: "Germany" | "Finland" | "United States";
  networkZone: "eu-central" | "us-east" | "us-west";
}

export interface MatrixMachineProfile {
  planSlug: MatrixHostedBillingPlanSlug;
  regionSlug: MatrixHostedBillingRegionSlug;
  serverType: "cpx21" | "cpx22" | "cpx31" | "cpx41" | "cpx42" | "cpx52" | "ccx33" | "ccx43";
  architecture: "x86" | "arm";
  vcpus: number;
  memoryGb: number;
  diskGb: number;
}

/**
 * Returns the coding-agent preinstall limit for constrained hosted shapes.
 * `null` means the machine keeps the standard multi-select policy.
 */
export function getMatrixDeveloperToolPreinstallLimit(serverType: string): number | null {
  return serverType.trim().toLowerCase() === "cpx22" ? 1 : null;
}

export const MATRIX_HOSTED_BILLING_PLANS: readonly MatrixHostedBillingPlan[] = [
  { slug: "matrix_starter", featureSlug: "server_starter", label: "Starter", monthlyUsd: 20, rank: 10 },
  { slug: "matrix_builder", featureSlug: "server_builder", label: "Builder", monthlyUsd: 100, rank: 20 },
  { slug: "matrix_max", featureSlug: "server_max", label: "Max", monthlyUsd: 200, rank: 30 },
];

/**
 * The free plan is not a hosted billing plan: checkout never sells it and it
 * never selects a VPS. It allows exactly one metal runtime (spec 2691).
 */
export const MATRIX_FREE_PLAN_SLUG = "matrix_free" as const;
export type MatrixFreePlanSlug = typeof MATRIX_FREE_PLAN_SLUG;

export const MATRIX_FREE_PLAN = {
  slug: MATRIX_FREE_PLAN_SLUG,
  label: "Free",
  monthlyUsd: 0,
  maxRuntimeSlots: 1,
  substrate: "metal",
} as const;

/**
 * Paid checkout refusal for a free plan owner until free to paid upgrade
 * ships (ENG-520 launch guard; upgrade is ENG-606). Clients match the code and
 * show this fixed message; they never display the server's error string.
 */
export const MATRIX_FREE_UPGRADE_UNAVAILABLE = {
  code: "free_upgrade_unavailable",
  message: "Upgrades for free computers are coming soon.",
} as const;

/** The same refusal for AI credit purchases (Hamed, 2026-11-27: closed until purchased credit is verified on the free funding path). */
export const MATRIX_FREE_AI_CREDIT_UNAVAILABLE = {
  code: MATRIX_FREE_UPGRADE_UNAVAILABLE.code,
  message: "AI credit for free computers is coming soon.",
} as const;

/** Thrown by AI credit checkout clients when the platform refuses a free owner; renderers show the fixed message. */
export class FreeAiCreditUnavailableError extends Error {
  constructor() {
    super(MATRIX_FREE_AI_CREDIT_UNAVAILABLE.message);
    this.name = "FreeAiCreditUnavailableError";
  }
}

export const MATRIX_HOSTED_BILLING_REGIONS: readonly MatrixHostedBillingRegion[] = [
  {
    slug: "region_fsn1",
    location: "fsn1",
    flag: "🇩🇪",
    label: "Falkenstein, Germany",
    countryLabel: "Germany",
    networkZone: "eu-central",
  },
  {
    slug: "region_nbg1",
    location: "nbg1",
    flag: "🇩🇪",
    label: "Nuremberg, Germany",
    countryLabel: "Germany",
    networkZone: "eu-central",
  },
  {
    slug: "region_hel1",
    location: "hel1",
    flag: "🇫🇮",
    label: "Helsinki, Finland",
    countryLabel: "Finland",
    networkZone: "eu-central",
  },
  {
    slug: "region_ash",
    location: "ash",
    flag: "🇺🇸",
    label: "Ashburn, Virginia",
    countryLabel: "United States",
    networkZone: "us-east",
  },
  {
    slug: "region_hil",
    location: "hil",
    flag: "🇺🇸",
    label: "Hillsboro, Oregon",
    countryLabel: "United States",
    networkZone: "us-west",
  },
];

const EU_MACHINE_SHAPES = {
  matrix_starter: { serverType: "cpx22", architecture: "x86", vcpus: 2, memoryGb: 4, diskGb: 80 },
  matrix_builder: { serverType: "cpx42", architecture: "x86", vcpus: 8, memoryGb: 16, diskGb: 320 },
  matrix_max: { serverType: "cpx52", architecture: "x86", vcpus: 12, memoryGb: 24, diskGb: 480 },
} as const;

const US_MACHINE_SHAPES = {
  matrix_starter: { serverType: "cpx21", architecture: "x86", vcpus: 3, memoryGb: 4, diskGb: 80 },
  matrix_builder: { serverType: "cpx31", architecture: "x86", vcpus: 4, memoryGb: 8, diskGb: 160 },
  matrix_max: { serverType: "cpx41", architecture: "x86", vcpus: 8, memoryGb: 16, diskGb: 240 },
} as const;

/**
 * Studio v2 (spec 2792 LC-3): Builder and Max are 32 GB and 64 GB in every
 * region. Sold only while `studio_v2_lifecycle` is on (the platform picks the
 * catalog); with it off, purchases keep today's shapes. Machines keep their
 * recorded server type either way.
 */
const STUDIO_V2_LARGE_SHAPES = {
  matrix_builder: { serverType: "ccx33", architecture: "x86", vcpus: 8, memoryGb: 32, diskGb: 240 },
  matrix_max: { serverType: "ccx43", architecture: "x86", vcpus: 16, memoryGb: 64, diskGb: 360 },
} as const;

function buildProfiles(
  eu: Record<MatrixHostedBillingPlanSlug, Omit<MatrixMachineProfile, "planSlug" | "regionSlug">>,
  us: Record<MatrixHostedBillingPlanSlug, Omit<MatrixMachineProfile, "planSlug" | "regionSlug">>,
): readonly MatrixMachineProfile[] {
  return MATRIX_HOSTED_BILLING_REGIONS.flatMap((region) => {
    const shapes = region.networkZone === "eu-central" ? eu : us;
    return MATRIX_HOSTED_BILLING_PLANS.map((plan) => ({ planSlug: plan.slug, regionSlug: region.slug, ...shapes[plan.slug] }));
  });
}

/** Today's catalog. */
export const MATRIX_HOSTED_MACHINE_PROFILES: readonly MatrixMachineProfile[] = buildProfiles(EU_MACHINE_SHAPES, US_MACHINE_SHAPES);

/** The Studio v2 catalog (Builder 32 GB, Max 64 GB). */
export const MATRIX_STUDIO_V2_MACHINE_PROFILES: readonly MatrixMachineProfile[] = buildProfiles(
  { ...EU_MACHINE_SHAPES, ...STUDIO_V2_LARGE_SHAPES },
  { ...US_MACHINE_SHAPES, ...STUDIO_V2_LARGE_SHAPES },
);

/**
 * Every server type a machine of this plan may run on, in either catalog
 * (optionally one region's), so recovery, entitlements and older clients
 * keep working while the catalog switches (expand -> migrate -> contract).
 */
export function matrixServerTypesForPlan(
  planSlug: MatrixHostedBillingPlanSlug,
  regionSlug?: MatrixHostedBillingRegionSlug,
): string[] {
  return [...new Set([...MATRIX_HOSTED_MACHINE_PROFILES, ...MATRIX_STUDIO_V2_MACHINE_PROFILES]
    .filter((profile) => profile.planSlug === planSlug && (!regionSlug || profile.regionSlug === regionSlug))
    .map((profile) => profile.serverType))];
}

export function resolveMatrixMachineProfile(
  planSlug: MatrixHostedBillingPlanSlug,
  regionSlug: MatrixHostedBillingRegionSlug,
  profiles: readonly MatrixMachineProfile[] = MATRIX_HOSTED_MACHINE_PROFILES,
): MatrixMachineProfile | undefined {
  return profiles.find(
    (profile) => profile.planSlug === planSlug && profile.regionSlug === regionSlug,
  );
}

const FALKENSTEIN_TIMEZONES = new Set([
  "Europe/Berlin",
  "Europe/Copenhagen",
  "Europe/Oslo",
  "Europe/Prague",
  "Europe/Stockholm",
  "Europe/Warsaw",
]);

const HELSINKI_TIMEZONES = new Set(["Europe/Helsinki", "Europe/Mariehamn"]);

const HILLSBORO_AMERICAN_TIMEZONES = new Set([
  "America/Anchorage",
  "America/Boise",
  "America/Denver",
  "America/Edmonton",
  "America/Los_Angeles",
  "America/Phoenix",
  "America/Tijuana",
  "America/Vancouver",
]);

export function closestMatrixRegionSlug(timeZone: string | null | undefined): MatrixHostedBillingRegionSlug {
  const normalized = timeZone?.trim();
  if (!normalized) return "region_fsn1";
  if (HILLSBORO_AMERICAN_TIMEZONES.has(normalized)) return "region_hil";
  if (normalized.startsWith("America/")) return "region_ash";
  if (HELSINKI_TIMEZONES.has(normalized)) return "region_hel1";
  if (FALKENSTEIN_TIMEZONES.has(normalized)) return "region_fsn1";
  if (normalized.startsWith("Europe/") || normalized.startsWith("Africa/")) return "region_nbg1";
  if (
    normalized.startsWith("Asia/")
    || normalized.startsWith("Australia/")
    || normalized.startsWith("Pacific/")
  ) return "region_hil";
  return "region_fsn1";
}
