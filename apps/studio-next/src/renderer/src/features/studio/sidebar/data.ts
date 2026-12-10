import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { useSessionRowsBySource } from "@/platform/session-rows";
import { useWorkspace } from "@/platform/workspace";
import { useAgentNodes } from "@/features/agents/sessions";
import { isTerminalTab } from "@/features/terminals/actions";
import { listDirectory } from "@/features/terminals/api";
import { computerBase } from "@/features/terminals/events";
import { useFollowComputers } from "@/features/terminals/follow";
import { focusedLeaf, leaves } from "@/features/terminals/layout";
import { factsKey } from "@/features/terminals/model";
import { visibleFacts } from "@/features/terminals/sessions";
import { useTerminals } from "@/features/terminals/store";
import { useStudioComputers } from "../computers";
import { useFollowProjects, useProjectsStore } from "../projects";
import { assembleSidebarData, type OpenSplit } from "./assemble";
import { FIGMA_SIDEBAR_DATA } from "./fixture";
import type { SidebarData } from "./model";
import { useLocalSpaces } from "./spaces";

/**
 * Live `SidebarData`: every computer's terminals (events stream), agent nodes (Agents' poll), chats
 * (chat rows), projects, the open tabs' pane trees, the address-space names and the local spaces.
 * One assembly per change; the model and the view never fetch.
 */

const MAX_NAMES = 2_000;
const NAMES_DEBOUNCE_MS = 800;

/** `${computer}:${workspaceId}` → address-space name, from each computer's directory (read when its workspaces change). */
const useSpaceNames = create<{ names: Record<string, string>; merge(computer: string, entries: Record<string, string>): void }>((set, get) => ({
  names: {},
  merge(computer, entries) {
    const kept = Object.entries(get().names).filter(([key]) => !key.startsWith(`${computer}:`));
    const next = Object.fromEntries([...kept, ...Object.entries(entries)].slice(-MAX_NAMES));
    if (JSON.stringify(next) !== JSON.stringify(get().names)) set({ names: next });
  },
}));

function useFollowSpaceNames(workspacesKey: string): void {
  const client = useClient();
  useEffect(() => {
    if (!workspacesKey) return;
    const timer = setTimeout(() => {
      const byComputer = new Map<string, Set<string>>();
      for (const pair of workspacesKey.split(",")) {
        const [computer, workspace] = pair.split("|");
        if (!computer || !workspace || workspace === "local") continue;
        byComputer.set(computer, (byComputer.get(computer) ?? new Set()).add(workspace));
      }
      for (const computer of byComputer.keys()) {
        void computerBase(client, computer).then(listDirectory).then((entries) => {
          const names: Record<string, string> = {};
          for (const entry of entries) names[`${computer}:${entry.ref.workspaceId}`] = entry.space;
          useSpaceNames.getState().merge(computer, names);
        }, (error: unknown) => console.warn("[studio] space names unavailable", computer, error instanceof Error ? error.message : "unknown"));
      }
    }, NAMES_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [client, workspacesKey]);
}

/** Ticks every minute so "Idle 3d+" and ages move without a data change. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function useSidebarData(): { data: SidebarData; status: "loading" | "ready" | "error" } {
  const fixture = fixtureActive("figma");
  const { computers, status } = useStudioComputers();
  useFollowComputers();
  useFollowProjects(computers.filter((computer) => computer.health !== "offline" && computer.kind !== "this-mac").map((computer) => computer.slot));
  const factsMap = useTerminals((state) => state.facts);
  const layouts = useTerminals((state) => state.layouts);
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const nodes = useAgentNodes((state) => state.entries);
  const bySource = useSessionRowsBySource();
  const projects = useProjectsStore((state) => state.byComputer);
  const local = useLocalSpaces((state) => state.doc);
  const names = useSpaceNames((state) => state.names);
  const now = useMinute();

  const facts = useMemo(() => visibleFacts(factsMap), [factsMap]);
  const workspacesKey = useMemo(() => [...new Set(facts.map((entry) => `${entry.computer}|${entry.workspaceId}`))].sort().join(","), [facts]);
  useFollowSpaceNames(fixture ? "" : workspacesKey);

  const data = useMemo((): SidebarData => {
    if (fixture) return FIGMA_SIDEBAR_DATA;
    const activeTab = tabs.find((tab) => tab.id === activeTabId);
    const activeLayout = activeTab && isTerminalTab(activeTab) ? layouts[activeTab.id] : undefined;
    const shown = activeLayout ? focusedLeaf(activeLayout).target : null;
    const splits: OpenSplit[] = tabs.flatMap((tab) => {
      const layout = isTerminalTab(tab) ? layouts[tab.id] : undefined;
      const panes = layout ? leaves(layout.root) : [];
      return panes.length > 1 ? [{ shellTabId: tab.id, targets: panes.map((leaf) => leaf.target), active: tab.id === activeTabId }] : [];
    });
    return assembleSidebarData({
      computers, facts, nodes, projects, splits, local, now,
      chats: bySource.find((source) => source.sourceId === "chat")?.rows ?? [],
      spaceNames: names,
      activeKey: shown ? factsKey(shown.computer, shown.workspaceId, shown.tabId) : null,
    });
  }, [fixture, computers, facts, nodes, projects, layouts, tabs, activeTabId, bySource, local, names, now]);

  return { data, status: fixture ? "ready" : status };
}
