import { useCallback, useEffect, useState } from "react";
import { MATRIX_HOSTED_BILLING_PLANS, MATRIX_STUDIO_V2_MACHINE_PROFILES, MatrixBillingStatusSchema, resolveMatrixMachineProfile, type MatrixBillingStatus } from "@matrix-os/contracts";
import { BillingPage } from "@matrix-os/ui/settings";
import { invoke } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";
import BillingSection from "./BillingSection";

/**
 * Electron Desktop · Settings · Billing on the Studio v2 frame (spec 2792
 * LC-9, Figma 3g.16). A paid owner sees plan, payment and invoices; anyone
 * else keeps today's billing section. The portal opens in the system browser.
 */
export default function BillingStudioPage() {
  const api = useConnection((state) => state.api);
  const [status, setStatus] = useState<MatrixBillingStatus | null | undefined>(undefined);
  const [changingPlan, setChangingPlan] = useState(false);
  const [portalError, setPortalError] = useState(false);

  useEffect(() => {
    if (!api) { setStatus(null); return; }
    let live = true;
    api.get<unknown>("/billing/status?trialOfferVersion=2", { timeoutMs: 15_000, cache: "no-store" })
      .then((raw) => { if (live) setStatus(MatrixBillingStatusSchema.parse(raw)); })
      .catch((error: unknown) => {
        console.warn("[billing] status unavailable", error instanceof Error ? error.name : typeof error);
        if (live) setStatus(null);
      });
    return () => { live = false; };
  }, [api]);

  const loadDetails = useCallback(async (cursor: string | null, signal: AbortSignal) => {
    if (!api) throw new Error("Billing details unavailable");
    return api.get<unknown>(`/billing/details${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { signal, timeoutMs: 15_000, cache: "no-store" });
  }, [api]);

  const openPortal = useCallback(async () => {
    if (!api) return;
    setPortalError(false);
    try {
      const body = await api.post<{ url?: unknown }>("/billing/portal", {});
      if (typeof body.url !== "string" || !body.url.startsWith("https://")) throw new Error("portal_unavailable");
      await invoke("shell:open-external", { url: body.url });
    } catch (error: unknown) {
      console.warn("[billing] portal unavailable", error instanceof Error ? error.name : typeof error);
      setPortalError(true);
    }
  }, [api]);

  if (status === undefined) return null;
  const entitlement = status?.entitlement ?? null;
  const plan = entitlement?.source === "stripe" ? MATRIX_HOSTED_BILLING_PLANS.find((candidate) => candidate.slug === entitlement.planSlug) : undefined;
  if (!plan || status?.access.runtimeProxyAllowed !== true || changingPlan) return <BillingSection />;
  const machine = resolveMatrixMachineProfile(plan.slug, entitlement?.runtimePlacement?.regionSlug ?? "region_fsn1", MATRIX_STUDIO_V2_MACHINE_PROFILES);
  return (
    <div className="px-5 py-4">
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
