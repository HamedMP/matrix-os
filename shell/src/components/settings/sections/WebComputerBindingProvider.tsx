"use client";

import { useEffect, useMemo, type ReactNode } from "react";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore } from "@matrix-os/ui/computers";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import type { SettingsSession } from "./chat-defaults-session";
import { resolveHostedSettingsComputer } from "./hosted-settings-gateway";

// The in-memory Settings snapshot cache outlives individual provider mounts.
let generation = 0;

class DispatchBlocked extends Error {}

export function WebComputerBindingProvider({ gatewayUrl, ownerId, session, children, enabled = true }: {
  gatewayUrl: string; ownerId: string | null | undefined; session: SettingsSession; children: ReactNode; enabled?: boolean;
}) {
  const store = useMemo(() => createComputerBindingStore(ownerId ? { status: "connecting", computerId: gatewayUrl }
    : { status: "unbound", computerId: gatewayUrl, reason: "signed_out" }), [ownerId, gatewayUrl, session]);

  useEffect(() => {
    if (!enabled) return;
    let active: AbortController | undefined;
    function disconnect() {
      active?.abort();
      store.set({ status: "unbound", computerId: gatewayUrl, reason: session.isCurrent() ? "offline" : "signed_out" });
    }
    async function connect() {
      active?.abort();
      if (!ownerId || !session.isCurrent() || !navigator.onLine) { disconnect(); return; }
      const lifetime = new AbortController();
      active = lifetime;
      const current = () => !lifetime.signal.aborted && session.isCurrent();
      store.set({ status: "connecting", computerId: gatewayUrl });
      try {
        const selected = await resolveHostedSettingsComputer(gatewayUrl, lifetime.signal);
        if (!current()) return;
        if (!selected?.machineId) { disconnect(); return; }
        const target = { ownerId, machineId: selected.machineId, runtimeSlot: selected.runtimeSlot };
        const requestFor = (canDispatch?: () => boolean) => createBindingRequest({ target, signal: lifetime.signal, transport: async (path, init) => {
          if (!current() || init.signal.aborted) throw new Error("Computer connection changed");
          if (init.method !== "GET") {
            const latest = await resolveHostedSettingsComputer(gatewayUrl, init.signal);
            if (!latest || latest.gatewayUrl !== selected.gatewayUrl || latest.machineId !== target.machineId) {
              if (current()) disconnect();
              throw new Error("Computer connection changed");
            }
          }
          const token = await session.token();
          if (!current() || init.signal.aborted) throw new Error("Computer connection changed");
          const headers = new Headers(init.headers);
          headers.set("Authorization", "Bearer " + token);
          if (canDispatch && !canDispatch()) throw new DispatchBlocked();
          const response = await fetch(selected.gatewayUrl + path, { ...init, headers,
            credentials: "same-origin", redirect: "error", cache: "no-store", signal: init.signal });
          if (!current() || init.signal.aborted) throw new Error("Computer connection changed");
          return response;
        } });
        const binding: HostedWebTerminalBinding = { kind: "hosted", computerId: `computer:${selected.runtimeSlot}`,
          generation: ++generation, target, request: requestFor(), signal: lifetime.signal,
          documentGatewayUrl: gatewayUrl, gatewayUrl: selected.gatewayUrl,
          async requestWhen(path, init, canDispatch) {
            try {
              return await requestFor(canDispatch)(path, init);
            } catch (error) {
              if (error instanceof DispatchBlocked) return null;
              throw error;
            }
          } };
        store.set({ status: "bound", binding });
      } catch (error) {
        if (lifetime.signal.aborted) return;
        console.warn("[computer-binding] Runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
        disconnect();
      }
    }
    const reconnect = () => { void connect(); };
    void connect();
    window.addEventListener("offline", disconnect);
    window.addEventListener("online", reconnect);
    return () => {
      active?.abort();
      window.removeEventListener("offline", disconnect);
      window.removeEventListener("online", reconnect);
    };
  }, [store, ownerId, session, gatewayUrl, enabled]);
  return <ComputerBindingContext.Provider value={enabled ? store : null}>{children}</ComputerBindingContext.Provider>;
}
