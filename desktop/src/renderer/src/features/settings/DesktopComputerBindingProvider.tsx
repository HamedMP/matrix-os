import { useEffect, useState, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { ComputerBindingContext, computerBindingKey, createBindingRequest, createComputerBindingStore, type ComputerBinding } from "@matrix-os/ui/computers";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "../../../../shared/request-session";
import { buildGatewayUrl, type ApiClient } from "../../lib/api";
import { useConnection } from "../../stores/connection";
import { useStudioTarget } from "../studio/studio-actions";
import { ProviderCatalogCache } from "../chat/provider-catalog-cache";

const RuntimeInfo = z.object({ runtime: z.object({ machineId: z.string().min(1).max(200), runtimeSlot: MatrixComputerRuntimeSlotSchema }) });
// Settings caches snapshots across provider remounts in this renderer.
let generation = 0;

export interface DesktopHostedComputerBinding extends ComputerBinding {
  readonly kind: "hosted";
  readonly authGeneration: number;
  readonly chatApi: ApiClient;
  readonly chatCatalog: ProviderCatalogCache;
  startChatCatalog(): void;
}

export function DesktopComputerBindingProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [store] = useState(() => createComputerBindingStore({ status: "unbound", computerId: "", reason: "signed_out" }));
  useEffect(() => {
    if (!enabled) return;
    let active: AbortController | undefined;
    const disconnect = () => {
      active?.abort();
      store.set({ status: "unbound", computerId: useStudioTarget.getState().selection, reason: "offline" });
    };
    async function connect() {
      active?.abort();
      const { api, status, runtimeSlot, userId, authGeneration } = useConnection.getState();
      const selection = useStudioTarget.getState().selection;
      const computerId = selection === "all" ? `computer:${runtimeSlot}` : selection;
      if (status !== "signed-in" || !api || !userId) {
        store.set({ status: "unbound", computerId, reason: "signed_out" });
        return;
      }
      if (computerId !== `computer:${runtimeSlot}` || !navigator.onLine) {
        store.set({ status: "unbound", computerId, reason: computerId === "local" ? "local_terminal_only" : "offline" });
        return;
      }
      const lifetime = new AbortController();
      active = lifetime;
      store.set({ status: "connecting", computerId });
      try {
        const session = { runtimeSlot, authGeneration };
        const value = await api.forSession(session).get<unknown>("/api/system/info", {
          cache: "no-store", signal: lifetime.signal, maxBytes: 64 * 1024, timeoutMs: 10_000,
        });
        if (lifetime.signal.aborted) return;
        const { runtime } = RuntimeInfo.parse(value);
        if (runtime.runtimeSlot !== runtimeSlot) { disconnect(); return; }
        const target = { ownerId: userId, machineId: runtime.machineId, runtimeSlot };
        const request = createBindingRequest({ target, signal: lifetime.signal, transport: async (path, init) => {
          init.signal.throwIfAborted();
          const response = await fetch(buildGatewayUrl(api.baseUrl, path, runtimeSlot), { ...init,
            headers: { ...init.headers, [DESKTOP_REQUEST_SESSION_HEADER]: desktopRequestSessionKey(session) },
            redirect: "error", cache: "no-store", signal: init.signal });
          init.signal.throwIfAborted();
          return response;
        } });
        const chatCatalog = new ProviderCatalogCache(new QueryClient());
        const chatApi = api.forSession(session, { target, signal: lifetime.signal });
        let catalogStarted = false;
        const binding: DesktopHostedComputerBinding = { kind: "hosted", computerId, target, request, chatCatalog,
          generation: ++generation, signal: lifetime.signal, authGeneration, chatApi,
          startChatCatalog() {
            if (catalogStarted || lifetime.signal.aborted) return;
            catalogStarted = true;
            const identityKey = computerBindingKey(binding);
            const updateCatalog = (state: ReturnType<typeof useConnection.getState>) => {
              if (!lifetime.signal.aborted) chatCatalog.observe({ identityKey, api: chatApi,
                generation: state.providerCatalogGeneration, affectedInstanceIds: state.providerCatalogAffectedInstanceIds,
                forceRefresh: state.providerCatalogForceRefresh });
            };
            const unsubscribe = useConnection.subscribe((next, previous) => {
              if (next.providerCatalogGeneration !== previous.providerCatalogGeneration) updateCatalog(next);
            });
            lifetime.signal.addEventListener("abort", () => {
              unsubscribe();
              chatCatalog.clear();
            }, { once: true });
            updateCatalog(useConnection.getState());
          } };
        store.set({ status: "bound", binding });
      } catch (error) {
        if (lifetime.signal.aborted) return;
        console.warn("[computer-binding] Runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
        disconnect();
      }
    }
    const reconnect = () => { void connect(); };
    const stopTarget = useStudioTarget.subscribe((next, prev) => { if (next.selection !== prev.selection) reconnect(); });
    const stopConnection = useConnection.subscribe((next, prev) => {
      if (next.status !== prev.status || next.api !== prev.api || next.userId !== prev.userId || next.authGeneration !== prev.authGeneration
        || next.runtimeSlot !== prev.runtimeSlot || next.platformHost !== prev.platformHost || next.handle !== prev.handle) reconnect();
    });
    window.addEventListener("offline", disconnect);
    window.addEventListener("online", reconnect);
    reconnect();
    return () => {
      disconnect();
      stopTarget();
      stopConnection();
      window.removeEventListener("offline", disconnect);
      window.removeEventListener("online", reconnect);
    };
  }, [store, enabled]);
  return <ComputerBindingContext.Provider value={enabled ? store : null}>{children}</ComputerBindingContext.Provider>;
}
