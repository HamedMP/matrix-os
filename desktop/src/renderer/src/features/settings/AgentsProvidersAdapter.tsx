import { invalidateDesktopProviderCatalog, invalidateDesktopChatgptPlanCatalog } from "../chat/provider-catalog-invalidation";
import { computerCardId, computerCardName, createHarnessHomeClient, isHostedMainComputer, setHarnessPathAndRefresh, ThisComputerCard, type ProviderSettingsMutationIntent } from "@matrix-os/ui";
import { desktopPrivateNetworkClient } from "./sections/PrivateNetworkSection";
import type { ProviderSettingsSnapshot, ProviderWorkflow } from "@matrix-os/contracts";
import {
  AgentsProvidersView,
  createBrowserSpeechClient,
  sessionProviderSettingsSnapshotCache,
  ChatUsagePanel,
  useProviderSettingsController,
} from "@matrix-os/ui";
import "@matrix-os/ui/agents-providers.css";
import { lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ComputerBindingContext, computerBindingKey, useComputerBinding, useComputerClient, type ComputerBinding } from "@matrix-os/ui/computers";
import { createBoundProviderSettingsTransport, createHarnessDiscoveryState, withHarnessDiscovery, type ValidatedSettingsTransport } from "@matrix-os/ui/provider-settings-transport";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useStudioTarget } from "../studio/studio-actions";
import { Button } from "../../design/primitives";
import { useUi } from "../../stores/ui";
import RuntimeComputerMenu from "../runtime/RuntimeComputerMenu";
import { DesktopComputerBindingProvider } from "./DesktopComputerBindingProvider";
import { CreditDiagnosticDisclosure } from "./CreditDiagnosticDisclosure";
import { createDesktopProviderWorkflowClient, createDesktopMatrixAnthropicClient, loadDesktopAiCreditHistory, openDesktopProviderWorkflowAuthorization } from "./provider-workflow-transport";
import { createDesktopChatgptPlanClient } from "./local-chatgpt-plan-client";
import { createDesktopChatUsageClient } from "./chat-usage-transport";
import {
  createDesktopProviderSettingsTransport,
  desktopProviderIdentityKey,
  openAiCreditCheckout,
  openDesktopProviderAgentSetup,
  openExistingProviderTerminalSession,
  openProviderAuthorizationPath,
} from "./provider-settings-desktop-adapter";

const ACTION_ERROR = "Provider action is unavailable. Refresh and try again.";

function usesConnectedComputer(selection: string, runtimeSlot: string) {
  return selection === "all" || selection === `computer:${runtimeSlot}`;
}

function ProviderSettingsUnavailable({
  signedOut,
  failed = false,
  onRetry,
}: {
  signedOut: boolean;
  failed?: boolean;
  onRetry?: () => void;
}) {
  return (
    <div className="matrix-agents-providers">
      <header className="matrix-ap-page-head">
        <div>
          <span className="matrix-ap-eyebrow">Settings</span>
          <h1>Agents &amp; providers</h1>
          <p>Choose which harness runs a task, which model it uses, and who funds the route.</p>
        </div>
      </header>
      <div className="matrix-ap-empty-state" role="status">
        <strong>
          {signedOut
            ? "Sign in to manage providers"
            : failed ? "Provider settings are unavailable" : "Loading provider settings"}
        </strong>
        <span>
          {signedOut
            ? "Provider settings are scoped to your Matrix account and selected computer."
            : failed
              ? "The settings response could not be loaded safely. Refresh and try again."
              : "Checking this computer’s agents, accounts, and model routes…"}
        </span>
        {failed && onRetry ? (
          <button
            type="button"
            className="matrix-ap-button matrix-ap-button-primary"
            aria-label="Retry provider settings"
            onClick={onRetry}
          >
            Retry
          </button>
        ) : null}
      </div>
    </div>
  );
}

const DesktopChatDefaults = lazy(() => import("./DesktopChatDefaults"));

