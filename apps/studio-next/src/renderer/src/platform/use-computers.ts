import type { MatrixClient } from "@matrix-os/client";
import { useEffect } from "react";
import { create } from "zustand";
import { useClient } from "./client";
import { toStudioComputers, type StudioComputer } from "./computers";
import { FIGMA_COMPUTERS } from "./fixtures";
import { fixtureActive } from "./launch";

const REFRESH_MS = 30_000;

interface ComputersState {
  computers: StudioComputer[];
  status: "loading" | "ready" | "error";
  refresh(client: MatrixClient): Promise<void>;
}

let inflight: Promise<void> | null = null;

/** One shared inventory for every consumer; refreshed on mount, focus and every 30 s. */
export const useComputersStore = create<ComputersState>((set) => ({
  computers: fixtureActive("figma") ? FIGMA_COMPUTERS : [],
  status: fixtureActive("figma") ? "ready" : "loading",
  refresh(client) {
    if (fixtureActive("figma")) return Promise.resolve();
    inflight ??= (async () => {
      try {
        const items = [];
        let after: string | undefined;
        // Bounded: 5 pages of the platform's page size is far beyond any owner's fleet.
        for (let page = 0; page < 5; page += 1) {
          const result = await client.computers.list(after ? { after } : {});
          items.push(...result.items);
          if (!result.nextCursor) break;
          after = result.nextCursor;
        }
        set({ computers: toStudioComputers(items), status: "ready" });
      } catch (error: unknown) {
        console.error("[studio] computers.list failed", error);
        set((state) => ({ status: state.computers.length ? "ready" : "error" }));
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  },
}));

/**
 * Keeps the inventory fresh: once on mount, on window focus and every 30 s. The shell mounts it
 * once; `useComputers()` only reads, so a tab strip of 60 tabs is not 60 timers and focus handlers.
 */
export function useComputersRefresher(): void {
  const client = useClient();
  useEffect(() => {
    const refresh = () => void useComputersStore.getState().refresh(client);
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [client]);
}

export function useComputers(): { computers: readonly StudioComputer[]; status: ComputersState["status"]; refresh(): Promise<void> } {
  const client = useClient();
  const computers = useComputersStore((state) => state.computers);
  const status = useComputersStore((state) => state.status);
  // Read-only: the shell's one refresher keeps the inventory current. A consumer outside the
  // shell (tests, gallery) still gets a first load; `inflight` dedupes it.
  useEffect(() => {
    if (useComputersStore.getState().status === "loading") void useComputersStore.getState().refresh(client);
  }, [client]);
  return { computers, status, refresh: () => useComputersStore.getState().refresh(client) };
}
