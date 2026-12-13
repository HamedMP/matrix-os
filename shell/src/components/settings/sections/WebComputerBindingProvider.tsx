"use client";

import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import { CHAT_EXPECTED_TARGET_HEADER } from "@matrix-os/contracts";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore } from "@matrix-os/ui/computers";
import type { HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { useHostedSettingsSession, type SettingsSession } from "./chat-defaults-session";
import { resolveHostedSettingsComputer } from "./hosted-settings-gateway";
import { createExplicitWebComputerScope, type WebHostedComputerBindingFactory, type WebHostedComputerInventory } from "./explicit-web-computer-binding";

export type { WebHostedComputerBindingFactory } from "./explicit-web-computer-binding";

// The in-memory Settings snapshot cache outlives individual provider mounts.
let generation = 0;
const nextWebBindingGeneration = () => ++generation;

class DispatchBlocked extends Error {}

const WebHostedComputerInventoryContext = createContext<WebHostedComputerInventory | null>(null);

export function useWebHostedComputerInventory() {
  return useContext(WebHostedComputerInventoryContext);
}

const WebHostedComputerBindingFactoryContext = createContext<WebHostedComputerBindingFactory | null>(null);

/** Binds an owner-inventory runtime for the caller's lifetime, without selecting it in the document. */
export function useWebHostedComputerBindingFactory() {
  return useContext(WebHostedComputerBindingFactoryContext);
}

/** Clerk is mounted only for managed documents with a real current session. */
export function ManagedWebStudioBinding({ ownerId, sessionId, gatewayUrl, children }: {
  ownerId: string; sessionId: string; gatewayUrl: string; children: ReactNode | ((session: SettingsSession) => ReactNode);
}) {
  const session = useHostedSettingsSession({ userId: ownerId, sessionId });
  return <WebComputerBindingProvider gatewayUrl={gatewayUrl} ownerId={ownerId} session={session}>{typeof children === "function" ? children(session) : children}</WebComputerBindingProvider>;
}

export function WebComputerBindingProvider({ gatewayUrl, ownerId, session, children, enabled = true }: {
  gatewayUrl: string; ownerId: string | null | undefined; session: SettingsSession; children: ReactNode; enabled?: boolean;
}) {
  const store = useMemo(() => createComputerBindingStore(ownerId ? { status: "connecting", computerId: gatewayUrl }
    : { status: "unbound", computerId: gatewayUrl, reason: "signed_out" }), [ownerId, gatewayUrl, session]);
  const explicitScope = useMemo(() => enabled && ownerId
    ? createExplicitWebComputerScope(ownerId, session, nextWebBindingGeneration) : null, [ownerId, session, enabled]);
  useLayoutEffect(() => {
    if (!explicitScope) return;
    explicitScope.start();
    window.addEventListener("offline", explicitScope.stop);
    window.addEventListener("online", explicitScope.start);
    return () => {
      explicitScope.stop();
      window.removeEventListener("offline", explicitScope.stop);
      window.removeEventListener("online", explicitScope.start);
    };
  }, [explicitScope]);

  useLayoutEffect(() => {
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
        const ownerBearer = await session.token();
        const verified = await resolveHostedSettingsComputer(selected.gatewayUrl, lifetime.signal, ownerBearer);
        if (!current()) return;
        if (verified?.machineId !== selected.machineId || verified.gatewayUrl !== selected.gatewayUrl) { disconnect(); return; }
        const selectedGatewayUrl = selected.gatewayUrl;
        const target = { ownerId, machineId: selected.machineId, runtimeSlot: selected.runtimeSlot };
        async function verifyTarget(requestSignal: AbortSignal, token: string) {
          const latest = await resolveHostedSettingsComputer(selectedGatewayUrl, requestSignal, token);
          if (!current() || requestSignal.aborted) throw new Error("Computer connection changed");
          if (latest?.gatewayUrl !== selectedGatewayUrl || latest.machineId !== target.machineId
            || latest.runtimeSlot !== target.runtimeSlot) {
            disconnect();
            throw new Error("Computer connection changed");
          }
        }
        const requestFor = (canDispatch?: () => boolean) => createBindingRequest({ target, signal: lifetime.signal, transport: async (path, init) => {
          if (!current() || init.signal.aborted) throw new Error("Computer connection changed");
          const token = await session.token();
          if (!current() || init.signal.aborted) throw new Error("Computer connection changed");
          if (init.method !== "GET" || init.headers[CHAT_EXPECTED_TARGET_HEADER]) {
            await verifyTarget(init.signal, token);
          }
          if (!current() || init.signal.aborted) throw new Error("Computer connection changed");
          const headers = new Headers(init.headers);
          headers.set("Authorization", "Bearer " + token);
          if (canDispatch && !canDispatch()) throw new DispatchBlocked();
          const response = await fetch(selected.gatewayUrl + path, { ...init, headers,
            credentials: "omit", redirect: "error", cache: "no-store", signal: init.signal });
          if (!current() || init.signal.aborted) throw new Error("Computer connection changed");
          return response;
        } });
        const binding: HostedWebTerminalBinding = { kind: "hosted", computerId: `computer:${selected.runtimeSlot}`,
          generation: nextWebBindingGeneration(), target, request: requestFor(), signal: lifetime.signal,
          documentGatewayUrl: gatewayUrl, gatewayUrl: selected.gatewayUrl,
          async verifyTarget(signal = lifetime.signal) {
            const requestSignal = AbortSignal.any([lifetime.signal, signal]);
            if (!current() || requestSignal.aborted) throw new Error("Computer connection changed");
            const token = await session.token();
            if (!current() || requestSignal.aborted) throw new Error("Computer connection changed");
            await verifyTarget(requestSignal, token);
          },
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
  return <ComputerBindingContext.Provider value={enabled ? store : null}>
    <WebHostedComputerBindingFactoryContext.Provider value={explicitScope?.bind ?? null}>
      <WebHostedComputerInventoryContext.Provider value={explicitScope?.inventory ?? null}>{children}</WebHostedComputerInventoryContext.Provider>
    </WebHostedComputerBindingFactoryContext.Provider>
  </ComputerBindingContext.Provider>;
}
