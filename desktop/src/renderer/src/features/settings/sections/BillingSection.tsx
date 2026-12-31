import { CreditCard, ExternalLink } from "@renderer/lib/hugeicons";
import {
  MatrixBillingStatusV2Schema,
  getMatrixBillingDefaultPlanSlug,
  getMatrixBillingTrialDurationDays,
  MATRIX_HOSTED_TRIAL_RETENTION_NOTICE,
  MATRIX_HOSTED_BILLING_REGIONS,
  closestMatrixRegionSlug,
  type MatrixHostedBillingRegionSlug,
  type MatrixBillingPublicEntitlementV2,
  type MatrixBillingStatusV2,
} from "@matrix-os/contracts";
import { appStoreBillingView, type AppStoreBillingView } from "@matrix-os/ui/billing";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { z } from "zod/v4";
import { Button } from "../../../design/primitives";
import { invoke } from "../../../lib/operator";
import { useConnection } from "../../../stores/connection";
import { AppStoreBillingManagement, AppStoreBillingNotice } from "./AppStoreBilling";
import { Card, Row, SettingsSectionHeader } from "./section-kit";

const BillingRedirectSchema = z.strictObject({
  url: z
    .url()
    .max(2048)
    .refine((url) => new URL(url).protocol === "https:", "Billing redirects must use HTTPS"),
});
const BillingAbandonSchema = z.strictObject({ abandoned: z.boolean() });

type BillingEntitlement = MatrixBillingPublicEntitlementV2;
type BillingInterval = "monthly";
type BillingPlan = "matrix_starter" | "matrix_builder" | "matrix_max";
type BillingRegion = MatrixHostedBillingRegionSlug;
type BillingAction = "checkout" | "portal" | "abandon";

interface BillingUiState {
  plan: BillingPlan | null;
  interval: BillingInterval;
  region: BillingRegion;
  actionError: string | null;
  actionLoading: BillingAction | null;
}

type BillingUiAction =
  | { type: "set-plan"; plan: BillingPlan }
  | { type: "set-region"; region: BillingRegion }
  | { type: "start-action"; action: BillingAction }
  | { type: "finish-action" }
  | { type: "fail-action"; message: string };

const INITIAL_BILLING_UI_STATE: BillingUiState = {
  plan: null,
  interval: "monthly",
  region: "region_fsn1",
  actionError: null,
  actionLoading: null,
};

const PLAN_LABELS: Record<string, string> = {
  matrix_starter: "Starter",
  matrix_builder: "Builder",
  matrix_max: "Max",
  internal: "Internal",
};

const DEVELOPER_TOOL_LABELS: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  pi: "Pi",
};

const PLANS: Array<{ slug: BillingPlan; label: string }> = [
  { slug: "matrix_starter", label: "Starter · $20/month" },
  { slug: "matrix_builder", label: "Builder · $100/month" },
  { slug: "matrix_max", label: "Max · $200/month" },
];

const REGIONS: Array<{ slug: BillingRegion; label: string }> = MATRIX_HOSTED_BILLING_REGIONS.map(
  (region) => ({ slug: region.slug, label: `${region.flag} ${region.label}` }),
);

