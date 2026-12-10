import type { StudioAccountTarget } from "./studio-account-target.js";
import {BotUseAuthorizationPanel} from "./BotUseAuthorizationPanel.js";
import { StudioAddAccount } from "./StudioAddAccount.js";
import { StudioDiscoveryPreview } from "./StudioRoutesTable.js";
import { Button } from "../Button.js";
import type { ProviderWorkflowUICapability } from "./types.js";
import { HarnessWorkflowPanel } from "./HarnessWorkflowPanel.js";
import { ReadOnlyNotice } from "./ReadOnlyNotice.js";
import { ProviderWorkflowClientError } from "./provider-workflow-client.js";
import { hasConfiguredConnection, hasStaleHermesConnection, resolveHarnessConnection, isNativeAccountSource } from "./harness-connection.js";
import { updateWorkflowRowStatus } from "./workflow-row-status.js";
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, Users } from "lucide-react";
import { isKeylessNativeHarnessRoute, type ProviderSettingsSnapshot, type SpeechCapabilitiesResponse } from "@matrix-os/contracts";
import { isUndiscoveredFreeOpenCode } from "./studio-route-presentation.js";
import type { PoolHarness } from "@matrix-os/contracts/ai-accounts";
import { RetainedHarnessAction } from "./RetainedHarnessAction.js";
import { AccountsPanel } from "./AccountsPanel.js";
import { AccountLifecycleActions } from "./AccountLifecycleActions.js";
import { CodexAccountActions } from "./CodexAccountActions.js";
import { AddHarnessDialog } from "./AddHarnessDialog.js";
import { GatewayPanel } from "./GatewayPanel.js";
import { CheckedAt } from "./CheckedAt.js";
import { YourSubscriptions } from "./YourSubscriptions.js";
import { isCodexExistingAccountOption, isCodexNativeLoginOption, managedConnectionCapability } from "./managed-connection-capability.js";
import { UsageHistoryDialog } from "./UsageHistoryDialog.js";
import { useHarnessEnablement } from "./use-harness-enablement.js";
import { ConnectedAccountCard } from "./ConnectedAccountCard.js";
import { CatalogSetupPanel } from "./CatalogSetupPanel.js";
import { ConnectionFallback } from "./ConnectionFallback.js";
import { useGatewaySelection } from "./use-gateway-selection.js";
import { HarnessEditor } from "./HarnessEditor.js";
import { ProviderPoolObservations } from "../ai-accounts/provider-observations.js";
import { AccountPoolNavigationContext, AccountPoolTargetContext } from "../ai-accounts/account-pool-navigation.js";
import { AccountAddContext, AccountSignInContext } from "../ai-accounts/AccountsOverview.js";
import { HarnessRail } from "./HarnessRail.js";
import { ConnectionChoices } from "./ConnectionChoices.js";
import { settingsErrorPresentation } from "./settings-error-presentation.js";
import type { AgentsProvidersViewProps, ProviderSettingsMutationIntent } from "./types.js";
import { selectedHarness } from "./utils.js";
import {legacyClaudeNativeConnection} from "./legacy-claude-connection.js";
import {useNativeObservationClock} from "./use-native-observation-clock.js";
import { useInSettingsFrame, useSettingsSubpage } from "../settings/subpage.js";

export type { AgentsProvidersViewProps, ProviderSettingsMutationIntent } from "./types.js";

type SupportedAction = ProviderSettingsMutationIntent["type"] | "add_credit" | "submit_api_key";

function supportedActions(snapshot: ProviderSettingsSnapshot): readonly SupportedAction[] {
  return (snapshot as ProviderSettingsSnapshot & { supportedActions?: readonly SupportedAction[] }).supportedActions ?? [];
}

export function AgentsProvidersView(props: AgentsProvidersViewProps) {
  if (props.discoveryPending) return <StudioDiscoveryPreview snapshot={props.snapshot} />;
  return <VerifiedAgentsProvidersView {...props} />;
}

