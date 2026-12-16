import { useLayoutEffect, useState, type ReactNode } from "react";
import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import { ComputerBindingContext, createBindingRequest, createComputerBindingStore } from "@matrix-os/ui/computers";
import { useConnection } from "../../stores/connection";

const RuntimeInfo = z.object({ runtime: z.object({ machineId: z.string().min(1).max(200), runtimeSlot: MatrixComputerRuntimeSlotSchema }) });
// Settings caches snapshots across provider remounts in this renderer.
let generation = 0;

export function DesktopComputerBindingProvider({ enabled, selection = "all", children }: {
  enabled: boolean; selection?: string; children: ReactNode;
}) {
  const [store] = useState(() => createComputerBindingStore({ status: "unbound", computerId: "", reason: "signed_out" }));
  useLayoutEffect(() => {
    if (!enabled) return;
    let active: AbortController | undefined;
    const disconnect = () => {
      active?.abort();
      store.set({ status: "unbound", computerId: selection, reason: "offline" });
    };
    async function connect() {
      active?.abort();
      const { api, status, runtimeSlot, userId, authGeneration } = useConnection.getState();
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
        const scoped = api.forSession(session);
        const readRuntime = async (signal: AbortSignal) => RuntimeInfo.parse(await scoped.get<unknown>("/api/system/info", {
          cache: "no-store", signal, maxBytes: 64 * 1024, timeoutMs: 10_000,
        })).runtime;
        const runtime = await readRuntime(lifetime.signal);
        if (lifetime.signal.aborted) return;
        if (runtime.runtimeSlot !== runtimeSlot) { disconnect(); return; }
        const target = { ownerId: userId, machineId: runtime.machineId, runtimeSlot };
        const request = createBindingRequest({ target, signal: lifetime.signal, transport: async (path, init) => {
          // The session selects the runtime. Never let a feature override it in the URL.
          if (new URL(path, "https://binding.invalid").searchParams.has("runtime")) throw new TypeError("Computer connection changed");
          init.signal.throwIfAborted();
          const latest = await readRuntime(init.signal);
          init.signal.throwIfAborted();
          if (latest.machineId !== target.machineId || latest.runtimeSlot !== target.runtimeSlot) {
            disconnect();
            throw new Error("Computer connection changed");
          }
          const response = await scoped.fetchGateway(scoped.baseUrl.replace(/\/$/, "") + path, { ...init,
            redirect: "error", cache: "no-store", signal: init.signal });
          init.signal.throwIfAborted();
          return response;
        } });
        store.set({ status: "bound", binding: { kind: "hosted", computerId, target, request,
          generation: ++generation, signal: lifetime.signal } });
      } catch (error) {
        if (lifetime.signal.aborted) return;
        console.warn("[computer-binding] Runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
        disconnect();
      }
    }
    const reconnect = () => { void connect(); };
    const stopConnection = useConnection.subscribe((next, prev) => {
      if (next.status !== prev.status || next.api !== prev.api || next.userId !== prev.userId || next.authGeneration !== prev.authGeneration
        || next.runtimeSlot !== prev.runtimeSlot || next.platformHost !== prev.platformHost || next.handle !== prev.handle) reconnect();
    });
    window.addEventListener("offline", disconnect);
    window.addEventListener("online", reconnect);
    reconnect();
    return () => {
      disconnect();
      stopConnection();
      window.removeEventListener("offline", disconnect);
      window.removeEventListener("online", reconnect);
    };
  }, [store, enabled, selection]);
  return <ComputerBindingContext.Provider value={enabled ? store : null}>{children}</ComputerBindingContext.Provider>;
}
