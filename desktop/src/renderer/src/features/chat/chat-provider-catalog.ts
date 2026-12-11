import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import { computerBindingKey } from "@matrix-os/ui/computers";
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { desktopProviderIdentityKey } from "../../lib/provider-settings-identity";
import { failClosedProviderCatalog } from "./provider-catalog-client";
import { desktopProviderCatalogCache, observeDesktopProviderCatalog } from "./provider-catalog-coordinator";
import type { DesktopHostedComputerBinding } from "../settings/DesktopComputerBindingProvider";
export { failClosedProviderCatalog, fetchCanonicalProviderCatalog } from "./provider-catalog-client";

export const BoundChatCatalogContext = createContext<DesktopHostedComputerBinding | null>(null);

export function useChatProviderCatalog(
  fallback: CanonicalProviderCatalog,
  options: { api?: Pick<ApiClient, "get"> | null; active?: boolean } = {},
) {
  const connectionApi = useConnection((state) => state.api);
  const connectionStatus = useConnection((state) => state.status);
  const connectionIdentity = useConnection(desktopProviderIdentityKey);
  const generation = useConnection((state) => state.providerCatalogGeneration);
  const binding = useContext(BoundChatCatalogContext);
  const identityKey = binding ? computerBindingKey(binding) : connectionIdentity;
  const cache = binding?.chatCatalog ?? desktopProviderCatalogCache;
  const api = options.api === null ? null : binding?.chatApi ?? options.api ?? connectionApi;
  const active = options.active ?? true;
  const snapshot = useSyncExternalStore(cache.subscribe, cache.getSnapshot);
  // Visibility is presentation only. Root prewarm/schedule and cache lifetime do
  // not depend on whether an individual consumer is mounted or active.
  useEffect(() => {
    if (!active || !api) return;
    if (binding) binding.startChatCatalog();
    else observeDesktopProviderCatalog(options.api);
  }, [active, api, identityKey, generation, binding, options.api]);
  const currentScope = snapshot.identityKey === identityKey && connectionStatus !== "signed-out" && Boolean(api) && !binding?.signal.aborted;
  const currentGeneration = currentScope && snapshot.generation === generation;
  const retained = currentScope ? snapshot.catalog : null;
  const authoritySuspended = Boolean(retained && (!currentGeneration || snapshot.authoritySuspended));
  const catalog = useMemo(() => retained
    ? authoritySuspended ? failClosedProviderCatalog(retained, currentGeneration ? snapshot.suspendedInstanceIds : null) : retained
    : failClosedProviderCatalog(fallback), [fallback, retained, authoritySuspended, currentGeneration, snapshot.suspendedInstanceIds]);
  const initialLoading = !retained && active && connectionStatus !== "signed-out"
    && (Boolean(api) ? !currentGeneration || snapshot.refreshing : connectionStatus === "loading");
  const status: "fallback" | "loading" | "ready" | "error" = initialLoading ? "loading"
    : currentScope ? snapshot.refreshError ? "error" : retained ? "ready" : "fallback" : "fallback";
  return { catalog, status, initialLoading, refreshing: currentScope && snapshot.refreshing,
    lastSuccessAt: currentScope ? snapshot.lastSuccessAt : null,
    refreshError: currentScope ? snapshot.refreshError : null, authoritySuspended,
    hasTrustedCatalog: Boolean(retained && currentGeneration && !snapshot.authoritySuspended),
    refresh: cache.refresh };
}
