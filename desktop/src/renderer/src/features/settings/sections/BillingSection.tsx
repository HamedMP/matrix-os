import { CreditCard, ExternalLink } from "@renderer/lib/hugeicons";
import {
  MatrixBillingStatusSchema,
  getMatrixBillingDefaultPlanSlug,
  getMatrixBillingTrialDurationDays,
  MATRIX_BILLING_DEFAULT_PLAN_HEADER,
  MATRIX_HOSTED_TRIAL_RETENTION_NOTICE,
  MATRIX_HOSTED_BILLING_REGIONS,
  MATRIX_LARGE_SHAPE_CONTACT,
  closestMatrixRegionSlug,
  type MatrixHostedBillingRegionSlug,
  type MatrixBillingPublicEntitlement,
  type MatrixBillingStatus,
} from "@matrix-os/contracts";
import { FREE_PLAN_COPY, freePlanSleepSentence } from "@matrix-os/contracts/free-plan-copy";
import { BillingOffersSchema, FREE_SLEEP_OFFERS_PATH, type BillingOffers } from "@matrix-os/contracts/lifecycle";
import { checkoutRefusalMessage, isBillingPlanOffered, UNAVAILABLE_SAVED_CHECKOUT_MESSAGE, type CheckoutMessage } from "@matrix-os/ui/billing";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { z } from "zod/v4";
import { AppError } from "../../../../../shared/app-error";
import { Button } from "../../../design/primitives";
import { invoke } from "../../../lib/operator";
import type { ApiClient } from "../../../lib/api";
import { useConnection } from "../../../stores/connection";
import { Card, Row, SettingsSectionHeader } from "./section-kit";

const BillingRedirectSchema = z.strictObject({
  url: z
    .url()
    .max(2048)
    .refine((url) => new URL(url).protocol === "https:", "Billing redirects must use HTTPS"),
});
const BillingAbandonSchema = z.strictObject({ abandoned: z.boolean() });

type BillingEntitlement = MatrixBillingPublicEntitlement;
type BillingInterval = "monthly";
type BillingPlan = "matrix_starter" | "matrix_builder" | "matrix_max";
type BillingRegion = MatrixHostedBillingRegionSlug;
type BillingAction = "checkout" | "portal" | "abandon";

interface BillingUiState {
  plan: BillingPlan | null;
  interval: BillingInterval;
  region: BillingRegion;
  actionError: CheckoutMessage | null;
  actionLoading: BillingAction | null;
}

type BillingUiAction =
  | { type: "set-plan"; plan: BillingPlan }
  | { type: "set-region"; region: BillingRegion }
  | { type: "start-action"; action: BillingAction }
  | { type: "finish-action" }
  | ({ type: "fail-action" } & CheckoutMessage);

const INITIAL_BILLING_UI_STATE: BillingUiState = {
  plan: null,
  interval: "monthly",
  region: "region_fsn1",
  actionError: null,
  actionLoading: null,
};

const PLAN_LABELS: Record<string, string> = {
  matrix_free: FREE_PLAN_COPY.planName,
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

// Max is not sold (Hamed, 2026-12-08): 64 GB is Contact us / waitlist. Existing Max owners keep their plan label.
const LARGE_SHAPE_CONTACT_EMAIL = new URL(MATRIX_LARGE_SHAPE_CONTACT.contactHref).pathname;

const PLANS: Array<{ slug: BillingPlan; label: string }> = [
  { slug: "matrix_starter", label: "Starter · $20/month" },
  { slug: "matrix_builder", label: "Builder · $100/month" },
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
      return { ...state, actionError: { message: action.message, contact: action.contact }, actionLoading: null };
  }
}

async function openBillingUrl(url: string): Promise<void> {
  await invoke("shell:open-external", { url });
}

async function loadBillingOffers(api: ApiClient, path: string): Promise<BillingOffers | undefined> {
  try {
    const raw = await api.get<unknown>(path, { cache: "no-store", timeoutMs: 10_000 });
    const offers = BillingOffersSchema.safeParse(raw);
    return offers.success ? offers.data : undefined;
  } catch (error: unknown) {
    console.warn("[billing] offers unavailable:", error instanceof Error ? error.name : typeof error);
    return undefined;
  }
}

