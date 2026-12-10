"use client";

import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ComputerBindingContext, computerBindingKey, useComputerBinding, useComputerClient, type ComputerBinding } from "@matrix-os/ui/computers";
import { providerTerminalTarget, type OpenSettingsTerminal } from "@/lib/provider-settings-identity";
import { AgentsProvidersView, computerCardId, computerCardName, createHarnessHomeClient, isHostedMainComputer, sessionProviderSettingsSnapshotCache, setHarnessPathAndRefresh, ThisComputerCard,
  useProviderSettingsController, type AgentsProvidersViewProps } from "@matrix-os/ui";
import { createPrivateNetworkClient } from "@matrix-os/ui/private-network";
import { createHarnessDiscoveryState, withHarnessDiscovery } from "@matrix-os/ui/provider-settings-transport";
import { createShellTransport } from "./PrivateNetworkSection";
import { WebChatUsageSettings } from "./ChatUsageSettings";
import { getGatewayUrl } from "@/lib/gateway";
import { subscribeToNavigation, useGatewayUrl } from "@/lib/use-gateway-url";
import { openProviderAuthorizationPath } from "@/lib/provider-browser-action";
import { createBoundWebProviderSettingsTransport, createProviderSettingsTransport, openWebProviderAgentSetup, type ProviderSettingsTransport } from "@/lib/provider-settings-transport";
import { currentAiCreditRuntimeSlot, openWebAiCreditCheckout } from "@/lib/ai-credit-checkout";
import { createWebProviderWorkflowClient, createWebMatrixAnthropicClient, loadWebAiCreditHistory, openWebProviderWorkflowAuthorization } from "@/lib/provider-workflow-transport";
import { createBrowserSpeechClient } from "@/lib/platform-speech-client";
import { PROVIDER_SETTINGS_CHANGED_EVENT } from "@/lib/canonical-provider-setup";
import { useChatContext } from "@/stores/chat-context";
import { useSettingsComputer } from "./SettingsComputerBoundary";

const WebChatDefaults = lazy(() => import("./WebChatDefaults"));

interface AgentSectionProps {
  studioRoutes?: boolean;
  studioAccounts?: React.ReactNode;
  automaticCreditRefreshEnabled?: boolean;
  onOpenTerminal?: OpenSettingsTerminal;
}

export function AgentSection(props: AgentSectionProps) {
  const source = useContext(ComputerBindingContext);
  const state = useComputerBinding();
  const client = useComputerClient("provider-settings-v3", createBoundWebProviderSettingsTransport);
  const computer = useSettingsComputer();
  if (!props.studioRoutes || !source) return <ConnectedAgentSection {...props} />;
  if (state.status !== "bound" || !client) return <p role="status">{state.status === "connecting"
    ? "Checking the selected computer…" : "Reconnect the selected computer to manage providers."}</p>;
  const binding = state.binding;
  if (computer && (computer.ownerId !== binding.target.ownerId || computer.machineId !== binding.target.machineId ||
    computer.runtimeSlot !== binding.target.runtimeSlot)) return <p role="alert">The selected computer changed. Reload Settings.</p>;
  return <ConnectedAgentSection key={computerBindingKey(binding)} {...props} binding={binding} boundClient={client} />;
}

