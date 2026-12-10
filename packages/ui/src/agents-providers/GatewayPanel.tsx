import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronRight } from "lucide-react";
import { randomUUID } from "../random-uuid.js";
import { Checkbox } from "../Checkbox.js";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { checkoutUnavailablePresentation } from "./checkout-unavailable-presentation.js";
import { useDialogFocus } from "./use-dialog-focus.js";
import { useGettingStartedBlocker } from "../getting-started-visibility.js";
import { useLocalObservationExpiry } from "../local-observation-expiry.js";
import { Button } from "../Button.js";
import type {
  ProviderAccessSource,
  ProviderGatewayPolicy,
  ProviderModelProvider,
  ProviderSettingsSnapshot,
  SpeechCapabilitiesResponse,
  FundedAiUpstreamPreferenceView,
} from "@matrix-os/contracts";
import { FreeAiCreditUnavailableError, MATRIX_FREE_AI_CREDIT_UNAVAILABLE } from "@matrix-os/contracts";
import type { ProviderSettingsMutationIntent } from "./types.js";
import { gatewayChatAvailableMicrousd, gatewayCreditLines, gatewayCreditStaleAfter, gatewayPolicyAllowsModel, localDateTimeWithZone, money, shortDate, titleCase } from "./utils.js";

const CREDIT_CHECKOUT_FAILED_MESSAGE = "Checkout could not be opened. Try again.";
interface GatewayDisclosure {
  open: boolean;
  onOpenChange(open: boolean): void;
}

function GatewayDetails({ controls, disclosure, children }: { controls?: ReactNode; disclosure?: GatewayDisclosure; children: ReactNode }) {
  const [localOpen, setLocalOpen] = useState(false);
  if (!controls) return <>{children}</>;
  const open = disclosure?.open ?? localOpen;
  return <Collapsible.Root open={open} onOpenChange={disclosure?.onOpenChange ?? setLocalOpen} className="matrix-ap-route-accounts">
    <Collapsible.Trigger asChild>
      <Button tone="studio" variant="ghost" size="sm"><ChevronRight size={14} aria-hidden />Accounts and credit</Button>
    </Collapsible.Trigger>
    {/* Mounted account actions register their refs with the Add account menu while collapsed. */}
    <Collapsible.Content forceMount hidden={!open}>{controls}{children}</Collapsible.Content>
  </Collapsible.Root>;
}
const upstreamOptions = [
  ["cloudflare", "Cloudflare"],
  ["aws_bedrock", "AWS Bedrock"],
] as const;

const capabilityLabels = {
  tools: "Tools",
  vision: "Vision",
  reasoning: "Reasoning",
  long_context: "Long context",
  audio: "Audio",
};

// Purpose labels belong to the approved Matrix catalog, not arbitrary capability badges.
const modelPurposes: Readonly<Record<string, string>> = {
  "anthropic/claude-sonnet-5": "Coding",
  "claude-sonnet-5": "Coding",
  "@cf/zai-org/glm-5.3-flash": "General",
};

export function matrixGatewayEligibleModels(
  source: ProviderAccessSource | null,
  policy: ProviderGatewayPolicy | null,
  provider: ProviderModelProvider | null,
): ProviderModelProvider["models"] {
  if (source?.kind !== "matrix_gateway" || !policy || !provider) return [];
  return provider.models.filter((model) => model.enabled
    && source.eligibleModelIds.includes(model.id)
    && gatewayPolicyAllowsModel(policy, model.id));
}

export function isMatrixGatewaySourceReady(
  source: ProviderAccessSource | null,
  policy: ProviderGatewayPolicy | null,
  provider: ProviderModelProvider | null,
  now = Date.now(),
): boolean {
  return isMatrixGatewayRouteVerified(source, policy, provider)
    && (gatewayChatAvailableMicrousd(source, now) ?? 0) > 0;
}

/** Purchase verification remains independent of spendable Chat capacity. */
function isMatrixGatewayRouteVerified(
  source: ProviderAccessSource | null,
  policy: ProviderGatewayPolicy | null,
  provider: ProviderModelProvider | null,
): boolean {
  return source?.readiness.state === "ready"
    && matrixGatewayEligibleModels(source, policy, provider).length > 0;
}

