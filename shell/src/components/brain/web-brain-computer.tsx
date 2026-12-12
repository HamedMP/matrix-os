"use client";

import { useContext, useEffect, useMemo, type ReactNode } from "react";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { ComputerBindingContext, createComputerBindingStore, type ComputerBindingStore } from "@matrix-os/ui/computers";
import { useWebHostedComputerBindingFactory, type WebHostedComputerBindingFactory } from "../settings/sections/WebComputerBindingProvider";
import { WebBrainComputerContext } from "./web-brain-computer-context";

function connectWebBrainComputer(bind: WebHostedComputerBindingFactory, slot: string, computerId: string, store: ComputerBindingStore) {
  const unavailable = () => store.set({ status: "unbound", computerId, reason: "offline" });
  let active: AbortController | undefined;
  let stopWatching: (() => void) | undefined;
  const disconnect = () => {
    stopWatching?.();
    active?.abort();
  };
  const connect = () => {
    disconnect();
    const request = new AbortController();
    active = request;
    store.set({ status: "connecting", computerId });
    void bind(slot, request.signal).then((binding) => {
      if (request.signal.aborted) return;
      if (binding?.computerId !== computerId || binding.target.runtimeSlot !== slot || binding.signal.aborted) {
        unavailable();
        return;
      }
      binding.signal.addEventListener("abort", unavailable, { once: true });
      stopWatching = () => binding.signal.removeEventListener("abort", unavailable);
      store.set({ status: "bound", binding });
    }, (error: unknown) => {
      if (request.signal.aborted) return;
      console.warn("[brain] selected computer unavailable", error instanceof Error ? error.name : "UnknownError");
      unavailable();
    });
  };
  window.addEventListener("online", connect);
  connect();
  return () => {
    disconnect();
    window.removeEventListener("online", connect);
  };
}

export function WebBrainComputer({ children, computerId: tabComputerId }: { children: ReactNode; computerId?: string }) {
  const sidebarComputerId = useContext(WebBrainComputerContext);
  const computerId = tabComputerId ?? sidebarComputerId;
  const documentStore = useContext(ComputerBindingContext);
  const bind = useWebHostedComputerBindingFactory();
  const explicitStore = useMemo(() => computerId === undefined ? null
    : createComputerBindingStore({ status: "connecting", computerId }), [bind, computerId]);

  useEffect(() => {
    if (!explicitStore || computerId === undefined) return;
    const slot = computerId.startsWith("computer:") ? MatrixComputerRuntimeSlotSchema.safeParse(computerId.slice("computer:".length)) : null;
    if (!bind || !slot?.success) {
      explicitStore.set({ status: "unbound", computerId, reason: "offline" });
      return;
    }
    return connectWebBrainComputer(bind, slot.data, computerId, explicitStore);
  }, [bind, computerId, explicitStore]);

  return <ComputerBindingContext.Provider value={explicitStore ?? documentStore}>{children}</ComputerBindingContext.Provider>;
}
