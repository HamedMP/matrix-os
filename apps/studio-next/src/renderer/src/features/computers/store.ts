import { useEffect } from "react";
import { create } from "zustand";
import { fixtureActive } from "@/platform/launch";
import { createComputeApi, type ComputeApi, type ComputeNode } from "./api";
import { FIXTURE_NODES } from "./fixtures";

/** One API for the feature; tests build their own with a fake fetcher. */
export const computeApi: ComputeApi = createComputeApi();

const REFRESH_MS = 15_000;

interface NodesState {
  nodes: ComputeNode[];
  status: "loading" | "ready" | "error";
  refresh(): Promise<void>;
}

let inflight: Promise<void> | null = null;

/** Machines paired with matrix-node (platform `/api/auth/compute-nodes/studio`), shared by every computers view. */
export const useNodesStore = create<NodesState>((set) => ({
  nodes: fixtureActive("figma-nodes") ? FIXTURE_NODES : [],
  status: fixtureActive("figma-nodes") || fixtureActive("figma") ? "ready" : "loading",
  refresh() {
    if (fixtureActive("figma-nodes") || fixtureActive("figma")) return Promise.resolve();
    inflight ??= (async () => {
      try {
        set({ nodes: await computeApi.listNodes(), status: "ready" });
      } catch (error: unknown) {
        console.warn("[computers] node list failed", error instanceof Error ? error.message : "unknown");
        set((state) => ({ status: state.nodes.length ? "ready" : "error" }));
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  },
}));

export function useComputeNodes(): Pick<NodesState, "nodes" | "status" | "refresh"> {
  const nodes = useNodesStore((state) => state.nodes);
  const status = useNodesStore((state) => state.status);
  useEffect(() => {
    const refresh = () => void useNodesStore.getState().refresh();
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return { nodes, status, refresh: () => useNodesStore.getState().refresh() };
}
