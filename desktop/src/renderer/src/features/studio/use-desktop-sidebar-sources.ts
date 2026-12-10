import { useCallback, useEffect, useMemo, useState } from "react";
import { parseSidebarHerdr, sidebarSplitsFromPaneTabs, useSidebarAgents, type SidebarHerdrInventory, type SidebarSplitSource } from "@matrix-os/ui/studio";
import type { SharedAgentsInbox } from "@matrix-os/ui/agents";
import { readStudioHerdrInventory, useStudioPaneTrees } from "../../lib/studio-terminal-host";

/** Herdr rarely changes shape; a 404 (import off) stops polling. */
const HERDR_REFRESH_MS = 30_000;
const NO_HERDR: SidebarHerdrInventory = { herdr: null, terminals: [] };

/**
 * Electron's shared Agents inbox, loaded only with the Agents flag; null while off or loading. The sidebar's agent rows
 * and the Inbox's Approve read it.
 */
export function useDesktopAgentsInbox(enabled: boolean): SharedAgentsInbox | null {
  const [shared, setShared] = useState<SharedAgentsInbox | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    import("../agents/shared").then((module) => { if (live) setShared(module.desktopAgentsInbox); }, (error: unknown) => {
      console.warn("[studio] sidebar agents unavailable:", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { live = false; };
  }, [enabled]);
  return enabled ? shared : null;
}

/**
 * Sidebar option A slice 2, Electron: WS-4 agent nodes from the shared Agents inbox (`useDesktopAgentsInbox`), every
 * runtime slot keyed as the sidebar's `computer:<slot>`.
 */
export function useDesktopSidebarAgents(shared: SharedAgentsInbox | null) {
  const computerIdFor = useCallback((runtimeSlot: string) => `computer:${runtimeSlot}`, []);
  return useSidebarAgents(shared, computerIdFor);
}

/** The Studio tabs the user split (studio-pane-trees; in memory, no network). */
export function useDesktopSidebarSplits(): SidebarSplitSource[] {
  const trees = useStudioPaneTrees((state) => state.trees);
  return useMemo(() => sidebarSplitsFromPaneTabs(trees), [trees]);
}

/** The current computer's Herdr inventory; nothing (no error) while it 404s. `scope` restarts it on a computer switch. */
export function useDesktopSidebarHerdr(scope: string | null): SidebarHerdrInventory {
  const [inventory, setInventory] = useState<SidebarHerdrInventory>(NO_HERDR);
  useEffect(() => {
    if (!scope) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      const { discovered, adopted } = await readStudioHerdrInventory();
      if (!live) return;
      const next = parseSidebarHerdr(discovered, adopted);
      setInventory(next.herdr || next.terminals.length > 0 ? next : NO_HERDR);
      if (next.herdr) timer = setTimeout(() => { void load(); }, HERDR_REFRESH_MS);
    };
    void load();
    return () => { live = false; if (timer) clearTimeout(timer); setInventory(NO_HERDR); };
  }, [scope]);
  return inventory;
}
