"use client";
import { useCallback, useState } from "react";
import { MATRIX_HOSTED_BILLING_PLANS, MATRIX_STUDIO_V2_MACHINE_PROFILES, resolveMatrixMachineProfile } from "@matrix-os/contracts";
import { BillingPage } from "@matrix-os/ui/settings";
import { useMatrixBillingAccess } from "@/hooks/useMatrixBillingAccess";
import { BillingSection } from "./BillingSection";

type BillingSectionProps = React.ComponentProps<typeof BillingSection>;

/**
 * Web · Settings · Billing on the Studio v2 frame (spec 2792 LC-9, Figma
 * 3g.16): a paid owner sees plan, payment and invoices; everyone else (free,
 * no plan, checkout or setup modes) keeps today's billing flow.
 */
export function BillingStudioPage(props: BillingSectionProps) {
  const billing = useMatrixBillingAccess();
  const [changingPlan, setChangingPlan] = useState(false);
  const [portalError, setPortalError] = useState(false);
  const entitlement = billing.entitlement;
  const plan = entitlement?.source === "stripe"
    ? MATRIX_HOSTED_BILLING_PLANS.find((candidate) => candidate.slug === entitlement.planSlug)
    : undefined;
  const loadDetails = useCallback(async (cursor: string | null, signal: AbortSignal) => {
    const response = await fetch(`/billing/details${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, {
      credentials: "include", cache: "no-store", headers: { accept: "application/json" }, signal,
    });
    if (!response.ok) throw new Error(`Billing details unavailable (${response.status})`);
    return response.json();
  }, []);
  const openPortal = useCallback(async () => {
    setPortalError(false);
    try {
      const response = await fetch("/billing/portal", {
        method: "POST", credentials: "include", headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000),
      });
      const body = response.ok ? await response.json() as { url?: string } : null;
      if (!body?.url) throw new Error("portal_unavailable");
      window.location.assign(body.url);
    } catch (error: unknown) {
      console.warn("[billing] portal unavailable", error instanceof Error ? error.name : typeof error);
      setPortalError(true);
    }
  }, []);

  if (!plan || !billing.active || changingPlan || (props.mode && props.mode !== "settings")) return <BillingSection {...props} />;
  const machine = resolveMatrixMachineProfile(plan.slug, entitlement?.runtimePlacement?.regionSlug ?? "region_fsn1", MATRIX_STUDIO_V2_MACHINE_PROFILES);
  return (
    <div className="p-4">
      {portalError ? <p className="mx-settings-error" role="alert">Billing portal is unavailable. Try again in a moment.</p> : null}
      <BillingPage
        plan={{ label: plan.label, monthlyUsd: plan.monthlyUsd, memoryGb: machine?.memoryGb ?? null, computerLabel: "Main computer" }}
        loadDetails={loadDetails}
        onManageBilling={entitlement?.portalAvailable ? () => void openPortal() : undefined}
        onChangePlan={() => setChangingPlan(true)}
      />
    </div>
  );
}
