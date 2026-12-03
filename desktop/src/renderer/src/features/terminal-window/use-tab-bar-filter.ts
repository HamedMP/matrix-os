// Which opened tabs the tab bar shows: those whose terminals still exist and,
// with a machine or space chosen, only the ones that belong to it.
import { useCallback, useMemo } from "react";
import type { TerminalSidebarRow } from "@matrix-os/ui/terminal-status-sidebar";
import type { HerdrLayout } from "../../../../shared/herdr-layouts";
import { hasHerdrLayout, herdrSpaceLabelOf } from "./herdr-pane-tabs";
import type { SidebarFilter } from "./TerminalWindowSidebar";
import type { OpenTab } from "./use-open-tabs";
import { sshMachineId } from "./use-terminal-status";

const machineOf = (key: string) => key.slice(0, Math.max(0, key.indexOf("|")));

export function useTabBarFilter(options: {
  rows: readonly TerminalSidebarRow[];
  /** The rows the filter leaves, as the agents list shows them. */
  visibleRows: readonly TerminalSidebarRow[];
  filter: SidebarFilter | null;
  layouts: readonly HerdrLayout[];
  listed(machineId: string): boolean;
}) {
  const { rows, visibleRows, filter, layouts, listed } = options;
  const rowKeys = useMemo(() => new Set(rows.map((row) => row.key)), [rows]);
  /** Whether a terminal still exists, or `null` while its machine's list is incomplete. */
  const exists = useCallback((key: string) => {
    if (rowKeys.has(key)) return true;
    return listed(machineOf(key)) ? false : null;
  }, [listed, rowKeys]);

  /** The tabs of the chosen machine or space. Out of reach, a machine's terminals count where Herdr last had them. */
  const shownTabs = useCallback((tabs: readonly OpenTab[]): readonly OpenTab[] => {
    if (!filter) return tabs;
    const visible = new Set(visibleRows.map((row) => row.key));
    const herdr = layouts.some((layout) => hasHerdrLayout(layout) && sshMachineId(layout.machine) === filter.machineId);
    const belongs = (key: string) => visible.has(key) || (herdr && exists(key) === null && machineOf(key) === filter.machineId
      && (!filter.space || herdrSpaceLabelOf(layouts, key) === filter.space));
    return tabs.filter((tab) => tab.terminals.some(belongs));
  }, [exists, filter, layouts, visibleRows]);

  return { exists, shownTabs };
}
