import {
  getMatrixBillingDefaultPlanSlug,
  getMatrixBillingTrialDurationDays,
  MATRIX_SOLD_PLAN_SLUGS,
  type MatrixBillingActiveCheckout,
} from "@matrix-os/contracts";
import type { BillingOffers } from "@matrix-os/contracts/lifecycle";
import { isBillingPlanOffered } from "@matrix-os/ui/billing";
import type { BillingAccessIssue, BillingEntitlementSummary, BillingTrialOffer } from "@/hooks/useMatrixBillingAccess";
import {
  MATRIX_BILLING_REGIONS,
  MATRIX_BILLING_SERVER_PROFILES,
  resolveMatrixServerProfile,
  type MatrixRegion,
  type MatrixServerProfile,
} from "@/lib/billing";
import type { BillingInterval, BillingPanelMode, BillingTelemetryProperties } from "./billing-checkout";

export function profilePrice(
  profile: (typeof MATRIX_BILLING_SERVER_PROFILES)[number],
  interval: BillingInterval,
): string {
  return interval === "annual"
    ? profile.annualPriceUsd ?? profile.monthlyPriceUsd ?? ""
    : profile.monthlyPriceUsd ?? "";
}

export function regionsForPlan(profile: MatrixServerProfile, granted: BillingEntitlementSummary | null) {
  if (!granted) return MATRIX_BILLING_REGIONS;
  return MATRIX_BILLING_REGIONS.filter((region) =>
    granted.allowedSelections.some((selection) =>
      selection.planSlug === profile.planSlug && selection.regionSlug === region.featureSlug,
    ),
  );
}

export function resolvePlanConfiguration({
  granted, selectedProfileSlug, selectedRegionSlug, activeCheckout, trialOffer, loadOffers, offers,
}: {
  activeCheckout?: MatrixBillingActiveCheckout | null;
  trialOffer?: BillingTrialOffer | null;
  granted: BillingEntitlementSummary | null;
  selectedProfileSlug: string | null;
  selectedRegionSlug: string;
  loadOffers: boolean;
  offers: BillingOffers | null | undefined;
}) {
  // Pickers sell Starter and Builder only (Max is not sold, Hamed 2026-12-08);
  // an override entitlement (sales-assisted) keeps the plans it was granted.
  const allowedProfiles = granted
    ? MATRIX_BILLING_SERVER_PROFILES.filter((profile) =>
        granted.allowedPlanSlugs.includes(profile.planSlug),
      )
    : MATRIX_BILLING_SERVER_PROFILES.filter((profile) => MATRIX_SOLD_PLAN_SLUGS.includes(profile.planSlug));
  const selectedPlanProfile = activeCheckout
    ? allowedProfiles.find((profile) => profile.planSlug === activeCheckout.planSlug)
      ?? MATRIX_BILLING_SERVER_PROFILES.find((profile) => profile.planSlug === activeCheckout.planSlug)
      ?? allowedProfiles[0]
      ?? MATRIX_BILLING_SERVER_PROFILES[0]!
    : allowedProfiles.find(
      (profile) => selectedProfileSlug !== null
        ? profile.featureSlug === selectedProfileSlug
        : profile.planSlug === getMatrixBillingDefaultPlanSlug(trialOffer),
    ) ?? allowedProfiles[0] ?? MATRIX_BILLING_SERVER_PROFILES[0]!;
  const allowedRegions = regionsForPlan(selectedPlanProfile, granted);
  const selectedRegion =
    allowedRegions.find((region) => region.featureSlug === selectedRegionSlug) ??
    allowedRegions[0] ??
    MATRIX_BILLING_REGIONS[0]!;
  const selectedProfile = resolveMatrixServerProfile(selectedPlanProfile, selectedRegion);
  const availableProfiles = loadOffers ? allowedProfiles.filter((profile) =>
    isBillingPlanOffered(profile.planSlug, selectedRegion.featureSlug, offers?.machines),
  ) : allowedProfiles;
  const selectedPlanAvailable = !loadOffers || (activeCheckout
    ? isBillingPlanOffered(activeCheckout.planSlug, selectedRegion.featureSlug, offers?.machines)
    : availableProfiles.includes(selectedPlanProfile));
  const checkoutSelection = selectedPlanAvailable ? selectedProfile : null;
  return {
    allowedProfiles, allowedRegions, selectedPlanProfile, selectedRegion,
    selectedProfile, availableProfiles, checkoutSelection,
  };
}

export function getCheckoutTrialDays({
  checkoutSelection, mode, checkoutRuntimeSlot, checkoutBypassed, trialOffer,
}: {
  mode: BillingPanelMode;
  checkoutRuntimeSlot?: string;
  trialOffer?: BillingTrialOffer | null;
  checkoutSelection: MatrixServerProfile | null;
  checkoutBypassed: boolean;
}) {
  if (!checkoutSelection || mode === "add-computer" || checkoutBypassed) return null;
  if (checkoutRuntimeSlot !== undefined && checkoutRuntimeSlot !== "primary") return null;
  return getMatrixBillingTrialDurationDays(trialOffer, checkoutSelection.planSlug);
}

export function getBillingPanelTelemetry({
  active, mode, entitlement, selectedProfile, selectedRegion, billingInterval,
}: {
  active: boolean | null;
  entitlement?: BillingEntitlementSummary | null;
  mode: BillingPanelMode;
  selectedProfile: MatrixServerProfile;
  selectedRegion: MatrixRegion;
  billingInterval: BillingInterval;
}): BillingTelemetryProperties {
  const billingState = active === null ? "checking" : active ? "active" : "inactive";
  if (active === true && entitlement) {
    const recurringPrice = entitlement.recurringPrice;
    const placement = entitlement.runtimePlacement;
    return {
      mode,
      billing_state: billingState,
      plan_slug: entitlement.planSlug,
      billing_interval: recurringPrice?.interval ?? entitlement.billingInterval ?? undefined,
      recurring_unit_amount_minor: recurringPrice?.unitAmountMinor,
      recurring_total_amount_minor: recurringPrice
        ? recurringPrice.unitAmountMinor * recurringPrice.quantity
        : undefined,
      currency: recurringPrice?.currency,
      price_interval_count: recurringPrice?.intervalCount,
      price_quantity: recurringPrice?.quantity,
      region_slug: placement?.regionSlug,
      location_label: placement?.label,
      country: placement?.countryLabel,
      network_zone: placement?.networkZone,
    };
  }
  return {
    mode,
    billing_state: billingState,
    selected_profile_slug: selectedProfile.featureSlug,
    selected_billing_interval: billingInterval,
    selected_monthly_price_usd: selectedProfile.monthlyPriceUsd ?? undefined,
    selected_annual_price_usd: selectedProfile.annualPriceUsd ?? undefined,
    selected_price_usd: profilePrice(selectedProfile, billingInterval) || undefined,
    selected_region_slug: selectedRegion.featureSlug,
    selected_region_zone: selectedRegion.networkZone,
  };
}

export function canReadCheckoutOffers({
  active, accessIssue, mode,
}: {
  active: boolean | null;
  accessIssue?: BillingAccessIssue;
  mode: BillingPanelMode;
}): boolean {
  return !accessIssue && active !== null && (!active || mode === "add-computer");
}

export function needsTrialPaymentRecovery(mode: BillingPanelMode, entitlement: BillingEntitlementSummary): boolean {
  return mode !== "add-computer" && entitlement.source === "stripe"
    && Boolean(entitlement.firstTrialPaymentFailedAt) && !entitlement.trialConvertedAt;
}
