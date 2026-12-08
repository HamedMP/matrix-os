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
  const transport = useMemo(() => createProviderSettingsTransport(), []);
  const identityKey = getGatewayUrl();
  const runtimeSlot = currentAiCreditRuntimeSlot();
  const onCatalogChanged = useCallback(() => {
    if (getGatewayUrl() === identityKey && currentAiCreditRuntimeSlot() === runtimeSlot) {
      window.dispatchEvent(new Event(PROVIDER_SETTINGS_CHANGED_EVENT));
    }
  }, [identityKey, runtimeSlot]);
  const speechClient = useMemo(() => createBrowserSpeechClient({ baseUrl: identityKey }), [identityKey]);
  const workflowClient = useMemo(() => createWebProviderWorkflowClient({
    isIdentityCurrent: () => getGatewayUrl() === identityKey && currentAiCreditRuntimeSlot() === runtimeSlot,
  }), [identityKey, runtimeSlot]);
  const matrixAnthropicClient = useMemo(() => createWebMatrixAnthropicClient({
    isIdentityCurrent: () => getGatewayUrl() === identityKey && currentAiCreditRuntimeSlot() === runtimeSlot,
  }), [identityKey, runtimeSlot]);
  const loadUsageHistory = useCallback((cursor: string | null, signal: AbortSignal) => loadWebAiCreditHistory({ runtimeSlot, cursor, signal,
    isIdentityCurrent: () => getGatewayUrl() === identityKey && currentAiCreditRuntimeSlot() === runtimeSlot }), [identityKey, runtimeSlot]);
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
        && getGatewayUrl() === identityKey && currentAiCreditRuntimeSlot() === runtimeSlot,
    });
  }, [identityKey, runtimeSlot]);
  const controller = useProviderSettingsController({
    identityKey: webProviderSettingsIdentityKey(),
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
      || getGatewayUrl() !== identityKey || currentAiCreditRuntimeSlot() !== runtimeSlot) return;
    // Terminal may have signed in after an open Chat cached its catalog.
    // Notify once per Computer; catalog listeners never refresh Settings back.
    synchronizedInitialSnapshot.current = controller.identityKey;
    onCatalogChanged();
  }, [automaticCreditRefreshEnabled, controller.snapshot, controller.snapshotFromCache, controller.identityKey, identityKey, runtimeSlot, onCatalogChanged]);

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
        studioDefaults={studioRoutes && <Suspense fallback={null}><WebChatDefaults key={controller.capabilityRefreshRevision}
          gateway={identityKey} identity={controller.identityKey} /></Suspense>}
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
          if (getGatewayUrl() !== identityKey) return null;
          const snapshot = await controller.refreshForConnection(receipt);
          return getGatewayUrl() === identityKey ? snapshot : null;
        }}
        onMutate={(intent) => controller.mutate(intent, {
          onLoginAction: (action) => {
            if (getGatewayUrl() !== identityKey) return;
            if (action.kind === "open_terminal") {
              if (!onOpenTerminal) throw new Error("Terminal unavailable");
              onOpenTerminal(action.terminalSessionId);
            } else if (action.kind === "open_browser") {
              if (!openProviderAuthorizationPath(action.authorizationPath)) throw new Error("Browser unavailable");
            }
          },
        })}
        onSetupHarness={onOpenTerminal ? (harness) => openWebProviderAgentSetup(harness, onOpenTerminal) : undefined}
        onOpenTerminal={(sessionId) => { onOpenTerminal?.(sessionId); }}
        onOpenBrowser={openProviderAuthorizationPath}
        workflowClient={workflowClient}
        matrixAnthropicClient={matrixAnthropicClient}
        onOpenAuthorizationUrl={(url) => {
          if (getGatewayUrl() !== identityKey || currentAiCreditRuntimeSlot() !== runtimeSlot) return;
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