function ConnectedAgentSection({ onOpenTerminal, studioRoutes, studioAccounts, automaticCreditRefreshEnabled = false,
  binding, boundClient }: AgentSectionProps & {
  binding?: ComputerBinding; boundClient?: ProviderSettingsTransport;
}) {
  const chat = useChatContext();
  const computer = useSettingsComputer();
  const gatewayUrl = useGatewayUrl();
  const routeRuntimeSlot = useSyncExternalStore(subscribeToNavigation, currentAiCreditRuntimeSlot, currentAiCreditRuntimeSlot);
  const mountedGateway = studioRoutes ? computer?.gatewayUrl ?? chat?.gatewayUrl : undefined;
  const mountedAuthority = mountedGateway ? chat?.isCurrentAuthority : undefined;
  const identityKey = mountedGateway ?? gatewayUrl;
  const runtimeSlot = computer?.runtimeSlot ?? mountedGateway?.match(/\/~runtime\/([^/]+)$/)?.[1] ?? routeRuntimeSlot;
  const isCurrent = useCallback(() => !binding?.signal.aborted && (mountedAuthority ? mountedAuthority()
    : getGatewayUrl() === identityKey && currentAiCreditRuntimeSlot() === runtimeSlot), [identityKey, mountedAuthority, runtimeSlot, binding]);
  const fetcher = computer?.fetch;
  // Lead #24e: harness discovery (CLI probes) only while All harnesses is open.
  const [harnessDiscovery] = useState(createHarnessDiscoveryState);
  const transport = useMemo(() => withHarnessDiscovery(
    boundClient ?? createProviderSettingsTransport({ gatewayUrl: identityKey, fetcher }), harnessDiscovery.isOpen,
  ), [identityKey, fetcher, boundClient, harnessDiscovery]);
  const privateNetwork = useMemo(() => createPrivateNetworkClient(createShellTransport(identityKey)), [identityKey]);
  const harnessHome = useMemo(() => (binding ? createHarnessHomeClient(binding) : null), [binding]);
  const openTerminal = (sessionId: string) => {
    if (!onOpenTerminal || !isCurrent()) return;
    const target = mountedGateway && providerTerminalTarget(mountedGateway);
    if (target) onOpenTerminal(sessionId, target);
    else onOpenTerminal(sessionId);
  };
  const onCatalogChanged = useCallback(() => {
    if (isCurrent()) {
      window.dispatchEvent(new Event(PROVIDER_SETTINGS_CHANGED_EVENT));
    }
  }, [isCurrent]);
  const speechClient = useMemo(() => createBrowserSpeechClient({ baseUrl: identityKey, fetcher }), [identityKey, fetcher]);
  const workflowClient = useMemo(() => createWebProviderWorkflowClient({
    gatewayUrl: identityKey, isIdentityCurrent: isCurrent, fetcher,
  }), [identityKey, isCurrent, fetcher]);
  const matrixAnthropicClient = useMemo(() => createWebMatrixAnthropicClient({
    gatewayUrl: identityKey, isIdentityCurrent: isCurrent, fetcher,
  }), [identityKey, isCurrent, fetcher]);
  const loadUsageHistory = useCallback((cursor: string | null, signal: AbortSignal) => loadWebAiCreditHistory({ runtimeSlot, cursor, signal,
    isIdentityCurrent: isCurrent }), [isCurrent, runtimeSlot]);
  const checkoutLifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const lifetime = new AbortController();
    checkoutLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      checkoutLifetime.current = null;
    };
  }, [identityKey, runtimeSlot]);
  const addCredit = useCallback<AgentsProvidersViewProps["onAddCredit"]>(async (_sourceId, packageId, requestId) => {
    const lifetime = checkoutLifetime.current;
    if (computer && !computer.machineId) throw new Error("Computer identity unavailable. Reload Settings.");
    await openWebAiCreditCheckout({
      packageId, requestId, runtimeSlot,
      ...(computer?.machineId && { hosted: { ownerId: computer.ownerId, machineId: computer.machineId,
        token: computer.session.token, verify: computer.verify } }),
      signal: lifetime?.signal,
      isIdentityCurrent: () => lifetime !== null && checkoutLifetime.current === lifetime
        && isCurrent(),
    });
  }, [computer, isCurrent, runtimeSlot]);
  const controller = useProviderSettingsController({
    identityKey: binding ? computerBindingKey(binding) : mountedGateway ? JSON.stringify([identityKey, runtimeSlot, chat?.authorityKey]) : `${gatewayUrl}:${routeRuntimeSlot}`,
    automaticCreditRefreshEnabled,
    progressiveDiscovery: studioRoutes === true,
    automaticNativeAuthRefreshEnabled: studioRoutes === true || automaticCreditRefreshEnabled,
    transport,
    onCatalogChanged,
    snapshotCache: sessionProviderSettingsSnapshotCache,
  });
  const synchronizedInitialSnapshot = useRef<string | null>(null);
  useEffect(() => {
    // A snapshot shown from an earlier open is not authoritative yet; wait for this open's read.
    if (!automaticCreditRefreshEnabled || !controller.snapshot || controller.discoveryPending || controller.snapshotFromCache
      || synchronizedInitialSnapshot.current === controller.identityKey
      || !isCurrent()) return;
    // Terminal may have signed in after an open Chat cached its catalog.
    // Notify once per Computer; catalog listeners never refresh Settings back.
    synchronizedInitialSnapshot.current = controller.identityKey;
    onCatalogChanged();
  }, [automaticCreditRefreshEnabled, controller.snapshot, controller.discoveryPending, controller.snapshotFromCache, controller.identityKey, isCurrent, onCatalogChanged]);

  if (controller.snapshot === null) {
    const unavailable = controller.error !== null;
    return (
      <div className="px-5 py-6" data-provider-settings-adapter="shared">
        <div className="matrix-agents-providers">
          <div className="matrix-ap-empty-state" role={unavailable ? "alert" : "status"} aria-busy={unavailable ? undefined : "true"}>
            <strong>{unavailable ? "Provider settings are unavailable" : "Loading agents & providers"}</strong>
            <span>{unavailable ? "Refresh Settings to try again." : "Checking this computer’s provider state…"}</span>
            {unavailable ? <button type="button" className="matrix-ap-button matrix-ap-button-primary"
              aria-label="Retry provider settings" disabled={controller.busy} onClick={() => void controller.refresh()}>Retry</button> : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={studioRoutes ? undefined : "px-5 py-6"} data-provider-settings-adapter="shared">
      <AgentsProvidersView
        studioRoutes={studioRoutes}
        studioAccounts={studioAccounts}
        studioDefaults={studioRoutes && <Suspense fallback={null}><WebChatDefaults key={controller.capabilityRefreshRevision} /></Suspense>}
        studioComputer={studioRoutes && <ThisComputerCard key={identityKey} privateNetwork={privateNetwork} harnessHome={harnessHome}
          hosted={isHostedMainComputer({ local: binding?.kind === "local-node", runtimeSlot })}
          computerId={computerCardId({ local: binding?.kind === "local-node", runtimeSlot })}
          name={computerCardName({ local: binding?.kind === "local-node", runtimeSlot, platform: typeof navigator === "undefined" ? "" : navigator.platform })} />}
        key={`${identityKey}:${runtimeSlot}`}
        snapshot={controller.snapshot}
        discoveryPending={controller.discoveryPending}
        capabilityRefreshRevision={controller.capabilityRefreshRevision}
        selectedHarnessId={controller.selectedHarnessId}
        connectionAttempt={controller.connectionAttempt}
        busy={controller.busy}
        error={controller.error}
        onSelectHarness={controller.onSelectHarness}
        onRefresh={() => { void controller.refresh(); }}
        onHarnessesOpen={(open) => { harnessDiscovery.setOpen(open); if (open) void controller.refresh(); }}
        onSetHarnessPath={boundClient && controller.snapshot?.harnessDiscovery ? (id, path) => isCurrent()
          ? setHarnessPathAndRefresh(boundClient, controller.snapshot!.harnessDiscovery!, () => controller.refresh(), id, path)
          : Promise.resolve(false) : undefined}
        onRefreshForConnection={async (receipt) => {
          if (!isCurrent()) return null;
          const snapshot = await controller.refreshForConnection(receipt);
          return isCurrent() ? snapshot : null;
        }}
        onMutate={(intent) => isCurrent() ? controller.mutate(intent, {
          onLoginAction: (action) => {
            if (!isCurrent()) return;
            if (action.kind === "open_terminal") {
              if (!onOpenTerminal) throw new Error("Terminal unavailable");
              openTerminal(action.terminalSessionId);
            } else if (action.kind === "open_browser") {
              if (!openProviderAuthorizationPath(action.authorizationPath, identityKey)) throw new Error("Browser unavailable");
            }
          },
        }) : Promise.resolve(false)}
        onTerminalSignIn={onOpenTerminal ? async (action) => {
          if (computer) await computer.verify();
          return openWebProviderAgentSetup("opencode", openTerminal, identityKey, isCurrent, action);
        } : undefined}
        onSetupHarness={onOpenTerminal ? async (harness) => {
          if (computer) await computer.verify();
          return openWebProviderAgentSetup(harness, openTerminal, identityKey, isCurrent);
        } : undefined}
        onOpenTerminal={openTerminal}
        onOpenBrowser={(path) => isCurrent() && openProviderAuthorizationPath(path, identityKey)}
        workflowClient={workflowClient}
        matrixAnthropicClient={matrixAnthropicClient}
        onOpenAuthorizationUrl={(url) => {
          if (!isCurrent()) return;
          if (!openWebProviderWorkflowAuthorization(url)) throw new Error("Browser unavailable");
        }}
        onLoadUsageHistory={loadUsageHistory}
        speechClient={speechClient}
        onAddCredit={addCredit}
      />
      {!studioRoutes && <WebChatUsageSettings />}
    </div>
  );
}