/** Server-projected discovery is display-only and cannot establish readiness. */
export function isMatrixGatewaySourceDiscoverable(
  source: ProviderAccessSource,
  policy: ProviderGatewayPolicy | null,
  provider: ProviderModelProvider | null,
): boolean {
  return source.readiness.checkedAt !== null
    && (source.readiness.state === "ready" || source.readiness.state === "unavailable")
    && source.usage.kind === "managed_credit" && source.usage.state === "current"
    && matrixGatewayEligibleModels(source, policy, provider).length > 0;
}

export function GatewayPanel({
  source,
  policy,
  provider,
  disabled,
  refreshDisabled = false,
  canSetBudget,
  modelInventory,
  speechPreviewQuota,
  canSetAllowlist,
  canAddCredit,
  canSetUpstream = false,
  upstreamPreference,
  onMutate,
  onAddCredit,
  onRefresh,
  onUseGateway,
  selectedAgentName = null,
  selectedAgentEnabled = false,
  selectedModelName = null,
  isSelected = false,
  savedRouteUnavailable = false,
  compatibleAgents = [],
  onChooseAgent,
  onUsageHistory,
  subscriptions,
  studioControls,
  creditDisclosure,
}: {
  creditDisclosure?: GatewayDisclosure;
  studioControls?: ReactNode;
  source: ProviderAccessSource | null;
  policy: ProviderGatewayPolicy | null;
  provider: ProviderModelProvider | null;
  modelInventory?: ProviderSettingsSnapshot["matrixModelInventory"];
  speechPreviewQuota?: SpeechCapabilitiesResponse["previewQuota"];
  disabled: boolean;
  refreshDisabled?: boolean;
  canSetBudget: boolean;
  canSetAllowlist: boolean;
  canAddCredit: boolean;
  canSetUpstream?: boolean;
  upstreamPreference?: FundedAiUpstreamPreferenceView;
  onMutate: (intent: ProviderSettingsMutationIntent) => void;
  onAddCredit: (
    sourceId: string,
    packageId: "usd_5" | "usd_10" | "usd_25",
    requestId: string,
  ) => Promise<void> | void;
  onRefresh: () => void;
  onUseGateway?: () => void;
  selectedAgentName?: string | null;
  selectedAgentEnabled?: boolean;
  selectedModelName?: string | null;
  isSelected?: boolean;
  savedRouteUnavailable?: boolean;
  compatibleAgents?: ReadonlyArray<{ id: string; displayName: string }>;
  onChooseAgent?: (id: string) => void;
  onUsageHistory?: () => void;
  subscriptions?: ReactNode;
}) {
  const upstreamId = useId();
  // Older runtimes retain their readiness-based inventory. New runtimes provide
  // an explicit policy inventory that does not imply a runnable route.
  const offeredModels = modelInventory?.filter((model, index, inventory) => model.enabled
    && inventory.findIndex(candidate => candidate.providerId === model.providerId && candidate.id === model.id) === index)
    ?? provider?.models.filter(model => model.enabled
    && source?.eligibleModelIds.includes(model.id) && gatewayPolicyAllowsModel(policy, model.id)) ?? [];
  const budget = policy?.monthlyBudgetMicrousd ?? null;
  const previousBudget = useRef(budget);
  const [budgetUsd, setBudgetUsd] = useState(
    budget === null ? "" : String(budget / 1_000_000),
  );
  const [creditDialogOpen, setCreditDialogOpen] = useState(false);
  const [creditPackage, setCreditPackage] = useState<
    "usd_5" | "usd_10" | "usd_25"
  >("usd_5");
  const [creditBusy, setCreditBusy] = useState(false);
  const [creditError, setCreditError] = useState<string | null>(null);
  const [creditRequestId, setCreditRequestId] = useState("");
  // Scope identity prevents an old machine's checkout from settling a new dialog.
  const checkoutScope = useRef<{ sourceId: string | undefined; submit: typeof onAddCredit } | null>(null);
  useLayoutEffect(() => {
    // Suspended replacement renders must not invalidate the committed checkout.
    checkoutScope.current = { sourceId: source?.id, submit: onAddCredit };
    setCreditDialogOpen(false); setCreditBusy(false); setCreditError(null); setCreditRequestId("");
    return () => { checkoutScope.current = null; };
  }, [onAddCredit, source?.id]);
  useEffect(() => {
    const previous = previousBudget.current;
    previousBudget.current = budget;
    // An authoritative renewal must not discard an unsaved local edit.
    setBudgetUsd(draft => draft === (previous === null ? "" : String(previous / 1_000_000))
      ? budget === null ? "" : String(budget / 1_000_000)
      : draft);
  }, [budget]);
  const now = useLocalObservationExpiry([gatewayCreditStaleAfter(source)]) ?? Number.NaN;
  // Display the observed balance while the expiry effect synchronizes.
  const credit = gatewayCreditLines(source, Number.isNaN(now) ? Date.now() : now);
  const usageAsOf = source?.usage.asOf ?? null;
  const ready = isMatrixGatewaySourceReady(source, policy, provider, now);
  const creditRequired = source?.readiness.safeReason === "credit_required";
  const creditReserved = source?.readiness.safeReason === "credit_reserved"
    && source.usage.kind === "managed_credit" && source.usage.state === "current";
  const reservedCredit = source?.usage.kind === "managed_credit" && source.usage.credit.reservedMicrousd > 0
    ? `${money(source.usage.credit.reservedMicrousd, source.usage.currency)} reserved${source.usage.state === "stale" ? " (last confirmed)" : ""}` : null;
  const reservedBudget = source?.usage.kind === "managed_credit" && source.usage.budget.reservedThisMonthMicrousd > 0
    && source.usage.budget.reservedThisMonthMicrousd !== source.usage.credit.reservedMicrousd
    ? `${money(source.usage.budget.reservedThisMonthMicrousd, source.usage.currency)} monthly budget reserved${source.usage.state === "stale" ? " (last confirmed)" : ""}` : null;
  const settledUsage = source?.usage.kind === "managed_credit" && source.usage.usedMicrousd > 0
    ? `${money(source.usage.usedMicrousd, source.usage.currency)} used of ${money(source.usage.limitMicrousd, source.usage.currency)}` : null;
  const checkoutAvailable = Boolean(
    source &&
      policy?.topUpEnabled &&
      canAddCredit &&
      source.usage.kind === "managed_credit" &&
      source.usage.state === "current" &&
      (isMatrixGatewayRouteVerified(source, policy, provider) || creditRequired),
  );
  const checkoutUnavailable = checkoutUnavailablePresentation(source, policy, canAddCredit);
  const creditDialog = useRef<HTMLElement | null>(null);
  const closeCreditDialog = () => { if (!creditBusy) setCreditDialogOpen(false); };
  useDialogFocus(creditDialog, creditDialogOpen, closeCreditDialog);
  useGettingStartedBlocker(creditDialogOpen);

  const budgetExceeded = source?.readiness.safeReason === "budget_exceeded";
  const status = !source || !policy ? "Setup needed" : ready ? "Ready" : budgetExceeded ? "Monthly budget reached" : creditReserved ? "Credit reserved" : creditRequired ? "Credit needed"
    : source.readiness.state === "ready" ? "Unavailable" : titleCase(source.readiness.state);

  const saveBudget = () => {
    const trimmed = budgetUsd.trim();
    if (trimmed === "") {
      onMutate({ type: "set_gateway_budget", monthlyBudgetMicrousd: null });
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    onMutate({
      type: "set_gateway_budget",
      monthlyBudgetMicrousd: Math.round(parsed * 1_000_000),
    });
  };

  const submitCredit = async () => {
    if (creditBusy || !source || !checkoutAvailable || disabled) return;
    const requestScope = checkoutScope.current;
    if (!requestScope) return;
    setCreditBusy(true);
    setCreditError(null);
    try {
      await onAddCredit(source.id, creditPackage, creditRequestId);
      if (checkoutScope.current === requestScope) setCreditDialogOpen(false);
    } catch (error) {
      console.warn(
        "[provider-settings] Credit checkout failed:",
        error instanceof Error ? error.name : typeof error,
      );
      if (checkoutScope.current === requestScope) {
        setCreditError(error instanceof FreeAiCreditUnavailableError
          ? MATRIX_FREE_AI_CREDIT_UNAVAILABLE.message
          : CREDIT_CHECKOUT_FAILED_MESSAGE);
      }
    } finally {
      if (checkoutScope.current === requestScope) setCreditBusy(false);
    }
  };

  return (
    <section
      className="matrix-ap-panel matrix-ap-gateway"
      role="region"
      aria-label="Matrix AI"
    >
      {!studioControls && <div className="matrix-ap-panel-head">
        <div>
          <h2 id="matrix-ap-gateway-title">
            Matrix AI{" "}
            <span className="matrix-ap-beta">
              Beta
            </span>
          </h2>
          <p className="matrix-ap-help">
            Models from Matrix AI or your accounts.
          </p>
        </div>
        <span
          className="matrix-ap-status-chip"
          data-state={ready ? "ready" : "attention"}
        >
          <i aria-hidden="true" />
          {status}
        </span>
      </div>}

      {creditReserved ? <p className="matrix-ap-help">Your credit is reserved while usage is confirmed.</p> : null}
      {budgetExceeded ? <p className="matrix-ap-help">This computer has reached its Matrix AI monthly budget. Contact your workspace administrator or support.</p> : null}
      {source && policy && creditRequired ? (
        <p className="matrix-ap-help">{checkoutAvailable ? "Add credit to use Matrix AI." : "Matrix AI needs spendable credit."}</p>
      ) : null}

      <div className="matrix-ap-credit-row">
        <div>
          {credit.available && <span>Chat credit</span>}
          <strong>{credit.primary}</strong>
          {!credit.available && <Button tone={studioControls ? "studio" : undefined} size="sm" variant={studioControls ? "outline" : "ghost"} aria-label="Retry credit check"
            disabled={refreshDisabled} onClick={onRefresh}>Retry</Button>}
          {credit.secondary ? <span>{credit.secondary}</span> : null}
          {reservedCredit ? <span>{reservedCredit}</span> : null}
          {credit.stale ? (
            <span>Credit last confirmed {shortDate(usageAsOf)}</span>
          ) : null}
        </div>
        <div className="matrix-ap-actions">
          <button
            type="button"
            className="matrix-ap-button"
            disabled={!onUsageHistory || disabled}
            onClick={onUsageHistory}
            title={
              !onUsageHistory
                ? "Usage history is unavailable on this computer"
                : undefined
            }
          >
            Usage history
          </button>
          <button
              type="button"
              className="matrix-ap-button matrix-ap-button-primary"
              onClick={() => {
                setCreditError(null);
                setCreditRequestId(randomUUID());
                setCreditDialogOpen(true);
              }}
              disabled={disabled}
            >
              Buy credit
            </button>
        </div>
      </div>

      <GatewayDetails controls={studioControls} disclosure={creditDisclosure}>
      {(source?.usage.kind === "managed_credit" && source.usage.previewQuota) || speechPreviewQuota ? (
        <div className="matrix-ap-preview-allowances" role="group" aria-label="Preview allowances">
          {source?.usage.kind === "managed_credit" && source.usage.previewQuota ? (
            <div className="matrix-ap-preview-allowance">
              <span>Preview Chat</span>
              <strong>{source.usage.previewQuota.requestsRemaining} of {source.usage.previewQuota.requestLimit} requests remaining</strong>
              <small>Available until {localDateTimeWithZone(source.usage.previewQuota.expiresAt)}</small>
            </div>
          ) : null}
          {speechPreviewQuota ? (
            <div className="matrix-ap-preview-allowance">
              <span>Preview dictation</span>
              <strong>{speechPreviewQuota.requestsRemaining} of {speechPreviewQuota.requestLimit} requests remaining</strong>
              <small>Available until {localDateTimeWithZone(speechPreviewQuota.expiresAt)}</small>
            </div>
          ) : null}
        </div>
      ) : null}

      {policy && source ? (
        <div className="matrix-ap-model-inventory">
          <h3>Available models</h3>
          <ul>
            {offeredModels
              .map((model) => (
                <li key={"accessSourceId" in model ? `${model.accessSourceId}:${model.id}` : model.id}>
                  <span>{model.displayName}</span>
                  {modelPurposes[model.id] ? <span className="matrix-ap-model-capability">{modelPurposes[model.id]}</span> : null}
                  {model.capabilities?.map(capability => (
                    <span key={capability} className="matrix-ap-model-capability">{capabilityLabels[capability]}</span>
                  ))}
                </li>
              ))}
          </ul>
          {offeredModels.length === 0 ? (
            <p className="matrix-ap-help">
              No models are enabled for this computer.
            </p>
          ) : null}
        </div>
      ) : null}
      {subscriptions ?? <p className="matrix-ap-gateway-footer">
        Already have Claude or ChatGPT? Connect it on the agent instead.
      </p>}
      <div className="matrix-ap-gateway-settings">
        {!ready ? (
          <div className="matrix-ap-actions">
            <button
              type="button"
              className="matrix-ap-button"
              disabled={disabled}
              onClick={onRefresh}
              title={source?.readiness.safeReason === "policy" || source?.readiness.action === "contact_owner"
                ? "Matrix AI is restricted by your workspace. Ask your administrator."
                : "Check Matrix AI availability"}
            >
              Check again
            </button>
          </div>
        ) : null}

        {ready && onUseGateway && (!isSelected || !selectedAgentEnabled) ? (
          <div className="matrix-ap-actions">
            <button type="button" className="matrix-ap-button matrix-ap-button-primary" disabled={disabled} onClick={onUseGateway}>
              Use Matrix AI
            </button>
            {!isSelected && selectedAgentName && selectedModelName ? (
              <span className="matrix-ap-selected-tag">{selectedAgentName} · {selectedModelName}</span>
            ) : null}
          </div>
        ) : null}
        {ready && isSelected && selectedAgentEnabled ? (
          <span className="matrix-ap-selected-tag">Selected for {selectedAgentName}</span>
        ) : null}
        {ready && !onUseGateway && !isSelected && onChooseAgent && compatibleAgents.length > 0 ? (
          <div className="matrix-ap-actions">
            {compatibleAgents.map(agent => (
              <button key={agent.id} type="button" className="matrix-ap-button" onClick={() => onChooseAgent(agent.id)}>
                Choose {agent.displayName}
              </button>
            ))}
          </div>
        ) : null}
        {ready && savedRouteUnavailable ? (
          <p className="matrix-ap-help">Saved Matrix model unavailable. Choose an allowed model.</p>
        ) : null}

        {upstreamPreference && policy && source ? (
          <div
            className="matrix-ap-upstream"
            role="group"
            aria-labelledby={`${upstreamId}-label`}
            aria-describedby={`${upstreamId}-access`}
          >
            <div className="matrix-ap-upstream-label">
              <strong id={`${upstreamId}-label`}>Matrix AI upstream</strong>
              <span id={`${upstreamId}-access`} className="matrix-ap-selected-tag">Developer access</span>
            </div>
            <div className="matrix-ap-upstream-options">
              {upstreamOptions.map(([value, label]) => {
                const selected = value === upstreamPreference.selectedUpstream;
                return (
                  <Button
                    key={value}
                    size="sm"
                    variant="ghost"
                    aria-pressed={selected}
                    disabled={disabled || !canSetUpstream}
                    style={{
                      outline: undefined, // Keep the panel's :focus-visible outline.
                      ...(selected ? { background: "var(--matrix-ap-overlay)", color: "var(--matrix-ap-text)" } : {}),
                    }}
                    onClick={() => {
                      if (!selected) onMutate({ type: "set_gateway_upstream",
                        expectedUpstreamRevision: upstreamPreference.revision, selectedUpstream: value });
                    }}
                  >
                    {label}
                  </Button>
                );
              })}
            </div>
            {upstreamPreference.selectedUpstream !== upstreamPreference.effectiveUpstream ? (
              <p className="matrix-ap-upstream-fallback" role="status">Using Cloudflare until Bedrock is ready.</p>
            ) : null}
          </div>
        ) : null}

        {policy && source ? (
          <>
            {!canSetBudget || settledUsage || reservedBudget ? (
              <div className="matrix-ap-gateway-budget">
                {!canSetBudget ? (
                  <div>
                    <span>Monthly budget</span>
                    <strong>{budget === null ? "No monthly limit" : money(budget)}</strong>
                    <small>Managed by your workspace</small>
                  </div>
                ) : null}
                {settledUsage ? <span>{settledUsage}</span> : null}
                {reservedBudget ? <span>{reservedBudget}</span> : null}
              </div>
            ) : null}
            {canSetBudget || canSetAllowlist ? (
              <details className="matrix-ap-advanced">
                <summary>Workspace controls</summary>
                <div className="matrix-ap-policy-grid">
                  {canSetBudget ? (
                    <>
                      <label className="matrix-ap-field">
                        <span>Monthly budget</span>
                        <span className="matrix-ap-money-input">
                          <i aria-hidden="true">$</i>
                          <input
                            aria-label="Monthly budget in USD"
                            inputMode="decimal"
                            value={budgetUsd}
                            onChange={(event) => setBudgetUsd(event.target.value)}
                            disabled={disabled}
                            placeholder="No limit"
                          />
                        </span>
                      </label>
                      <button
                        type="button"
                        className="matrix-ap-button"
                        disabled={disabled}
                        onClick={saveBudget}
                      >
                        Save budget
                      </button>
                    </>
                  ) : null}
                  {canSetAllowlist ? (
                    <fieldset
                      className="matrix-ap-allowlist"
                      disabled={disabled}
                    >
                      <legend>Models available through Matrix</legend>
                      {provider?.models
                        .filter((model) => source.eligibleModelIds.includes(model.id))
                        .map((model) => {
                          const checked = policy.allowedModelIds.includes(model.id);
                          return (
                            <label key={model.id}>
                              <Checkbox
                                tone="studio"
                                checked={checked}
                                aria-label={`Allow ${model.displayName}`}
                                onCheckedChange={() =>
                                  onMutate({
                                    type: "set_gateway_allowlist",
                                    allowedModelIds: checked
                                      ? policy.allowedModelIds.filter(
                                          (id) => id !== model.id,
                                        )
                                      : [...policy.allowedModelIds, model.id],
                                  })
                                }
                              />
                              <span>{model.displayName}</span>
                            </label>
                          );
                        })}
                    </fieldset>
                  ) : null}
                </div>
              </details>
            ) : null}
          </>
        ) : null}
      </div>

      </GatewayDetails>
      {creditDialogOpen ? (
        <div className="matrix-ap-dialog-backdrop" role="presentation">
          <section
            ref={creditDialog}
            className="matrix-ap-dialog matrix-ap-credit-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="matrix-ap-credit-title"
          >
            <header className="matrix-ap-dialog-head matrix-ap-credit-head">
              <div>
                <span className="matrix-ap-eyebrow">Matrix AI</span>
                <h3 id="matrix-ap-credit-title">Add Matrix AI credit</h3>
                <p className="matrix-ap-dialog-copy">
                  {checkoutAvailable ? "Credit is added to this computer after Stripe confirms payment. It does not expire." : "Add credit to your Matrix AI balance."}
                </p>
              </div>
              <button type="button" className="matrix-ap-icon-button" aria-label="Close" disabled={creditBusy} onClick={closeCreditDialog}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
              </button>
            </header>
            <div className="matrix-ap-credit-content">
            {checkoutAvailable ? <fieldset
              className="matrix-ap-credit-packages"
              disabled={creditBusy || disabled || !checkoutAvailable}
            >
              <legend>Choose an amount</legend>
              {([5, 10, 25] as const).map((amount) => {
                const id = `usd_${amount}` as const;
                return (
                  <label
                    key={id}
                    data-selected={creditPackage === id ? "true" : undefined}
                  >
                    <input
                      type="radio"
                      disabled={creditBusy || disabled || !checkoutAvailable}
                      name="matrix-ai-credit-package"
                      value={id}
                      checked={creditPackage === id}
                      onChange={() => setCreditPackage(id)}
                      aria-label={`$${amount} credit`}
                    />
                    <strong>${amount}</strong>
                    <span>AI credit</span>
                  </label>
                );
              })}
            </fieldset> : null}
            {!checkoutAvailable ? (
              <div className="matrix-ap-credit-unavailable" role="status">
                <p>{checkoutUnavailable.message}</p>
              </div>
            ) : null}
            {creditError ? (
              <p className="matrix-ap-credit-error" role="alert">
                {creditError}
              </p>
            ) : null}
            </div>
            <footer className="matrix-ap-dialog-actions matrix-ap-credit-actions">
              {!checkoutAvailable && checkoutUnavailable.refreshable ? <button type="button" className="matrix-ap-button" disabled={disabled} onClick={onRefresh}>Check again</button> : null}
              <button
                type="button"
                className="matrix-ap-button"
                disabled={creditBusy}
                onClick={closeCreditDialog}
              >
                Cancel
              </button>
              {checkoutAvailable ? <button
                type="button"
                className="matrix-ap-button matrix-ap-button-primary"
                disabled={creditBusy || disabled || !checkoutAvailable}
                onClick={() => {
                  void submitCredit();
                }}
              >
                {creditBusy ? "Opening checkout…" : "Continue to checkout"}
              </button> : null}
            </footer>
          </section>
        </div>
      ) : null}
    </section>
  );
}
