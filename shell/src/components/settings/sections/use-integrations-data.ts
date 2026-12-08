"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { IntegrationCatalogItem } from "@matrix-os/contracts/integration-marketplace";
import { getGatewayUrl, getGatewayWs } from "@/lib/gateway";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import { IntegrationsUnavailableError, type ConnectedService } from "./integrations-helpers";

const GATEWAY = getGatewayUrl();

function subscribeToIntegrationChanges(url: string, onChange: () => void): () => void {
  const socket = new WebSocket(url);
  socket.onmessage = (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.type === "integration:connected" || message.type === "integration:disconnected") onChange();
    } catch (error: unknown) {
      console.warn("[integrations] Invalid socket message:", error instanceof Error ? error.name : typeof error);
    }
  };
  return () => {
    socket.onmessage = null;
    socket.close();
  };
}

/** The one catalog and connected-account load for a Settings session. */
export function useIntegrationsData(enabled = true) {
  const [available, setAvailable] = useState<IntegrationCatalogItem[]>([]);
  const [connected, setConnected] = useState<ConnectedService[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [appsUnavailable, setAppsUnavailable] = useState<"service" | "preview" | null>(null);
  const currentLoad = useRef<AbortController | null>(null);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity is consumed by two useEffect dependency arrays (the mount-load effect and the WebSocket-listener effect); removing useCallback would re-run both effects on every render and reopen the websocket in a loop.
  const loadData = useCallback(async (backgroundSync = true) => {
    currentLoad.current?.abort();
    const controller = new AbortController();
    currentLoad.current = controller;
    // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler bailout on the try/finally needed to clear `loading` on every path; the code is correct and the finalizer must run whether the loads resolve, reject, or throw.
    try {
      const readJson = async (url: string) => {
        const response = await fetch(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
        if (!response.ok) {
          const body = response.status === 503 || response.status === 403 ? await response.json() : null;
          if (response.status === 503 && body?.error === "integrations_unavailable") throw new IntegrationsUnavailableError();
          if (response.status === 403 && body?.code === "preview_integrations_unavailable") throw new IntegrationsUnavailableError("preview");
          throw new Error("Integrations unavailable");
        }
        return response.json();
      };
      const [availResult, connResult] = await Promise.allSettled([
        readJson(`${GATEWAY}/api/integrations/available`),
        readJson(`${GATEWAY}/api/integrations`),
      ]);
      if (controller.signal.aborted) return false;
      const results = [availResult, connResult];
      const unavailable = results.flatMap(result => result.status === "rejected" && result.reason instanceof IntegrationsUnavailableError ? [result.reason.reason] : []);
      setAppsUnavailable(unavailable.includes("preview") ? "preview" : unavailable.includes("service") ? "service" : null);
      setError(results.some(result => result.status === "rejected" && !(result.reason instanceof IntegrationsUnavailableError)) ? "Failed to load integrations" : null);
      for (const result of [availResult, connResult]) {
        if (result.status === "rejected") console.warn("[integrations] Load failed", { errorName: result.reason instanceof Error ? result.reason.name : "UnknownError" });
      }
      if (availResult.status === "fulfilled") {
        const data = availResult.value;
        setAvailable(data.services ?? data);
      }
      if (connResult.status === "fulfilled") {
        const data = connResult.value;
        const connections: ConnectedService[] = data.connections ?? data;
        setConnected(connections);

        // Trigger background sync to pull any Pipedream-side accounts that
        // completed OAuth but whose webhook never reached the gateway (local
        // dev, behind NAT). Previously this only fired when an existing row
        // had a missing email, so a freshly-empty list (just-connected user)
        // never triggered a sync and the UI showed "no integrations" despite
        // Pipedream holding an account. Fire on: (a) empty list, OR (b) any
        // row missing an email.
        const hasMissingEmail = connections.some((c) => !c.account_email);
        const shouldSync = connections.length === 0 || hasMissingEmail;
        if (backgroundSync && shouldSync) {
          fetch(`${GATEWAY}/api/integrations/sync`, {
            method: "POST",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
          })
            .then((r) => r.ok ? r.json() : null)
            .then((data) => {
              if (!controller.signal.aborted && data?.services) setConnected(data.services);
            })
            .catch((err: unknown) => {
              if (controller.signal.aborted) return;
              console.warn(
                "[integrations] Background sync failed:",
                err instanceof Error ? err.message : err,
              );
            });
        }
      }
      return results.every(result => result.status === "fulfilled");
    } catch (err: unknown) {
      if (controller.signal.aborted) return false;
      setError("Failed to load integrations");
      console.error("Failed to load integrations:", err);
      return false;
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- state changes after the awaited integration read completes.
    void loadData();
    let unsubscribe: (() => void) | undefined;
    let disposed = false;
    void buildAuthenticatedWebSocketUrl("/ws")
      .catch((err: unknown) => {
        console.warn(
          "[integrations] Falling back to unauthenticated websocket URL:",
          err instanceof Error ? err.message : err,
        );
        return getGatewayWs();
      })
      .then((wsUrl) => {
        if (disposed) {
          return;
        }
        try {
          unsubscribe = subscribeToIntegrationChanges(wsUrl, () => { void loadData(); });
        } catch (error: unknown) {
          console.warn("[integrations] Socket unavailable:", error instanceof Error ? error.name : typeof error);
        }
      });
    return () => {
      disposed = true;
      currentLoad.current?.abort();
      unsubscribe?.();
    };
  }, [enabled, loadData]);

  const appNames = Object.fromEntries(available.map((service) => [service.id, service.name]));
  return { available, connected, appNames, setConnected, loading, error, appsUnavailable, loadData };
}

export type IntegrationsData = ReturnType<typeof useIntegrationsData>;
