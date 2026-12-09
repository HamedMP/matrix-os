import { splitMasterScope, type ChatMasterScope } from "@matrix-os/contracts";
import { useEffect } from "react";
import { fixtureActive } from "@/platform/launch";
import { useWorkspace } from "@/platform/workspace";
import type { Tab } from "@/platform/feature";

/**
 * The master chat (5.1, `3060:17209`): one chat per owner and scope that sees every computer and
 * project. It is the first tab of every window ("Matrix · global"), opened before anything else
 * loads; the scope switch in its header moves it to one computer or one project.
 */
export const MASTER_TAB_ID = "chat-master";

export function masterTabTitle(scope: string, labels: { computer?: string; project?: string } = {}): string {
  const [kind, ref] = splitMasterScope(scope as ChatMasterScope);
  if (kind === "global") return "Matrix · global";
  return `Matrix · ${kind === "computer" ? labels.computer ?? ref : labels.project ?? ref}`;
}

export const isMasterTab = (tab: Pick<Tab, "kind" | "params">) => tab.kind === "chat" && typeof tab.params.master === "string";

/** Puts the master chat first: adds it when missing, moves it to the front when it isn't. */
export function ensureMasterTabFirst(): void {
  const state = useWorkspace.getState();
  const existing = state.tabs.find(isMasterTab);
  if (existing) {
    if (state.tabs[0]?.id !== existing.id) useWorkspace.setState({ tabs: [existing, ...state.tabs.filter((tab) => tab.id !== existing.id)] });
    return;
  }
  const master: Tab = { id: MASTER_TAB_ID, kind: "chat", title: masterTabTitle("global"), computer: "primary", params: { master: "global" } };
  useWorkspace.setState({ tabs: [master, ...state.tabs], activeTabId: state.activeTabId ?? master.id });
}

/**
 * Overlay: runs once per window. Captures (`?fixture=…`) keep the drawn tab bar, except
 * `?fixture=figma&chat=master`, which opens the 5.1 DESIGN FIXTURE in front.
 */
export function MasterTabBoot() {
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    if (fixtureActive("figma") && query.get("chat") === "master") {
      const state = useWorkspace.getState();
      const master: Tab = { id: MASTER_TAB_ID, kind: "chat", title: masterTabTitle("global"), computer: "primary", params: { master: "global", fixture: true } };
      useWorkspace.setState({ tabs: [master, ...state.tabs.filter((tab) => tab.id !== MASTER_TAB_ID)], activeTabId: master.id });
      return;
    }
    if (fixtureActive("figma") || query.has("fixture")) return;
    ensureMasterTabFirst();
  }, []);
  return null;
}
