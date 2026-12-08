import { useCallback, useMemo, useState } from "react";
import { useRegistry } from "../registry/create-registry.js";
import { sidebarPanes, visibleEntries, type SidebarPane } from "../registry/registries.js";
import { PaneErrorBoundary } from "./PaneErrorBoundary.js";

export interface RailPaneState {
  /** The rail item shown as active: the rail whose pane owns the sidebar, else "studio". */
  activeId: string;
  /** The registered pane that owns the shared sidebar slot, or null for the Computers pane. */
  pane: SidebarPane | null;
  /** Called with every rail selection: "studio" restores Computers; a rail with a visible pane takes the slot. */
  select: (railId: string) => void;
}

/**
 * Which pane owns Studio's shared sidebar slot (D37, R12). Owners register panes with
 * `registerSidebarPane({ railId, flag, component })`; a pane whose flag is off, or that is unregistered
 * while showing, falls back to the Computers pane.
 */
export function useRailPane(isFlagOn: (flag: string) => boolean): RailPaneState {
  const registered = useRegistry(sidebarPanes);
  const panes = useMemo(() => visibleEntries(registered, isFlagOn), [registered, isFlagOn]);
  const [selected, setSelected] = useState("studio");
  const pane = selected === "studio" ? null : panes.find((entry) => entry.railId === selected) ?? null;
  const select = useCallback((railId: string) => {
    if (railId === "studio") setSelected("studio");
    else if (panes.some((entry) => entry.railId === railId)) setSelected(railId);
  }, [panes]);
  return { activeId: pane ? selected : "studio", pane, select };
}

/** Renders a registered rail pane in the sidebar slot, isolated so a failing pane never blanks the shell. */
export function RailPaneHost({ pane }: { pane: SidebarPane }) {
  const Pane = pane.component;
  return (
    <aside className="st-rail-pane" aria-label={pane.title}>
      <PaneErrorBoundary key={pane.id} name={`sidebar-pane:${pane.id}`}>
        <Pane />
      </PaneErrorBoundary>
    </aside>
  );
}