function useBillingStatus() {
  const api = useConnection((s) => s.api);
  const [billing, setBilling] = useState<{
    status: MatrixBillingStatus;
    offers?: BillingOffers;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const refreshSequenceRef = useRef(0);

  const refresh = useCallback(async () => {
    const refreshSequence = ++refreshSequenceRef.current;
    if (!api) {
      setBilling(null);
      setLoading(false);
      setError(false);
      return;
    }
    setLoading(true);
    setError(false);
    try {
      const raw = await api.get<unknown>("/billing/status?trialOfferVersion=2", {
        headers: { [MATRIX_BILLING_DEFAULT_PLAN_HEADER]: "1" },
      });
      const parsed = MatrixBillingStatusSchema.parse(raw);
      if (refreshSequence !== refreshSequenceRef.current) return;
      const offersPath = parsed.entitlement?.source === "free"
        ? FREE_SLEEP_OFFERS_PATH
        : parsed.access.runtimeProxyAllowed ? null : "/billing/offers";
      const offers = offersPath ? await loadBillingOffers(api, offersPath) : undefined;
      if (refreshSequence !== refreshSequenceRef.current) return;
      setBilling({ status: parsed, offers });
    } catch (err: unknown) {
      if (refreshSequence !== refreshSequenceRef.current) return;
      console.warn("[billing] status unavailable:", err instanceof Error ? err.message : String(err));
      setBilling(null);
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

  return {
    status: billing?.status,
    machines: billing?.offers?.machines,
    freeIdleSleepMinutes: billing?.offers?.free.idleSleepMinutes,
    loading, error, refresh,
  };
}

export default function BillingSection() {
  const api = useConnection((s) => s.api);
  const platformHost = useConnection((s) => s.platformHost);
  const { status, machines, freeIdleSleepMinutes, loading, error, refresh } = useBillingStatus();
  const [ui, dispatchUi] = useReducer(
    billingUiReducer,
    INITIAL_BILLING_UI_STATE,
    (initialState) => ({ ...initialState, region: closestBillingRegion() }),
  );

  const active = status?.access.runtimeProxyAllowed === true;
  const entitlement = status?.entitlement ?? null;
  const activeCheckout = status?.activeCheckout ?? null;
  const selectedRegion = activeCheckout?.regionSlug ?? ui.region;
  const preferredPlan = activeCheckout?.planSlug ?? ui.plan ?? getMatrixBillingDefaultPlanSlug(status?.trialOffer);
  const availablePlans = PLANS.filter(({ slug }) => isBillingPlanOffered(slug, selectedRegion, machines));
  const savedLargePlanOffered = activeCheckout?.planSlug === "matrix_max"
    && isBillingPlanOffered(activeCheckout.planSlug, selectedRegion, machines);
  const selectedPlan = availablePlans.some(({ slug }) => slug === preferredPlan) || savedLargePlanOffered
    ? preferredPlan : null;
  const trialDurationDays = selectedPlan === null ? null : getMatrixBillingTrialDurationDays(status?.trialOffer, selectedPlan);
  const checkoutDisabled = !api || loading || error || selectedPlan === null || ui.actionLoading !== null;
  const portalAvailable = entitlement?.portalAvailable === true;
  const settingsUrl = useMemo(() => {
    const base = platformHost.startsWith("https://") ? platformHost : "https://app.matrix-os.com";
    return `${base.replace(/\/$/, "")}/?billing=setup`;
  }, [platformHost]);

  async function startCheckout(): Promise<void> {
    if (!api || checkoutDisabled || selectedPlan === null) return;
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
      // Builder full, 64 GB by request, or a plan this region lacks: say what to do, not "unavailable".
      const refusal = err instanceof AppError && err.httpStatus === 409 ? checkoutRefusalMessage({ error: err.detail }) : null;
      dispatchUi({
        type: "fail-action",
        message: refusal?.message ?? "Checkout is unavailable. Try again in a moment.",
        contact: refusal?.contact,
      });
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
              {loading ? "Checking billing..." : active ? "Billing active" : "Billing required"}
            </p>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {loading ? "Reading your platform billing status." : entitlementSummary(entitlement)}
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

        <Row label="Access" value={loading ? "Checking" : active ? "Runtime allowed" : "Runtime locked"} />
        {entitlement ? (
          <>
            <Row label="Plan" value={planLabel(entitlement.planSlug)} />
            <Row label="Status" value={formatStatus(entitlement.status)} />
            <Row
              label="Runtime slots"
              value={`${entitlement.includedRuntimeSlots + entitlement.addonRuntimeSlots} of ${entitlement.maxRuntimeSlots}`}
            />
          </>
        ) : null}

        {entitlement?.source === "free"
          ? <Row label="Sleep and wake" value={freePlanSleepSentence(freeIdleSleepMinutes)} />
          : null}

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

        {!active ? (
          <div className="flex flex-col gap-3 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
            <div className="grid gap-3">
              <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                Plan
                <select
                  value={selectedPlan ?? ""}
                  disabled={activeCheckout !== null}
                  onChange={(event) => {
                    const plan = availablePlans.find(({ slug }) => slug === event.currentTarget.value);
                    if (plan) dispatchUi({ type: "set-plan", plan: plan.slug });
                  }}
                  className="h-9 rounded-md border px-2 text-sm"
                  style={{ background: "var(--bg-sunken)", borderColor: "var(--border-default)", color: "var(--text-primary)" }}
                >
                  {selectedPlan === null ? <option value="" disabled>Choose an available plan</option> : null}
                  {selectedPlan === "matrix_max" ? <option value="matrix_max">64 GB</option> : null}
                  {PLANS.map((option) => {
                    const offered = availablePlans.includes(option);
                    return <option key={option.slug} value={option.slug} disabled={!offered}>
                      {option.label}{offered ? "" : " · Not offered in this location"}
                    </option>;
                  })}
                </select>
              </label>
              {/* 64 GB is not sold (Hamed, 2026-12-08): contact, never a checkout. Electron opens https only, so the address is text. */}
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                {MATRIX_LARGE_SHAPE_CONTACT.headline} {MATRIX_LARGE_SHAPE_CONTACT.contactLabel}: <span className="select-text">{LARGE_SHAPE_CONTACT_EMAIL}</span>
              </p>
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
                  ? selectedPlan
                    ? `Your ${planLabel(activeCheckout.planSlug)} checkout is still open. Resume it or release it before changing options.`
                    : UNAVAILABLE_SAVED_CHECKOUT_MESSAGE
                  : "Checkout opens in your browser and returns to Matrix OS after billing is confirmed."}
              </p>
              <Button variant="primary" onClick={() => void startCheckout()} disabled={checkoutDisabled}>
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
            {ui.actionError.message}
            {ui.actionError.contact ? (
              <span className="mt-1 block">
                {ui.actionError.contact.label} by emailing <span className="select-text">{ui.actionError.contact.email}</span>.
              </span>
            ) : null}
          </p>
        ) : null}
      </Card>
    </>
  );
}