function ConnectedAgentsProvidersAdapter({
  binding,
  boundClient,
  api,
  authGeneration,
  studioRoutes,
  studioAccounts,
  identityKey,
  platformHost,
  runtimeSlot,
  selection,
  automaticCreditRefreshEnabled,
}: {
  binding?: ComputerBinding;
  boundClient?: ValidatedSettingsTransport;
  api: ApiClient;
  authGeneration: number;
  studioRoutes?: boolean;
  studioAccounts?: React.ReactNode;
  identityKey: string;
  platformHost: string;
  runtimeSlot: string;
  /** The computer this page manages (#14d): a dependency, so a change rebuilds the scoped clients and re-reads capabilities. */
  selection: string;
  automaticCreditRefreshEnabled: boolean;
}) {
  const runtimeApi = useMemo(() => api.forRuntime(runtimeSlot), [api, runtimeSlot]);
  const privateNetwork = useMemo(() => desktopPrivateNetworkClient(runtimeApi), [runtimeApi]);
  const harnessHome = useMemo(() => (binding ? createHarnessHomeClient(binding) : null), [binding]);
  // Lead #14d: the card names the computer shown (inventory label), never 'This computer' for a remote one.
  const runtimeLabel = useRuntimeComputers((state) => state.computers.find((computer) => computer.runtimeSlot === runtimeSlot)?.label ?? null);
  // Lead #24e: harness discovery (CLI probes) only while All harnesses is open.
  const [harnessDiscovery] = useState(createHarnessDiscoveryState);
  const transport = useMemo(() => withHarnessDiscovery(
    boundClient ?? createDesktopProviderSettingsTransport(runtimeApi), harnessDiscovery.isOpen,
  ), [boundClient, runtimeApi, harnessDiscovery]);
  const speechClient = useMemo(() => createBrowserSpeechClient({ baseUrl: platformHost, runtimeSlot }), [platformHost, runtimeSlot]);
  const onCatalogChanged = useCallback((intent?: ProviderSettingsMutationIntent, snapshot?: ProviderSettingsSnapshot, receipt?: ProviderWorkflow) => {
    invalidateDesktopProviderCatalog(identityKey, intent, snapshot, receipt);
  }, [identityKey]);
  const controller = useProviderSettingsController({ identityKey: binding ? computerBindingKey(binding) : identityKey,
    progressiveDiscovery: studioRoutes === true, transport, onCatalogChanged, snapshotCache: sessionProviderSettingsSnapshotCache,
    automaticCreditRefreshEnabled, automaticNativeAuthRefreshEnabled: studioRoutes === true || automaticCreditRefreshEnabled });
  const [actionError, setActionError] = useState<string | null>(null);
  const checkoutLifetime = useRef<AbortController | null>(null);
  const synchronizedInitialSnapshot = useRef(false);
  // A layout effect (#14d): React runs the child view's effects before this component's passive effects, so a lifetime
  // set in useEffect didn't exist yet when the view's mount-time capability read ran, which refused it for good.
  // Layout effects all run before any passive effect.
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    checkoutLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      checkoutLifetime.current = null;
    };
  }, [identityKey]);

  const isIdentityCurrent = useCallback(
    () => checkoutLifetime.current !== null
      && !binding?.signal.aborted
      && desktopProviderIdentityKey(useConnection.getState()) === identityKey
      && (!studioRoutes || usesConnectedComputer(selection, runtimeSlot)),
    // `selection` (#14d) is the computer this page manages; a change rebuilds the clients built on this check.
    [binding, identityKey, studioRoutes, runtimeSlot, selection],
  );
  useEffect(() => {
    // A snapshot shown from an earlier open is not authoritative yet; wait for this open's read.
    if (controller.snapshot === null || controller.discoveryPending || controller.snapshotFromCache || synchronizedInitialSnapshot.current || !isIdentityCurrent()) return;
    // Settings can discover a CLI login that happened after Chat prewarmed its
    // catalog. Revalidate once when the first authoritative snapshot arrives so
    // the two surfaces cannot disagree until the user presses Refresh manually.
    synchronizedInitialSnapshot.current = true;
    onCatalogChanged();
  }, [controller.snapshot, controller.discoveryPending, controller.snapshotFromCache, isIdentityCurrent, onCatalogChanged]);
  const workflowClient = useMemo(() => createDesktopProviderWorkflowClient(runtimeApi, isIdentityCurrent), [runtimeApi, isIdentityCurrent]);
  const chatUsageClient = useMemo(() => createDesktopChatUsageClient(runtimeApi, isIdentityCurrent), [runtimeApi, isIdentityCurrent]);
  const matrixAnthropicClient = useMemo(() => createDesktopMatrixAnthropicClient(runtimeApi, isIdentityCurrent), [runtimeApi, isIdentityCurrent]);
  const localChatgptClient = useMemo(() => createDesktopChatgptPlanClient({ runtimeSlot, authGeneration }, isIdentityCurrent,
    undefined, () => invalidateDesktopChatgptPlanCatalog(identityKey)),
    [runtimeSlot, authGeneration, isIdentityCurrent, identityKey]);
  const loadUsageHistory = useCallback((cursor: string | null, signal: AbortSignal) => loadDesktopAiCreditHistory({
    api: runtimeApi, runtimeSlot, cursor, signal, isIdentityCurrent,
  }), [runtimeApi, runtimeSlot, isIdentityCurrent]);

  const openTerminal = useCallback((terminalSessionId: string) => {
    setActionError(null);
    void openExistingProviderTerminalSession(runtimeApi, terminalSessionId, isIdentityCurrent)
      .then((opened) => {
        if (!opened && isIdentityCurrent()) setActionError(ACTION_ERROR);
      })
      .catch((error: unknown) => {
        console.error(
          "[provider-settings] Could not open terminal session:",
          error instanceof Error ? error.name : typeof error,
        );
        if (isIdentityCurrent()) setActionError(ACTION_ERROR);
      });
  }, [isIdentityCurrent, runtimeApi]);

  const openBrowser = useCallback((authorizationPath: string) => {
    setActionError(null);
    void openProviderAuthorizationPath({ authorizationPath, platformHost, runtimeSlot })
      .then((opened) => {
        if (!opened && isIdentityCurrent()) setActionError(ACTION_ERROR);
      });
  }, [isIdentityCurrent, platformHost, runtimeSlot]);

  const addCredit = useCallback(async (
    _accessSourceId: string,
    packageId: "usd_5" | "usd_10" | "usd_25",
    requestId: string,
  ) => {
    const lifetime = checkoutLifetime.current;
    if (!lifetime || !isIdentityCurrent()) throw new Error("Checkout unavailable");
    setActionError(null);
    const opened = await openAiCreditCheckout({
      api, runtimeSlot, packageId, requestId,
      signal: lifetime.signal,
      isIdentityCurrent: () => checkoutLifetime.current === lifetime && isIdentityCurrent(),
    });
    if (!opened) {
      if (isIdentityCurrent()) setActionError(ACTION_ERROR);
      throw new Error("Checkout unavailable");
    }
  }, [api, isIdentityCurrent, runtimeSlot]);

  if (controller.snapshot === null) {
    return <ProviderSettingsUnavailable
      signedOut={false}
      failed={controller.error !== null}
      onRetry={() => void controller.refresh()}
    />;
  }

  const creditDiagnostics = <CreditDiagnosticDisclosure api={runtimeApi} snapshot={controller.snapshot}
      selectedHarnessId={controller.selectedHarnessId} identityKey={identityKey} />;
  return (
    <>
    <AgentsProvidersView
      studioRoutes={studioRoutes}
      studioAccounts={studioAccounts && <>{studioAccounts}{creditDiagnostics}</>}
      studioDefaults={studioRoutes && <Suspense fallback={null}><DesktopChatDefaults key={controller.capabilityRefreshRevision}
        api={runtimeApi} authGeneration={authGeneration} runtimeSlot={runtimeSlot} isIdentityCurrent={isIdentityCurrent} /></Suspense>}
      studioComputer={studioRoutes && <ThisComputerCard key={`${runtimeSlot}:${authGeneration}`} privateNetwork={privateNetwork} harnessHome={harnessHome}
        hosted={isHostedMainComputer({ local: binding?.kind === "local-node", runtimeSlot })}
        computerId={computerCardId({ local: binding?.kind === "local-node", runtimeSlot })}
        name={computerCardName({ local: binding?.kind === "local-node", runtimeSlot, label: runtimeLabel, platform: navigator.platform })} />}
      snapshot={controller.snapshot}
      discoveryPending={controller.discoveryPending}
      capabilityRefreshRevision={controller.capabilityRefreshRevision}
      selectedHarnessId={controller.selectedHarnessId}
      connectionAttempt={controller.connectionAttempt}
      busy={controller.busy}
      error={controller.error ?? actionError}
      onSelectHarness={controller.onSelectHarness}
      onHarnessesOpen={(open) => { harnessDiscovery.setOpen(open); if (open) void controller.refresh(); }}
      onRefresh={() => {
        setActionError(null);
        void controller.refresh();
      }}
      onSetHarnessPath={boundClient && controller.snapshot?.harnessDiscovery ? (id, path) => isIdentityCurrent()
        ? setHarnessPathAndRefresh(boundClient, controller.snapshot!.harnessDiscovery!, () => controller.refresh(), id, path)
        : Promise.resolve(false) : undefined}
      onRefreshForConnection={async (receipt) => {
        if (!isIdentityCurrent()) return null;
        const snapshot = await controller.refreshForConnection(receipt);
        return isIdentityCurrent() ? snapshot : null;
      }}
      onMutate={(intent) => {
        if (!isIdentityCurrent()) return Promise.resolve(false);
        setActionError(null);
        return controller.mutate(intent, {
          onLoginAction: (action) => {
            if (!isIdentityCurrent()) return;
            if (action.kind === "open_terminal") openTerminal(action.terminalSessionId);
            else if (action.kind === "open_browser") openBrowser(action.authorizationPath);
          },
        });
      }}
      onTerminalSignIn={(action) => openDesktopProviderAgentSetup(runtimeApi, "opencode", isIdentityCurrent, action)}
      onSetupHarness={(harness) => openDesktopProviderAgentSetup(runtimeApi, harness, isIdentityCurrent)}
      onOpenTerminal={openTerminal}
      onOpenBrowser={openBrowser}
      workflowClient={workflowClient}
      localChatgptClient={localChatgptClient}
      onLocalChatgptChanged={() => { if (isIdentityCurrent()) void controller.refresh({ refresh: false }); }}
      matrixAnthropicClient={matrixAnthropicClient}
      onOpenAuthorizationUrl={(url) => {
        if (!isIdentityCurrent()) return;
        void openDesktopProviderWorkflowAuthorization(url).then(opened => {
          if (!opened && isIdentityCurrent()) setActionError(ACTION_ERROR);
        });
      }}
      onLoadUsageHistory={loadUsageHistory}
      speechClient={speechClient}
      onAddCredit={addCredit}
    />
    {!studioAccounts && creditDiagnostics}
    {!studioRoutes && <ChatUsagePanel client={chatUsageClient} identityKey={identityKey} />}
    </>
  );
}

