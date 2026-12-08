"use client";

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef } from "react";
import { webProviderSettingsIdentityKey } from "@/lib/provider-settings-identity";
import { AgentsProvidersView, sessionProviderSettingsSnapshotCache, useProviderSettingsController, type AgentsProvidersViewProps } from "@matrix-os/ui";
import { WebChatUsageSettings } from "./ChatUsageSettings";
import { getGatewayUrl } from "@/lib/gateway";
import { openProviderAuthorizationPath } from "@/lib/provider-browser-action";
import { createProviderSettingsTransport, openWebProviderAgentSetup } from "@/lib/provider-settings-transport";
import { currentAiCreditRuntimeSlot, openWebAiCreditCheckout } from "@/lib/ai-credit-checkout";
import { createWebProviderWorkflowClient, createWebMatrixAnthropicClient, loadWebAiCreditHistory, openWebProviderWorkflowAuthorization } from "@/lib/provider-workflow-transport";
import { createBrowserSpeechClient } from "@/lib/platform-speech-client";
import { PROVIDER_SETTINGS_CHANGED_EVENT } from "@/lib/canonical-provider-setup";
import { useChatContext } from "@/stores/chat-context";
import { useChatDefaultsIdentity } from "./chat-defaults-session";

const WebChatDefaults = lazy(() => import("./WebChatDefaults"));

export function AgentSection({
  onOpenTerminal,
  studioRoutes,
  automaticCreditRefreshEnabled = false,
}: {
  studioRoutes?: boolean;
  automaticCreditRefreshEnabled?: boolean;
  onOpenTerminal?: (terminalSessionId: string) => void;
}) {
  const chat = useChatContext();
  const hosted = useChatDefaultsIdentity();
  const mountedGateway = studioRoutes ? chat?.gatewayUrl : undefined;
  const mountedAuthority = mountedGateway ? chat?.isCurrentAuthority : undefined;
  const identityKey = mountedGateway ?? getGatewayUrl();
  const runtimeSlot = mountedGateway?.match(/\/~runtime\/([^/]+)$/)?.[1]
    ?? (mountedGateway && hosted ? hosted.runtimeSlot : currentAiCreditRuntimeSlot());
  const isCurrent = useCallback(() => mountedAuthority ? mountedAuthority()
    : getGatewayUrl() === identityKey && currentAiCreditRuntimeSlot() === runtimeSlot, [identityKey, mountedAuthority, runtimeSlot]);
  const transport = useMemo(() => createProviderSettingsTransport({ gatewayUrl: identityKey }), [identityKey]);
  const onCatalogChanged = useCallback(() => {
    if (isCurrent()) {
      window.dispatchEvent(new Event(PROVIDER_SETTINGS_CHANGED_EVENT));
    }
  }, [isCurrent]);
  const speechClient = useMemo(() => createBrowserSpeechClient({ baseUrl: identityKey }), [identityKey]);
  const workflowClient = useMemo(() => createWebProviderWorkflowClient({
    gatewayUrl: identityKey, isIdentityCurrent: isCurrent,
  }), [identityKey, isCurrent]);
  const matrixAnthropicClient = useMemo(() => createWebMatrixAnthropicClient({
    gatewayUrl: identityKey, isIdentityCurrent: isCurrent,
  }), [identityKey, isCurrent]);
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
    await openWebAiCreditCheckout({
      packageId, requestId, runtimeSlot,
      signal: lifetime?.signal,
      isIdentityCurrent: () => lifetime !== null && checkoutLifetime.current === lifetime
        && isCurrent(),
    });
  }, [isCurrent, runtimeSlot]);
  const controller = useProviderSettingsController({
    identityKey: mountedGateway ? JSON.stringify([identityKey, runtimeSlot, chat?.authorityKey]) : webProviderSettingsIdentityKey(),
    automaticCreditRefreshEnabled,
    automaticNativeAuthRefreshEnabled: automaticCreditRefreshEnabled,
    transport,
    onCatalogChanged,
    snapshotCache: sessionProviderSettingsSnapshotCache,
  });
  const synchronizedInitialSnapshot = useRef<string | null>(null);
  useEffect(() => {
    // A snapshot shown from an earlier open is not authoritative yet; wait for this open's read.
    if (!automaticCreditRefreshEnabled || !controller.snapshot || controller.snapshotFromCache
      || synchronizedInitialSnapshot.current === controller.identityKey
      || !isCurrent()) return;
    // Terminal may have signed in after an open Chat cached its catalog.
    // Notify once per Computer; catalog listeners never refresh Settings back.
    synchronizedInitialSnapshot.current = controller.identityKey;
    onCatalogChanged();
  }, [automaticCreditRefreshEnabled, controller.snapshot, controller.snapshotFromCache, controller.identityKey, isCurrent, onCatalogChanged]);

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
        studioDefaults={studioRoutes && <Suspense fallback={null}><WebChatDefaults key={controller.capabilityRefreshRevision} /></Suspense>}
        key={`${identityKey}:${runtimeSlot}`}
        snapshot={controller.snapshot}
        capabilityRefreshRevision={controller.capabilityRefreshRevision}
        selectedHarnessId={controller.selectedHarnessId}
        connectionAttempt={controller.connectionAttempt}
        busy={controller.busy}
        error={controller.error}
        onSelectHarness={controller.onSelectHarness}
        onRefresh={() => { void controller.refresh(); }}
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
              onOpenTerminal(action.terminalSessionId);
            } else if (action.kind === "open_browser") {
              if (!openProviderAuthorizationPath(action.authorizationPath, identityKey)) throw new Error("Browser unavailable");
            }
          },
        }) : Promise.resolve(false)}
        onSetupHarness={onOpenTerminal ? (harness) => openWebProviderAgentSetup(harness, onOpenTerminal, identityKey, isCurrent) : undefined}
        onOpenTerminal={(sessionId) => { onOpenTerminal?.(sessionId); }}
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
      <WebChatUsageSettings />
    </div>
  );
}
