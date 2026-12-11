"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { parseSidebarHerdr, useSidebarAgents, type SidebarHerdrInventory, type SidebarSplitSource } from "@matrix-os/ui/studio";
import type { SharedAgentsInbox } from "@matrix-os/ui/agents";
import { currentDocumentSlot } from "@/lib/agent-terminal-open";
import { webTerminalInventoryKey, type HostedWebTerminalBinding } from "@/lib/web-terminal-binding";
import { readStudioHerdrInventory } from "@/lib/studio-terminal-host";
import { allWebPaneSplits, useWebPaneSnapshots } from "@/lib/studio-host-stores";

/** Herdr rarely changes shape; a 404 (import off) stops polling. */
const HERDR_REFRESH_MS = 30_000;
const NO_HERDR: SidebarHerdrInventory = { herdr: null, terminals: [] };

/**
 * The Web surfaces' shared Agents inbox, loaded only with the Agents flag (so Studio without it starts no inventory);
 * null while off or loading. The sidebar's agent rows and the Inbox's Approve read it.
 */
export function useWebAgentsInbox(enabled: boolean): SharedAgentsInbox | null {
  const [shared, setShared] = useState<SharedAgentsInbox | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    import("../agents/shared").then((module) => { if (live) setShared(module.webAgentsInbox); }, (error: unknown) => {
      console.warn("[studio] sidebar agents unavailable:", error instanceof Error ? error.name : "UnknownError");
    });
    return () => { live = false; };
  }, [enabled]);
  return enabled ? shared : null;
}

/** This document's runtime slot ("primary" while server rendering). */
export const webDocumentSlot = () => (typeof window === "undefined" ? "primary" : currentDocumentSlot());

/**
 * Sidebar option A slice 2, Web: WS-4 agent nodes from the shared Agents inbox (`useWebAgentsInbox`), keyed to this
 * document's computer as `primaryId` and others as `computer:<slot>`.
 */
export function useWebSidebarAgents(shared: SharedAgentsInbox | null, primaryId: string) {
  const slot = webDocumentSlot();
  const computerIdFor = useCallback((runtimeSlot: string) => (runtimeSlot === slot ? primaryId : `computer:${runtimeSlot}`), [slot, primaryId]);
  return useSidebarAgents(shared, computerIdFor);
}

/** The Web Terminal windows' split tabs (read-only pane snapshots; no network). */
export function useWebSidebarSplits(): SidebarSplitSource[] {
  const windows = useWebPaneSnapshots((state) => state.windows);
  const order = useWebPaneSnapshots((state) => state.order);
  return useMemo(() => allWebPaneSplits(windows, order), [windows, order]);
}

/** This computer's Herdr inventory: discovered sessions and adopted workspaces; nothing (no error) while it 404s. */
export function useWebSidebarHerdr(binding?: HostedWebTerminalBinding | null, bindingRequired = false): SidebarHerdrInventory {
  const enabled = !!binding || !bindingRequired;
  const query = useQuery({
    queryKey: webTerminalInventoryKey("web-studio-herdr", binding),
    enabled,
    queryFn: async ({ signal }) => {
      const { discovered, adopted } = await readStudioHerdrInventory(binding, signal);
      return parseSidebarHerdr(discovered, adopted);
    },
    refetchInterval: (state) => (state.state.data?.herdr ? HERDR_REFRESH_MS : false),
    refetchIntervalInBackground: false,
    retry: false,
  });
  return enabled ? query.data ?? NO_HERDR : NO_HERDR;
}