type AdapterProps = { automaticCreditRefreshEnabled?: boolean; studioRoutes?: boolean; studioAccounts?: React.ReactNode };

/**
 * Hamed 2026-12-13: Agents & providers opens on your connected computer whatever the sidebar selects, with a computer
 * switcher at the top, instead of asking to connect the selected one. This computer and SSH computers have no
 * provider runtime yet, so they are switch targets only once they do.
 */
export default function AgentsProvidersAdapter(props: AdapterProps) {
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const appBinding = useContext(ComputerBindingContext);
  if (!props.studioRoutes) return <AgentsProvidersForComputer {...props} />;
  const page = <>
    <div className="matrix-ap-computer-switch"><span>Computer</span><RuntimeComputerMenu collapsed={false} /></div>
    <AgentsProvidersForComputer {...props} />
  </>;
  return appBinding ? <DesktopComputerBindingProvider enabled computerId={`computer:${runtimeSlot}`}>{page}</DesktopComputerBindingProvider> : page;
}

function AgentsProvidersForComputer({ automaticCreditRefreshEnabled = false, studioRoutes, studioAccounts }: AdapterProps) {
  const status = useConnection((state) => state.status);
  const handle = useConnection((state) => state.handle);
  const userId = useConnection((state) => state.userId);
  const platformHost = useConnection((state) => state.platformHost);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const api = useConnection((state) => state.api);
  const studioSelection = useStudioTarget((state) => state.selection);
  const selection = studioRoutes ? `computer:${runtimeSlot}` : studioSelection;
  const source = useContext(ComputerBindingContext);
  const bindingState = useComputerBinding();
  const boundClient = useComputerClient("provider-settings-v3", createBoundProviderSettingsTransport);
  const identityKey = desktopProviderIdentityKey({
    status,
    handle,
    userId,
    platformHost,
    runtimeSlot,
    authGeneration,
  });

  if (status !== "signed-in" || api === null) {
    return <ProviderSettingsUnavailable signedOut={status === "signed-out"} />;
  }
  const binding = studioRoutes && source && bindingState.status === "bound" ? bindingState.binding : undefined;
  if (studioRoutes && source && (!binding || !boundClient || binding.target.ownerId !== userId
    || binding.kind !== "hosted" || binding.target.runtimeSlot !== runtimeSlot)) {
    return <div className="matrix-ap-empty-state" role="status">
      <span>{bindingState.status === "connecting" ? "Checking your computer…" : "Your computer isn't reachable right now."}</span>
      {bindingState.status === "connecting" ? null : <Button variant="subtle" onClick={() => useUi.getState().requestSettingsSection("runtime")}>Open Computers</Button>}
    </div>;
  }

  return (
    <ConnectedAgentsProvidersAdapter
      studioRoutes={studioRoutes}
      studioAccounts={studioAccounts}
      key={binding ? computerBindingKey(binding) : identityKey}
      binding={binding}
      boundClient={binding && boundClient ? boundClient : undefined}
      api={api}
      authGeneration={authGeneration}
      identityKey={identityKey}
      platformHost={platformHost}
      runtimeSlot={runtimeSlot}
      selection={selection}
      automaticCreditRefreshEnabled={automaticCreditRefreshEnabled}
    />
  );
}