function closestBillingRegion(): BillingRegion {
  try {
    return closestMatrixRegionSlug(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch (error: unknown) {
    console.warn("[billing] unable to detect closest server location:", error instanceof Error ? error.name : typeof error);
    return "region_fsn1";
  }
}

function planLabel(slug: string): string {
  return PLAN_LABELS[slug] ?? slug.replace(/^matrix_/, "").replaceAll("_", " ");
}

function formatStatus(status: string): string {
  return status.replaceAll("_", " ");
}

function developerToolsLabel(toolIds: string[]): string {
  if (toolIds.length === 0) return "None";
  return toolIds.map((toolId) => DEVELOPER_TOOL_LABELS[toolId] ?? toolId).join(", ");
}

function entitlementSummary(entitlement: BillingEntitlement | null): string {
  if (!entitlement) return "No billing entitlement found.";
  return `${planLabel(entitlement.planSlug)} · ${formatStatus(entitlement.status)}`;
}

function billingHeadline(active: boolean, appStorePlan: AppStoreBillingView | null): string {
  if (appStorePlan?.state === "paused") return "Billing paused";
  if (appStorePlan?.state === "ended") return "Plan ended";
  return active ? "Billing active" : "Billing required";
}

function billingUiReducer(state: BillingUiState, action: BillingUiAction): BillingUiState {
  switch (action.type) {
    case "set-plan":
      return { ...state, plan: action.plan };
    case "set-region":
      return { ...state, region: action.region };
    case "start-action":
      return { ...state, actionError: null, actionLoading: action.action };
    case "finish-action":
      return { ...state, actionLoading: null };
    case "fail-action":
      return { ...state, actionError: action.message, actionLoading: null };
  }
}

async function openBillingUrl(url: string): Promise<void> {
  await invoke("shell:open-external", { url });
}

function useBillingStatus() {
  const api = useConnection((s) => s.api);
  const [status, setStatus] = useState<MatrixBillingStatusV2 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const refreshSequenceRef = useRef(0);

  const refresh = useCallback(async () => {
    const refreshSequence = ++refreshSequenceRef.current;
    if (!api) {
      setStatus(null);
      setLoading(false);
      setError(false);
      return;
    }
    setLoading(true);
    setError(false);
    try {
      // Without the source version the server shows a plan bought in the iOS app as support-managed (spec 2796).
      const raw = await api.get<unknown>("/billing/status?trialOfferVersion=2&entitlementSourceVersion=2");
      const parsed = MatrixBillingStatusV2Schema.parse(raw);
      if (refreshSequence !== refreshSequenceRef.current) return;
      setStatus(parsed);
    } catch (err: unknown) {
      if (refreshSequence !== refreshSequenceRef.current) return;
      console.warn("[billing] status unavailable:", err instanceof Error ? err.message : String(err));
      setStatus(null);
      setError(true);
    } finally {
      if (refreshSequence === refreshSequenceRef.current) setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const refreshOnFocus = () => void refresh();
    window.addEventListener("focus", refreshOnFocus);
    return () => window.removeEventListener("focus", refreshOnFocus);
  }, [refresh]);

  return { status, loading, error, refresh };
}

export default function BillingSection() {
  const api = useConnection((s) => s.api);
  const platformHost = useConnection((s) => s.platformHost);
  const { status, loading, error, refresh } = useBillingStatus();
  const [ui, dispatchUi] = useReducer(
    billingUiReducer,
    INITIAL_BILLING_UI_STATE,
    (initialState) => ({ ...initialState, region: closestBillingRegion() }),
  );

  const active = status?.access.runtimeProxyAllowed === true;
  const entitlement = status?.entitlement ?? null;
  const appStorePlan = appStoreBillingView(entitlement);
  const activeCheckout = status?.activeCheckout ?? null;
  const selectedPlan = activeCheckout?.planSlug ?? ui.plan ?? getMatrixBillingDefaultPlanSlug(status?.trialOffer);
  const trialDurationDays = getMatrixBillingTrialDurationDays(status?.trialOffer, selectedPlan);
  const selectedRegion = activeCheckout?.regionSlug ?? ui.region;
  const portalAvailable = entitlement?.portalAvailable === true;
  const settingsUrl = useMemo(() => {
    const base = platformHost.startsWith("https://") ? platformHost : "https://app.matrix-os.com";
    return `${base.replace(/\/$/, "")}/?billing=setup`;
  }, [platformHost]);

  async function startCheckout(): Promise<void> {
    if (!api || ui.actionLoading) return;
    dispatchUi({ type: "start-action", action: "checkout" });
    try {
      const raw = await api.post<unknown>("/billing/checkout", {
        planSlug: selectedPlan,
        interval: activeCheckout?.interval ?? ui.interval,
        regionSlug: selectedRegion,
        ...(activeCheckout ? { developerTools: activeCheckout.developerTools } : {}),
      });
      const parsed = BillingRedirectSchema.parse(raw);
      await openBillingUrl(parsed.url);
      await refresh();
      dispatchUi({ type: "finish-action" });
    } catch (err: unknown) {
      console.warn("[billing] checkout unavailable:", err instanceof Error ? err.message : String(err));
      dispatchUi({ type: "fail-action", message: "Checkout is unavailable. Try again in a moment." });
    }
  }

  async function abandonCheckout(): Promise<void> {
    if (!api || ui.actionLoading || !activeCheckout) return;
    dispatchUi({ type: "start-action", action: "abandon" });
    try {
      BillingAbandonSchema.parse(await api.post<unknown>("/billing/checkout/abandon", {
        runtimeSlot: "primary",
      }));
      dispatchUi({ type: "finish-action" });
      await refresh();
    } catch (err: unknown) {
      console.warn("[billing] checkout abandonment unavailable:", err instanceof Error ? err.name : typeof err);
      dispatchUi({ type: "fail-action", message: "We couldn't release this checkout. Try again in a moment." });
    }
  }

  async function openPortal(): Promise<void> {
    if (!api || loading || error || !portalAvailable || ui.actionLoading) return;
    dispatchUi({ type: "start-action", action: "portal" });
    try {
      const raw = await api.post<unknown>("/billing/portal", {});
      const parsed = BillingRedirectSchema.parse(raw);
      await openBillingUrl(parsed.url);
      dispatchUi({ type: "finish-action" });
    } catch (err: unknown) {
      console.warn("[billing] portal unavailable:", err instanceof Error ? err.message : String(err));
      dispatchUi({ type: "fail-action", message: "Billing portal is unavailable. Try again in a moment." });
    }
  }

  return (
    <>
      <SettingsSectionHeader
        title="Billing"
        description="View your plan and manage your subscription, invoices, and payment methods."
      />
      <Card>
        <div className="flex items-center gap-3">
          <div
            className="flex size-10 items-center justify-center rounded-lg"
            style={{ background: "var(--accent-muted)", color: "var(--accent-text)" }}
          >
            <CreditCard size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
              {loading ? "Checking billing..." : billingHeadline(active, appStorePlan)}
            </p>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {loading
                ? "Reading your platform billing status."
                : appStorePlan ? `${appStorePlan.planLabel} · ${appStorePlan.statusLabel}` : entitlementSummary(entitlement)}
            </p>
          </div>
          <Button onClick={() => void refresh()} disabled={loading}>
            Refresh
          </Button>
        </div>

        {error ? (
          <p className="text-sm" style={{ color: "var(--warning-text)" }}>
            Billing status unavailable. The desktop app could not verify your plan.
          </p>
        ) : null}

        {appStorePlan ? <AppStoreBillingNotice plan={appStorePlan} /> : null}

        <Row label="Access" value={loading ? "Checking" : active ? "Runtime allowed" : "Runtime locked"} />
        {entitlement ? (
          <>
            <Row label="Plan" value={planLabel(entitlement.planSlug)} />
            <Row label="Status" value={appStorePlan?.statusLabel ?? formatStatus(entitlement.status)} />
            {appStorePlan?.facts.map((fact) => <Row key={fact.label} label={fact.label} value={fact.value} />)}
            <Row
              label="Runtime slots"
              value={`${entitlement.includedRuntimeSlots + entitlement.addonRuntimeSlots} of ${entitlement.maxRuntimeSlots}`}
            />
          </>
        ) : null}

        {appStorePlan ? (
          <AppStoreBillingManagement plan={appStorePlan} onOpen={(url) => void openBillingUrl(url)} />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
            <div className="min-w-0 flex-1 basis-64">
              <p className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                Billing management
              </p>
              <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
                {loading
                  ? "Checking billing management availability."
                  : error || !api
                    ? "Refresh your billing status to check whether billing management is available."
                    : portalAvailable
                      ? "Manage your subscription, invoices, and payment methods in your browser."
                      : entitlement?.source === "override"
                        ? "This account has no linked billing customer. Contact the Matrix team for billing help."
                        : "Billing management is not available for this account yet."}
              </p>
            </div>
            <Button
              variant="primary"
              onClick={() => void openPortal()}
              disabled={!api || loading || error || !portalAvailable || ui.actionLoading !== null}
            >
              {ui.actionLoading === "portal" ? "Opening..." : "Manage billing"}
              <ExternalLink size={14} />
            </Button>
          </div>
        )}

        {!active && !appStorePlan?.billsOwner ? (
          <div className="flex flex-col gap-3 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
            <div className="grid gap-3">
              <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                Plan
                <select
                  value={selectedPlan}
                  disabled={activeCheckout !== null}
                  onChange={(event) => dispatchUi({ type: "set-plan", plan: event.currentTarget.value as BillingPlan })}
                  className="h-9 rounded-md border px-2 text-sm"
                  style={{ background: "var(--bg-sunken)", borderColor: "var(--border-default)", color: "var(--text-primary)" }}
                >
                  {PLANS.map((option) => (
                    <option key={option.slug} value={option.slug}>{option.label}</option>
                  ))}
                </select>
              </label>
              <details className="rounded-md border px-3 py-2" style={{ borderColor: "var(--border-default)" }}>
                <summary className="cursor-pointer text-xs" style={{ color: "var(--text-secondary)" }}>
                  Server location · {REGIONS.find((region) => region.slug === selectedRegion)?.label}
                </summary>
                <label className="mt-2 flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                  Change server location
                  <select
                    value={selectedRegion}
                    disabled={activeCheckout !== null}
                    onChange={(event) => dispatchUi({ type: "set-region", region: event.currentTarget.value as BillingRegion })}
                    className="h-9 rounded-md border px-2 text-sm"
                    style={{ background: "var(--bg-sunken)", borderColor: "var(--border-default)", color: "var(--text-primary)" }}
                  >
                    {REGIONS.map((option) => (
                      <option key={option.slug} value={option.slug}>{option.label}</option>
                    ))}
                  </select>
                </label>
              </details>
              {activeCheckout ? (
                <div
                  aria-label="Saved checkout choices"
                  className="grid gap-2 rounded-md border px-3 py-2"
                  style={{ borderColor: "var(--border-default)" }}
                >
                  <Row
                    label="Billing interval"
                    value={activeCheckout.interval === "annual" ? "Annual" : "Monthly"}
                  />
                  <Row
                    label="Developer tools"
                    value={developerToolsLabel(activeCheckout.developerTools)}
                  />
                </div>
              ) : null}
            </div>
            {trialDurationDays !== null ? (
              <div className="text-sm" style={{ color: "var(--text-secondary)" }}>
                <p className="font-semibold" style={{ color: "var(--text-primary)" }}>$0 today</p>
                <p>{trialDurationDays}-day free trial. Your selected plan is billed after the trial unless you cancel.</p>
                <p className="mt-2 text-xs">{MATRIX_HOSTED_TRIAL_RETENTION_NOTICE}</p>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                {activeCheckout
                  ? `Your ${planLabel(activeCheckout.planSlug)} checkout is still open. Resume it or release it before changing options.`
                  : "Checkout opens in your browser and returns to Matrix OS after billing is confirmed."}
              </p>
              <Button variant="primary" onClick={() => void startCheckout()} disabled={!api || ui.actionLoading !== null}>
                {ui.actionLoading === "checkout"
                  ? "Opening..."
                  : activeCheckout
                    ? "Resume checkout"
                    : trialDurationDays !== null
                      ? `Start ${trialDurationDays}-day trial`
                      : "Continue to checkout"}
                <ExternalLink size={14} />
              </Button>
            </div>
            {activeCheckout ? (
              <Button
                variant="ghost"
                onClick={() => void abandonCheckout()}
                disabled={!api || ui.actionLoading !== null}
              >
                {ui.actionLoading === "abandon" ? "Releasing..." : "Choose different options"}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => void openBillingUrl(settingsUrl)}>
              Open billing setup in browser
            </Button>
          </div>
        ) : null}

        {ui.actionError ? (
          <p role="alert" className="text-sm" style={{ color: "var(--danger-text)" }}>
            {ui.actionError}
          </p>
        ) : null}
      </Card>
    </>
  );
}