function VerifiedAgentsProvidersView({
  snapshot,
  studioRoutes = false,
  studioDefaults,
  studioComputer,
  studioAccounts,
  capabilityRefreshRevision,
  selectedHarnessId,
  connectionAttempt = null,
  busy = false,
  error = null,
  onSelectHarness,
  onRefresh,
  onRefreshForConnection,
  onMutate,
  onOpenTerminal,
  onOpenBrowser,
  onAddCredit,
  onSetupHarness,
  onTerminalSignIn,
  workflowClient,
  localChatgptClient,
  onLocalChatgptChanged,
  matrixAnthropicClient,
  onOpenAuthorizationUrl,
  onLoadUsageHistory,
  speechClient,
  onSetHarnessPath,
  onHarnessesOpen,
}: AgentsProvidersViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const poolRequest = useContext(AccountPoolNavigationContext);
  const [poolRequestDenied, setPoolRequestDenied] = useState(false);
  const [accountNavigation, setAccountNavigation] = useState<{ target?: HTMLElement; pool?: PoolHarness; revision?: number } | null>(null);
  const hasStudioAccounts = studioRoutes && Boolean(studioAccounts);
  const accountPage = hasStudioAccounts && accountNavigation !== null;
  const [creditOpen, setCreditOpen] = useState(false);
  const focusAccount = (target: HTMLElement) => {
    setCreditOpen(true);
    setAccountNavigation({ target });
  };
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const accountsButton = useRef<HTMLButtonElement>(null);
  // The control that opened the account pool gets focus back when it closes.
  const accountReturn = useRef<"accounts" | "add">("add");
  const accountsBack = useRef<HTMLButtonElement>(null);
  const restoreAccountFocus = useRef(false);
  const closeAccounts = () => {
    restoreAccountFocus.current = true;
    setAccountNavigation(null);
  };
  // Figma 93.7 'All harnesses' (t14m): a sub-view like Accounts; focus moves to its back link and returns to the opener.
  const [harnessesPage, setHarnessesPage] = useState(false);
  // Figma 93.7 'Settings / Harnesses': inside the Settings frame the breadcrumb names this sub-view and leads back.
  const inFrame = useInSettingsFrame();
  useSettingsSubpage(harnessesPage ? { label: "Harnesses", onBack: () => setHarnessesPage(false) } : null);
  const harnessesButton = useRef<HTMLButtonElement>(null);
  const harnessesBack = useRef<HTMLButtonElement>(null);
  const harnessesOpened = useRef(false);
  const [harnessPathFailed, setHarnessPathFailed] = useState(false);
  const setHarnessPath = onSetHarnessPath && snapshot.harnessDiscovery?.canSetPath && snapshot.access.mode !== "read_only"
    ? (id: string, path: string) => {
        setHarnessPathFailed(false);
        void onSetHarnessPath(id, path).then((saved) => setHarnessPathFailed(!saved));
      }
    : undefined;
  useEffect(() => {
    // The host turns harness discovery (CLI probes) on only while All harnesses is open (lead #24e).
    if (harnessesPage) { harnessesOpened.current = true; harnessesBack.current?.focus(); onHarnessesOpen?.(true); return; }
    if (harnessesOpened.current) { harnessesOpened.current = false; harnessesButton.current?.focus(); onHarnessesOpen?.(false); }
    // react-doctor-disable-next-line react-hooks/exhaustive-deps -- fires on the page toggle only; the host callback may change identity every render.
  }, [harnessesPage]);
  useEffect(() => {
    if (!accountNavigation) {
      if (restoreAccountFocus.current) (accountReturn.current === "accounts" ? accountsButton : accountTrigger).current?.focus();
      restoreAccountFocus.current = false;
      return;
    }
    const target = accountNavigation.target;
    if (target?.isConnected && !target.matches(":disabled")) {
      const disclosure = target.closest("details");
      if (disclosure) disclosure.open = true;
      target.focus();
    } else if (!accountNavigation.pool) {
      accountsBack.current?.focus();
    }
  }, [accountNavigation]);
  const [chatgptAction, setChatgptAction] = useState<StudioAccountTarget | null>(null);
  const [anthropicAction, setAnthropicAction] = useState<StudioAccountTarget | null>(null);
  const [openaiAction, setOpenaiAction] = useState<StudioAccountTarget | null>(null);
  const capabilityRefreshKey = capabilityRefreshRevision ?? snapshot.refreshedAt;
  const nativeObservationTime = useNativeObservationClock(snapshot.refreshedAt, snapshot.accounts);
  const [localChatgptRefreshRevision, setLocalChatgptRefreshRevision] = useState(0);
  const [subscriptionTarget, setSubscriptionTarget] = useState<string | null>(null);
  const [historyLoader, setHistoryLoader] = useState<AgentsProvidersViewProps["onLoadUsageHistory"]>(undefined);
  const [workflowCapabilities, setWorkflowCapabilities] = useState<ProviderWorkflowUICapability[]>([]);
  const [operationIds, setOperationIds] = useState<Record<string, string>>({});
  const [workflowStatus, setWorkflowStatus] = useState<Record<string, string>>({});
  const [workflowPermission, setWorkflowPermission] = useState<"unknown" | "available" | "forbidden">("unknown");
  const [stateClient, setStateClient] = useState(workflowClient);
  const [speechPreviewQuota, setSpeechPreviewQuota] = useState<SpeechCapabilitiesResponse["previewQuota"]>();
  const [speechRefreshRevision, setSpeechRefreshRevision] = useState(0);
  useEffect(() => {
    if (!speechClient) return;
    const controller = new AbortController();
    setSpeechPreviewQuota(undefined);
    void speechClient.capabilities(controller.signal).then((capabilities) => {
      if (!controller.signal.aborted) setSpeechPreviewQuota(capabilities.previewQuota);
    }).catch((caught: unknown) => {
      if (!controller.signal.aborted) {
        console.warn("[provider-settings] Speech capabilities unavailable:", caught instanceof Error ? caught.name : typeof caught);
        setSpeechPreviewQuota(undefined);
      }
    });
    return () => controller.abort();
  }, [speechClient, speechRefreshRevision]);
  const includeTerminalSignIn = Boolean(onTerminalSignIn);
  useEffect(() => {
    if (!workflowClient) return;
    const controller = new AbortController();
    void workflowClient.capabilities(controller.signal, includeTerminalSignIn).then(value => {
      if (!controller.signal.aborted) {setWorkflowCapabilities(value.map(managedConnectionCapability)); setWorkflowPermission("available");}
    }).catch(caught => {
      if (controller.signal.aborted) return;
      console.warn("[provider-settings] Workflow capabilities unavailable:", caught instanceof Error ? caught.name : typeof caught);
      // A transient read failure leaves this computer's last confirmed capabilities intact.
      // Removing them would unmount the panel and abort its foreground sign-in.
      if (caught instanceof ProviderWorkflowClientError && caught.reason === "unavailable") return;
      setWorkflowCapabilities([]);
      setWorkflowPermission(caught instanceof ProviderWorkflowClientError && caught.reason === "forbidden" ? "forbidden" : "unknown");
    });
    return () => controller.abort();
  }, [workflowClient, capabilityRefreshKey, includeTerminalSignIn]);
  const rememberOperation = (id: string, operation: string | null) => setOperationIds(current => {
    const next = { ...current };
    if (operation === null) delete next[id];
    else if (id in next || Object.keys(next).length < 32) next[id] = operation;
    return next;
  });
  const [addOpen, setAddOpen] = useState(false);
  const [connectRequests, setConnectRequests] = useState<Record<string, number>>({});
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);
  const [expandedRowKind, setExpandedRowKind] = useState<ProviderWorkflowUICapability["harness"] | null>(null);
  if (stateClient !== workflowClient) {
    setStateClient(workflowClient); setWorkflowCapabilities([]); setOperationIds({}); setWorkflowStatus({}); setHistoryLoader(undefined); setConnectRequests({}); setExpandedRowId(null); setExpandedRowKind(null); setWorkflowPermission("unknown"); setSubscriptionTarget(null);
  }
  const inventoryHarnesses = workflowCapabilities.filter(
    (item) =>
      !snapshot.harnesses.some((harness) => harness.harness === item.harness),
  );
  // An install/refresh can replace a catalog row with a workflow or saved ID.
  // Keep the user's disclosure open for that agent rather than collapsing the page.
  const rowIdentities = [
    ...snapshot.harnesses.map(item => ({ id: item.id, harness: item.harness })),
    ...inventoryHarnesses.map(item => ({ id: item.harnessInstanceId, harness: item.harness })),
    ...(snapshot.harnessCatalog ?? []).filter(item => !snapshot.harnesses.some(row => row.harness === item.harness) && !inventoryHarnesses.some(row => row.harness === item.harness)).map(item => ({ id: `catalog:${item.harness}`, harness: item.harness })),
  ];
  const requestConnect = async (id: string): Promise<boolean> => {
    // Keep current rows' counters intact: resetting them can reopen a live chooser.
    // Removed IDs must not exhaust admission after an install/catalog refresh.
    const currentIds = rowIdentities.map(item => item.id);
    if (!currentIds.includes(id)) return false;
    const retained = Object.fromEntries(Object.entries(connectRequests).filter(([key]) => currentIds.includes(key)));
    if (!(id in retained) && Object.keys(retained).length >= 32) return false;
    setConnectRequests({ ...retained, [id]: (retained[id] ?? 0) + 1 });
    return true;
  };
  const resolvedExpandedId = expandedRowId === null ? null
    : rowIdentities.some(item => item.id === expandedRowId) ? expandedRowId
    : rowIdentities.find(item => item.harness === expandedRowKind)?.id ?? null;
  useEffect(() => {
    if (!subscriptionTarget || resolvedExpandedId !== subscriptionTarget) return;
    const trigger = root.current?.ownerDocument.getElementById(`matrix-ap-details-${subscriptionTarget}-trigger`);
    if (trigger && root.current?.contains(trigger)) {
      const panel = root.current.ownerDocument.getElementById(`matrix-ap-details-${subscriptionTarget}`);
      const action = studioRoutes && panel?.querySelector<HTMLElement>("[data-studio-connection-action]:not(:disabled)");
      if (action) {
        const disclosure = action.closest("details");
        if (disclosure) disclosure.open = true;
      }
      const target = action || trigger;
      target.scrollIntoView?.({block: "nearest"});
      target.focus({preventScroll: true});
    }
    setSubscriptionTarget(null);
  }, [subscriptionTarget, resolvedExpandedId, studioRoutes]);

  const harness = selectedHarness(snapshot, selectedHarnessId);
  const actions = supportedActions(snapshot);
  const supports = (action: SupportedAction) => actions.includes(action);
  const readOnly = snapshot.access.mode === "read_only";
  const canOpenPool = !readOnly && workflowPermission !== "forbidden";
  useEffect(() => {
    if (!poolRequest || !hasStudioAccounts) return;
    setPoolRequestDenied(!canOpenPool);
    if (canOpenPool) {
      accountReturn.current = "accounts";
      setAccountNavigation(current => ({ pool: poolRequest.pool, revision: (current?.revision ?? 0) + 1 }));
    }
    poolRequest.consume();
  }, [poolRequest, hasStudioAccounts, canOpenPool]);
  const selectedId = harness?.id ?? null;
  const configurationHarnessKinds = snapshot.configurationHarnessKinds ?? [];
  const { gatewayPending, gatewayError, genericConfiguration, gatewaySource, gatewayProvider, gatewayModel,
    gatewaySelected, compatibleGatewayAgents, useGateway } = useGatewaySelection({snapshot, harness,
      selectedId, disabled: busy || readOnly, supports, onMutate});
  const enablement = useHarnessEnablement({ snapshot, refresh: onRefreshForConnection, mutate: onMutate, scope: workflowClient });
  const visibleError = error ?? enablement.error;
  const refreshSettings = () => {
    enablement.clearError();
    setLocalChatgptRefreshRevision(value => value + 1);
    setSpeechRefreshRevision(value => value + 1);
    onRefresh();
  };
  const mutationsDisabled = busy || readOnly || gatewayPending || enablement.pending;
  const errorPresentation = settingsErrorPresentation(gatewayError ? null : visibleError);

  const openHarness = (id: string, kind: ProviderWorkflowUICapability["harness"]) => {
    setAccountNavigation(null);
    setExpandedRowId(id);
    setExpandedRowKind(kind);
    setSubscriptionTarget(id);
    if (snapshot.harnesses.some(item => item.id === id)) onSelectHarness(id);
  };

  const gatewayPanel = (
    <GatewayPanel
      key={gatewaySource?.id ?? "matrix-ai-unconfigured"}
      source={gatewaySource} policy={snapshot.gatewayPolicy} provider={gatewayProvider}
      modelInventory={snapshot.matrixModelInventory}
      speechPreviewQuota={speechClient ? speechPreviewQuota : undefined}
      onUsageHistory={onLoadUsageHistory ? () => setHistoryLoader(() => onLoadUsageHistory) : undefined}
      disabled={mutationsDisabled} refreshDisabled={busy || gatewayPending || enablement.pending} canSetBudget={supports("set_gateway_budget")}
      canSetAllowlist={supports("set_gateway_allowlist")} canAddCredit={supports("add_credit")}
      canSetUpstream={supports("set_gateway_upstream")} upstreamPreference={snapshot.upstreamPreference}
      onMutate={onMutate} onAddCredit={onAddCredit} onRefresh={refreshSettings}
      selectedAgentName={harness?.displayName ?? null}
      selectedAgentEnabled={harness?.enabled ?? false}
      selectedModelName={gatewayModel?.displayName ?? null}
      isSelected={gatewaySelected}
      savedRouteUnavailable={gatewaySource !== null && harness?.accessSourceId === gatewaySource.id && !gatewaySelected}
      compatibleAgents={compatibleGatewayAgents}
      onChooseAgent={(id) => { setAccountNavigation(null); setExpandedRowId(id); setExpandedRowKind(snapshot.harnesses.find(item => item.id === id)?.harness ?? null); onSelectHarness(id); }}
      onUseGateway={useGateway}
      creditDisclosure={{ open: creditOpen, onOpenChange: setCreditOpen }}
      studioControls={studioRoutes ? <div className="matrix-ap-refresh">
        <CheckedAt key={snapshot.refreshedAt} value={snapshot.refreshedAt} />
        <Button tone="studio" variant="secondary" size="sm" onClick={refreshSettings} disabled={busy}>Refresh provider status</Button>
        {supports("add_harness") && configurationHarnessKinds.length > 0 && <Button tone="studio" variant="secondary" size="sm" onClick={() => setAddOpen(true)} disabled={mutationsDisabled}>Add agent</Button>}
      </div> : undefined}
      subscriptions={<YourSubscriptions accountRefs={studioRoutes ? {chatgpt: setChatgptAction, anthropic: setAnthropicAction, openai: setOpenaiAction} : undefined} snapshot={snapshot} capabilities={workflowCapabilities} client={workflowClient}
        localChatgptClient={localChatgptClient} localChatgptRefreshRevision={localChatgptRefreshRevision} onLocalChatgptChanged={onLocalChatgptChanged}
        matrixAnthropicClient={matrixAnthropicClient}
        operationIds={operationIds} workflowStatus={workflowStatus} forbidden={workflowPermission === "forbidden"}
        disabled={busy || gatewayPending || enablement.pending} onRefresh={refreshSettings}
        onOpen={openHarness} />}
    />
  );
  return (
    <div ref={root} className="matrix-agents-providers" data-studio-routes={studioRoutes || undefined} aria-busy={busy || gatewayPending ? "true" : undefined}>
      {!studioRoutes && <header className="matrix-ap-page-head">
        <div>
          <span className="matrix-ap-eyebrow">Settings</span>
          <h1>Agents &amp; providers</h1>
          <p>Connect an agent, choose a model, and start a chat.</p>
        </div>
        <div className="matrix-ap-refresh">
          <CheckedAt key={snapshot.refreshedAt} value={snapshot.refreshedAt} />
          {supports("add_harness") && configurationHarnessKinds.length > 0 ? (
            <button type="button" className="matrix-ap-icon-button" aria-label="Add agent" title="Add agent" onClick={() => setAddOpen(true)} disabled={mutationsDisabled}>+</button>
          ) : null}
          <button type="button" className="matrix-ap-icon-button" aria-label="Refresh provider status" title="Check again" onClick={refreshSettings} disabled={busy}>↻</button>
        </div>
      </header>}

      {snapshot.access.mode === "read_only" ? <ReadOnlyNotice access={snapshot.access} /> : null}
      {poolRequestDenied && !canOpenPool && <div className="matrix-ap-notice" data-tone="neutral" role="status">
        Account pool changes are unavailable on this computer.
      </div>}
      {visibleError || gatewayError ? (
        <div className="matrix-ap-notice" data-tone="danger" role="alert">
          <strong>{errorPresentation.title}</strong>
          <span>{errorPresentation.message}</span>
        </div>
      ) : null}

      {historyLoader && historyLoader === onLoadUsageHistory ? <UsageHistoryDialog load={historyLoader} onClose={() => setHistoryLoader(undefined)} /> : null}
      <div className="matrix-ap-workspace">
        {!studioRoutes && gatewayPanel}
        <div hidden={accountPage} style={accountPage ? undefined : { display: "contents" }} onKeyDown={harnessesPage ? (event) => {
          const layer = event.target instanceof Element
            ? event.target.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]') : null;
          if (event.key === "Escape" && !event.defaultPrevented && !layer) {
            event.preventDefault();
            event.stopPropagation();
            setHarnessesPage(false);
          }
        } : undefined}>
        {/* Its own row, so the workspace grid doesn't stretch the back link to full width (QA 64d1d1defe). */}
        {harnessesPage && !inFrame ? <div className="matrix-ap-subview-head">
          <Button ref={harnessesBack} tone="studio" size="sm" variant="ghost" className="matrix-ap-accounts-back" aria-label="Back to agents and providers"
            onClick={() => setHarnessesPage(false)}><ArrowLeft size={14} aria-hidden />Agents &amp; providers</Button>
        </div> : null}
        {harnessesPage && harnessPathFailed ? <div className="matrix-ap-notice" data-tone="danger" role="alert">Couldn't set the path. Try again.</div> : null}
        <HarnessRail
          studioSnapshot={studioRoutes ? snapshot : undefined}
          catalogView={harnessesPage} onCatalogRefresh={refreshSettings} catalogRefreshing={busy} onCatalogSetPath={setHarnessPath}
          studioActions={studioRoutes && !readOnly ? <div className="matrix-ap-routes-actions">
            <Button ref={harnessesButton} tone="studio" size="sm" variant="ghost" onClick={() => setHarnessesPage(true)}>All harnesses</Button>
            {studioAccounts ? <Button ref={accountsButton} tone="studio" size="sm" variant="ghost" disabled={workflowPermission === "forbidden"}
              onClick={() => { accountReturn.current = "accounts"; setAccountNavigation({}); }}><Users size={12} aria-hidden />Accounts</Button> : null}
            <StudioAddAccount
            capabilities={workflowCapabilities.filter(item => rowIdentities.some(row => row.id === item.harnessInstanceId))}
            client={workflowPermission === "available" ? workflowClient : undefined} disabled={mutationsDisabled || workflowPermission === "forbidden"}
            personal={[chatgptAction, anthropicAction, openaiAction]} harnesses={snapshot.harnesses} accounts={snapshot.accounts}
            legacyLogin={supports("start_login")} open={openHarness}
            triggerRef={accountTrigger} onFocusAccount={target => { accountReturn.current = "add"; focusAccount(target); }}
            onAccounts={studioAccounts ? () => { accountReturn.current = "add"; setAccountNavigation({}); } : undefined} />
          </div> : null}
          harnesses={snapshot.harnesses}
          inventory={inventoryHarnesses}
          catalog={(snapshot.harnessCatalog ?? []).filter((entry) => !snapshot.harnesses.some((item) => item.harness === entry.harness) && !inventoryHarnesses.some((item) => item.harness === entry.harness))}
          renderCatalog={(entry) => <CatalogSetupPanel entry={entry} disabled={mutationsDisabled} onSetupHarness={onSetupHarness} onRefresh={refreshSettings} />}
          renderInventory={(item) =>
            workflowClient ? (
              <HarnessWorkflowPanel
                harness={{
                  id: item.harnessInstanceId,
                  harness: item.harness,
                  displayName: item.displayName,
                  installState: item.installState,
                  authState: "unknown",
                }}
                capability={item}
                operationId={
                  operationIds[item.harnessInstanceId] ??
                  item.activeOperationId ??
                  null
                }
                onOperationId={(id) =>
                  rememberOperation(item.harnessInstanceId, id)
                }
                client={workflowClient}
                disabled={mutationsDisabled}
                onSetupHarness={onSetupHarness}
                onRefresh={refreshSettings}
                onOpenTerminal={onOpenTerminal}
                onOpenAuthorizationUrl={onOpenAuthorizationUrl}
                onStateChange={(status) =>
                  setWorkflowStatus(current => updateWorkflowRowStatus(current, item.harnessInstanceId, status))
                }
              />
            ) : null
          }
          sources={snapshot.accessSources}
          accounts={snapshot.accounts}
          nativeObservationTime={nativeObservationTime}
          statusOverride={workflowStatus}
          selectedId={resolvedExpandedId}
          disabled={mutationsDisabled}
          canEnable={(item) =>
            configurationHarnessKinds.includes(item.harness) &&
            supports("set_harness_enabled")
          }
          canRefreshEnable={onRefreshForConnection !== undefined}
          onEnable={(item) => { void enablement.enable(item); }}
          onSelect={(id) => {
            setExpandedRowId(resolvedExpandedId === id ? null : id);
            setExpandedRowKind(resolvedExpandedId === id ? null : rowIdentities.find(item => item.id === id)?.harness ?? null);
            if (snapshot.harnesses.some((item) => item.id === id)) {
              onSelectHarness(id);
            }
          }}
          renderDetails={(harness) => {
            const capability = workflowCapabilities.find(
              (item) => item.harnessInstanceId === harness.id,
            );
            const guided = Boolean(workflowClient && capability);
            const terminalSignInAvailable = Boolean(onTerminalSignIn && harness.harness === "opencode" && capability?.terminalSignIn);
            const canConnectInSettings = capability && (terminalSignInAvailable || capability.loginMethods.some(method => method !== "terminal") || capability.apiKeyProviders.length > 0);
            const { account: selectedAccount, source } = resolveHarnessConnection(harness, snapshot.accounts, snapshot.accessSources);
            const legacyNative = legacyClaudeNativeConnection(harness, snapshot.accounts, snapshot.accessSources, nativeObservationTime.now, nativeObservationTime.observedAt);
            const nativeSource = (harness.harness !== "claude" && harness.harness !== "codex") || isNativeAccountSource(harness.harness, source, selectedAccount);
            const nativeCodexReconnect = harness.harness === "codex" && source?.fundingKind === "owner_account";
            const allowedSavedConnection = nativeSource && (!nativeCodexReconnect || guided && Boolean(workflowClient?.startConnection) && capability?.connectionOptions?.some(isCodexNativeLoginOption));
            const connectSaved = async () => {
              if (nativeCodexReconnect) { await requestConnect(harness.id); return; }
              await enablement.connectSaved(harness);
            };
            const connected = nativeSource && (hasConfiguredConnection(harness, source) || hasStaleHermesConnection(harness, source));
            // Off, on OpenCode's free route, with its source unlisted while off (ENG-787): Turn on, and the connection
            // choices only once that fails (lead #14d).
            const undiscoveredFree = isUndiscoveredFreeOpenCode(harness, source);
            const showChoices = !undiscoveredFree || Boolean(enablement.error);
            const savedNativeAccount = nativeSource && harness.harness === "codex" && selectedAccount?.authState === "authenticated" && !connected;
            const canUseExistingCodexAccount = nativeCodexReconnect && capability?.connectionOptions?.some(isCodexExistingAccountOption);
            const catalog = snapshot.harnessCatalog?.find(item => item.harness === harness.harness);
            // Codex account actions own "Check again" in their single action row.
            const codexActionsOwnRefresh = guided && harness.harness === "codex" && nativeSource && selectedAccount?.authState === "authenticated";
            const connectionCard = (action?: ReactNode) => <ConnectedAccountCard harness={harness} account={legacyNative?.account ?? selectedAccount} source={legacyNative?.source ?? source} action={action} showRefresh={!codexActionsOwnRefresh} disabled={mutationsDisabled} onRefresh={refreshSettings} />;
            return (
              <>
                {workflowClient?.botConnections && harness.harness === "claude" ? <BotUseAuthorizationPanel key={`${harness.id}:bot-use`} client={workflowClient.botConnections} refreshKey={String(capabilityRefreshKey)} harness={harness.harness} disabled={mutationsDisabled || workflowPermission === "forbidden"} /> : null}
                {savedNativeAccount ? <ConnectedAccountCard harness={harness} account={selectedAccount} source={source} saved
                  savedReason={canUseExistingCodexAccount ? "existing_codex"
                    : harness.authState === "expired" || (source && ["auth_required", "expired"].includes(source.readiness.state)) ? "sign_in" : "off"} showRefresh={!codexActionsOwnRefresh} disabled={mutationsDisabled} onRefresh={refreshSettings} /> : null}
                {!guided && showChoices ? <ConnectionChoices
                  snapshot={snapshot}
                  harness={harness}
                  gatewaySource={gatewaySource}
                  gatewaySelected={gatewaySelected}
                  onUseGateway={useGateway}
                  canSetRoute={genericConfiguration && supports("set_route")}
                  disabled={mutationsDisabled}
                  onMutate={onMutate}
                  onRefreshForConnection={onRefreshForConnection}
                  onConnectSettings={canConnectInSettings
                    ? () => requestConnect(harness.id)
                    : undefined}

                /> : null}
                {((studioRoutes && catalog?.available && catalog.setupAction === "open_terminal")
                  || (!guided && harness.installState === "missing" && harness.harness !== "codex" && harness.harness !== "claude")) ? <CatalogSetupPanel
                  entry={catalog ?? { harness: harness.harness as "pi" | "opencode" | "hermes" | "openclaw", displayName: harness.displayName, installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_unavailable" }}
                  disabled={mutationsDisabled} onSetupHarness={onSetupHarness} onRefresh={refreshSettings} /> : null}
                {!guided ? <>{connected || legacyNative || (undiscoveredFree && !enablement.error) ? connectionCard() : <ConnectionFallback harness={harness} source={source} workflowPermission={workflowPermission} disabled={mutationsDisabled} onRefresh={refreshSettings} onSetupHarness={onSetupHarness} />}</> : null}
                {/* Turn on for an undiscovered free route only sends set_harness_enabled: it needs no workflow, so an
                    unreadable capabilities list (Electron on QA Laptop, #14d) doesn't hide it; only forbidden does. */}
                {!guided && allowedSavedConnection && (!workflowClient || workflowPermission === "available" || (undiscoveredFree && workflowPermission !== "forbidden"))
                  && supports("set_harness_enabled") && (harness.configuredEnabled ?? harness.enabled) === false
                  && (hasConfiguredConnection({ ...harness, configuredEnabled: true, enabled: true }, source) || undiscoveredFree) ?
                  <button type="button" className="matrix-ap-button"
                    disabled={mutationsDisabled || workflowPermission === "forbidden" || !onRefreshForConnection}
                    onClick={() => void connectSaved()}>{isKeylessNativeHarnessRoute(harness, source) || undiscoveredFree ? "Turn on" : "Connect saved connection"}</button> : null}
                {!guided && harness.harness !== "codex" && (harness.configuredEnabled ?? harness.enabled) && supports("set_harness_enabled") ?
                  <RetainedHarnessAction scopeKey={`${harness.harness}:${harness.id}:disconnect`} scopeOwner={workflowClient} label={isKeylessNativeHarnessRoute(harness, source) ? "Turn off" : "Disconnect"} appearance={isKeylessNativeHarnessRoute(harness, source) ? "button" : "link"} disabled={mutationsDisabled || workflowPermission === "forbidden"}
                    action={() => onMutate({ type: "set_harness_enabled", harnessInstanceId: harness.id, enabled: false })}
                    onSuccess={refreshSettings} /> : null}
                {!guided && harness.installState === "installed" ? <details className="matrix-ap-advanced"><summary>Advanced configuration</summary>
                  <HarnessEditor snapshot={snapshot} harness={harness} disabled={mutationsDisabled}
                    canUpdate={genericConfiguration && supports("update_harness")} canSetRoute={genericConfiguration && supports("set_route")}
                    canSelectSource={genericConfiguration && supports("select_access_source")} canSelectAccount={genericConfiguration && supports("select_account")}
                    onMutate={onMutate} onRefresh={refreshSettings} />
                  <AccountsPanel harness={harness} accounts={snapshot.accounts.filter(item => harness.accountIds.includes(item.id))}
                    nativeObservationTime={nativeObservationTime}
                    sources={snapshot.accessSources} allHarnesses={snapshot.harnesses} gatewayPolicy={snapshot.gatewayPolicy}
                    upstreamPreference={snapshot.upstreamPreference}
                    attempt={connectionAttempt?.harnessInstanceId === harness.id ? connectionAttempt : null}
                    disabled={mutationsDisabled} canLogin={workflowPermission !== "forbidden" && supports("start_login")} canLogout={supports("logout_account")} canRemove={supports("remove_account")} canReassign={supports("reassign_account")}
                    onMutate={onMutate} onOpenTerminal={onOpenTerminal} onOpenBrowser={onOpenBrowser} onSetupHarness={onSetupHarness} onRefresh={refreshSettings} />
                </details> : null}
                {workflowClient &&
                workflowCapabilities.find(
                  (item) => item.harnessInstanceId === harness.id,
                ) ? (
                  <HarnessWorkflowPanel
                    key={harness.id}
                    connectRequest={connectRequests[harness.id] ?? 0}
                    advancedConfiguration={genericConfiguration ? <>
                      <ConnectionChoices snapshot={snapshot} harness={harness} gatewaySource={gatewaySource}
                        gatewaySelected={gatewaySelected} onUseGateway={useGateway} canSetRoute={supports("set_route")}
                        disabled={mutationsDisabled} onMutate={onMutate} onRefreshForConnection={onRefreshForConnection}
                        onConnectSettings={canConnectInSettings
                          ? () => requestConnect(harness.id) : undefined} />
                      <HarnessEditor snapshot={snapshot} harness={harness} disabled={mutationsDisabled}
                        canUpdate={supports("update_harness")} canSetRoute={supports("set_route")}
                        canSelectSource={supports("select_access_source")} canSelectAccount={supports("select_account")}
                        onMutate={onMutate} onRefresh={refreshSettings} />
                    </> : undefined}
                    renderConnection={connected || legacyNative ? connectionCard : undefined}
                    availableClaudeAccount={Boolean(legacyNative)}
                    renderAccountActions={(operationDisabled) => harness.harness === "codex" ? <CodexAccountActions
                      account={nativeSource ? selectedAccount : undefined} harnessId={harness.id} scopeOwner={workflowClient}
                      disabled={operationDisabled || workflowPermission === "forbidden"}
                      canLogout={supports("logout_account")} canChangeAccount={terminalSignInAvailable || Boolean(capability?.connectionOptions?.some(option => option.availability === "available"
                        && (option.authKind === "api_key" ? workflowClient.submitConnectionKey : workflowClient.startConnection)))}
                      onMutate={onMutate} onRefresh={refreshSettings}/> : <AccountLifecycleActions
                      accounts={snapshot.accounts.filter(item => harness.accountIds.includes(item.id))}
                      snapshot={snapshot} harnessId={harness.id} scopeOwner={workflowClient}
                      disabled={operationDisabled || workflowPermission === "forbidden"}
                      canLogout={supports("logout_account")} canRemove={supports("remove_account")} canReassign={supports("reassign_account")}
                      onMutate={onMutate} onRefresh={refreshSettings} />}
                    onConnectSaved={allowedSavedConnection && supports("set_harness_enabled") && (savedNativeAccount && nativeCodexReconnect || (harness.configuredEnabled ?? harness.enabled) === false && (hasConfiguredConnection({ ...harness, configuredEnabled: true, enabled: true }, source) || undiscoveredFree)) ? connectSaved : undefined}
                    connectSavedDisabled={workflowPermission === "forbidden" || !onRefreshForConnection}
                    source={source}
                    harness={harness}
                    capability={
                      workflowCapabilities.find(
                        (item) => item.harnessInstanceId === harness.id,
                      )!
                    }
                    operationId={
                      operationIds[harness.id] ??
                      capability?.activeOperationId ??
                      null
                    }
                    onOperationId={(id) => rememberOperation(harness.id, id)}
                    client={workflowClient}
                    disabled={mutationsDisabled}
                    onTerminalSignIn={onTerminalSignIn}
                    onSetupHarness={onSetupHarness}
                    onRefresh={refreshSettings}
                    onRefreshAfterLogin={async (receipt) => {
                      if (!onRefreshForConnection) { refreshSettings(); return; }
                      const refreshed = await onRefreshForConnection(receipt);
                      if (!refreshed) throw new Error("connection refresh unavailable");
                    }}
                    onOpenTerminal={onOpenTerminal}
                    onOpenAuthorizationUrl={onOpenAuthorizationUrl}
                    onStateChange={(status) =>
                      setWorkflowStatus(current => updateWorkflowRowStatus(current, harness.id, status))
                    }
                    onDisconnect={
                      harness.harness !== "codex" && supports("set_harness_enabled")
                        ? async () => {
                            return await onMutate({
                              type: "set_harness_enabled",
                              harnessInstanceId: harness.id,
                              enabled: false,
                            });
                          }
                        : undefined
                    }
                  />
                ) : null}

              </>
            );
          }}
        />
        {snapshot.harnesses.length === 0 && inventoryHarnesses.length === 0 && (snapshot.harnessCatalog?.length ?? 0) === 0 ? (
          <div className="matrix-ap-empty-state">
            <strong>No agents found</strong>
            {supports("add_harness") && configurationHarnessKinds.length > 0 && <span>{studioRoutes ? "Open Accounts and credit to add an agent." : "Use + Add agent above to install or connect an agent."}</span>}
          </div>
        ) : null}
        {/* Figma 93.6: the computer's own card, then Defaults (t14m). */}
        {studioRoutes && !harnessesPage && studioComputer}
        {studioRoutes && !readOnly && !harnessesPage && studioDefaults}
        </div>
        {/* Credit controls advertise their existing connection actions while the table is visible. */}
        {studioRoutes && <div onKeyDown={event => {
          const layer = event.target instanceof Element
            ? event.target.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"]') : null;
          if (accountPage && event.key === "Escape" && !event.defaultPrevented &&
              (!layer || layer.contains(accountsBack.current))) {
            event.preventDefault();
            event.stopPropagation();
            closeAccounts();
          }
        }} hidden={Boolean(studioAccounts) && !readOnly && workflowPermission !== "forbidden" && !accountPage}>
          {accountPage && <>
            <Button ref={accountsBack} tone="studio" size="sm" variant="ghost" className="matrix-ap-accounts-back" aria-label="Back to agents and providers" onClick={closeAccounts}><ArrowLeft size={14} aria-hidden />Agents &amp; providers</Button>
            <AccountSignInContext.Provider value={(id, kind) => { setAccountNavigation(null); openHarness(id, kind); }}>
            <AccountAddContext.Provider value={readOnly ? null : <StudioAddAccount inAccounts
              capabilities={workflowCapabilities.filter(item => rowIdentities.some(row => row.id === item.harnessInstanceId))}
              client={workflowPermission === "available" ? workflowClient : undefined} disabled={mutationsDisabled || workflowPermission === "forbidden"}
              personal={[chatgptAction, anthropicAction, openaiAction]} harnesses={snapshot.harnesses} accounts={snapshot.accounts}
              legacyLogin={supports("start_login")} open={(id, kind) => { setAccountNavigation(null); openHarness(id, kind); }}
              onFocusAccount={focusAccount} />}>
              <ProviderPoolObservations snapshot={snapshot}>
                <AccountPoolTargetContext.Provider key={accountNavigation?.revision} value={accountNavigation?.pool}>
                  {studioAccounts}
                </AccountPoolTargetContext.Provider>
              </ProviderPoolObservations>
            </AccountAddContext.Provider>
            </AccountSignInContext.Provider>
          </>}
          {gatewayPanel}
        </div>}
      </div>

      {addOpen && supports("add_harness") ? (
        <AddHarnessDialog snapshot={snapshot} onMutate={onMutate} onClose={() => setAddOpen(false)} onRefresh={refreshSettings} onSetupHarness={onSetupHarness} busy={busy} error={error} />
      ) : null}
    </div>
  );
}
