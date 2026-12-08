"use client";

import { getMatrixDeveloperToolPreinstallLimit, type MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";
import { useEffect, useState } from "react";
import type { BillingOffers } from "@matrix-os/contracts/lifecycle";
import { PlanCards, RegionPicker, fetchBillingOffers, type PlanChoice } from "@matrix-os/ui/billing";
import { DeveloperToolsSelector } from "@/components/onboarding/DefaultInstallsStep";
import type { DeveloperToolId } from "@/components/onboarding/developer-tools";
import type { MATRIX_BILLING_REGIONS, MATRIX_BILLING_SERVER_PROFILES } from "@/lib/billing";

/**
 * Studio v2 plan and region choice (spec 2792 LC-3/LC-4, Figma L4.1
 * 3183:123715) inside Settings > Billing. Paid plans only here: the Free card
 * and its WS-16 waitlist slot live on the sign-up journey page.
 */
export function BillingStudioPlanPicker({
  profiles,
  regions,
  selectedProfile,
  selectedRegion,
  developerTools,
  onSelectProfile,
  onSelectRegion,
  onToggleDeveloperTool,
  onClearDeveloperTools,
}: {
  profiles: typeof MATRIX_BILLING_SERVER_PROFILES;
  regions: typeof MATRIX_BILLING_REGIONS;
  selectedProfile: (typeof MATRIX_BILLING_SERVER_PROFILES)[number];
  selectedRegion: (typeof MATRIX_BILLING_REGIONS)[number];
  developerTools: DeveloperToolId[];
  onSelectProfile: (featureSlug: string) => void;
  onSelectRegion: (featureSlug: string) => void;
  onToggleDeveloperTool: (tool: DeveloperToolId) => void;
  onClearDeveloperTools: () => void;
}) {
  // Cards show the catalog checkout sells here; until /billing/offers answers, today's shapes.
  const [offers, setOffers] = useState<Pick<BillingOffers, "catalog" | "machines">>({ catalog: "current" });
  useEffect(() => {
    let live = true;
    void fetchBillingOffers((input, init) => fetch(input, { ...init, credentials: "include", cache: "no-store", signal: AbortSignal.timeout(10_000) }))
      .then((answer) => { if (live && answer) setOffers({ catalog: answer.catalog, machines: answer.machines }); });
    return () => { live = false; };
  }, []);
  const allowedPlans = new Set(profiles.map((profile) => profile.planSlug));
  const disabledPlans = (["matrix_starter", "matrix_builder", "matrix_max"] as const)
    .filter((slug) => !allowedPlans.has(slug));
  const handlePlan = (choice: PlanChoice) => {
    const profile = profiles.find((candidate) => candidate.planSlug === choice);
    if (profile) onSelectProfile(profile.featureSlug);
  };
  return (
    <div className="space-y-5" data-testid="studio-plan-picker">
      <PlanCards
        regionSlug={selectedRegion.featureSlug}
        selected={selectedProfile.planSlug}
        onSelect={handlePlan}
        disabledPlans={disabledPlans}
        catalog={offers.catalog}
        machines={offers.machines}
      />
      <div className="space-y-2">
        <p className="text-sm font-medium">Region</p>
        <RegionPicker
          selected={selectedRegion.featureSlug}
          allowed={regions.map((region) => region.featureSlug as MatrixHostedBillingRegionSlug)}
          onSelect={onSelectRegion}
        />
      </div>
      <div className="border-t border-border pt-4">
        <DeveloperToolsSelector
          selectedTools={developerTools}
          onToggle={onToggleDeveloperTool}
          onClear={onClearDeveloperTools}
          variant="billing"
          singleChoice={getMatrixDeveloperToolPreinstallLimit(selectedProfile.hetznerType) === 1}
        />
      </div>
      <p className="text-xs text-muted-foreground">Prices in USD, excluding tax. Cancel any time.</p>
    </div>
  );
}
