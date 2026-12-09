import { Terminal } from "lucide-react";
import { useMemo } from "react";
import type { SessionRow } from "@/platform/feature";
import { fixtureActive } from "@/platform/launch";
import { useWorkspace } from "@/platform/workspace";
import { openTerminal } from "./actions";
import { useFollowComputers } from "./follow";
import { focusedLeaf } from "./layout";
import { factsKey, metaOf, statusOf, titleOf, type TerminalFacts } from "./model";
import { useTerminals } from "./store";

/** Live terminals, plus ended ones the person has not looked at yet. */
export function visibleFacts(all: Record<string, TerminalFacts>): TerminalFacts[] {
  return Object.values(all)
    .filter((facts) => facts.state === "live" || facts.unseenDone || (facts.exitCode != null && facts.exitCode !== 0))
    .sort((a, b) => a.computer.localeCompare(b.computer) || a.workspaceId.localeCompare(b.workspaceId) || (a.order ?? 1e9) - (b.order ?? 1e9) || a.name.localeCompare(b.name));
}

/** Terminal rows for the Studio "All computers" tree (computer → project → terminal). */
export function useTerminalRows(): readonly SessionRow[] {
  useFollowComputers();
  const facts = useTerminals((state) => state.facts);
  const layouts = useTerminals((state) => state.layouts);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const fixture = fixtureActive("figma");
  return useMemo(() => {
    if (fixture) return [];
    const activeLayout = activeTabId ? layouts[activeTabId] : undefined;
    const shown = activeLayout ? focusedLeaf(activeLayout).target : null;
    const now = Date.now();
    return visibleFacts(facts).map((entry): SessionRow => {
      const meta = metaOf(entry, now);
      const target = { computer: entry.computer, workspaceId: entry.workspaceId, tabId: entry.tabId };
      return {
        id: entry.key,
        computer: entry.computer,
        ...(entry.projectId ? { project: { id: `${entry.computer}:${entry.projectId}`, name: entry.projectId, letter: entry.projectId.charAt(0).toLowerCase() } } : {}),
        icon: Terminal,
        title: titleOf(entry),
        status: statusOf(entry),
        meta: meta.text,
        ...(meta.tone ? { metaTone: meta.tone } : {}),
        selected: shown ? factsKey(shown.computer, shown.workspaceId, shown.tabId) === entry.key : false,
        open: (ctx) => openTerminal(ctx, target),
      };
    });
  }, [facts, layouts, activeTabId, fixture]);
}
