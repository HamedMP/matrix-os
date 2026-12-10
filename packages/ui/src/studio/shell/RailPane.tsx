import { useCallback, useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { useRegistry } from "../registry/create-registry.js";
import { sidebarPanes, visibleEntries, type SidebarPane } from "../registry/registries.js";
import { PaneErrorBoundary } from "./PaneErrorBoundary.js";
import { useStudioMode } from "./studio-mode.js";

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
  const { mode } = useStudioMode();
  const visible = useMemo(() => visibleEntries(registered, isFlagOn), [registered, isFlagOn]);
  // Simple mode (section 52): the Studio rail shows the registered Simple pane; every other rail keeps its own.
  const panes = useMemo(() => visible.filter((entry) => entry.mode !== "simple"), [visible]);
  const simplePane = mode === "simple" ? visible.find((entry) => entry.mode === "simple" && entry.railId === "studio") ?? null : null;
  const [selected, setSelected] = useState("studio");
  const pane = selected === "studio" ? simplePane : panes.find((entry) => entry.railId === selected) ?? null;
  const select = useCallback((railId: string) => {
    if (railId === "studio") setSelected("studio");
    else if (panes.some((entry) => entry.railId === railId)) setSelected(railId);
  }, [panes]);
  return { activeId: pane && pane.mode !== "simple" ? selected : "studio", pane, select };
}

/** Figma 31.1 sidebar footer: the shell's way back from Simple mode. */
function SimpleModeFooter() {
  const { setMode } = useStudioMode();
  return (
    <div className="st-simple-footer">
      <Sparkles aria-hidden strokeWidth={1.75} />
      <span className="st-simple-footer-label">Simple mode</span>
      <button type="button" className="st-simple-footer-switch" onClick={() => setMode("studio")}>Switch to Studio</button>
    </div>
  );
}

/**
 * D68: when the active tab changes to one whose surface declares a home rail, select that rail, so its
 * navigation shows in Studio's sidebar however the tab was opened (palette, link, tab switch, restore).
 * It runs on activation only: a later manual rail choice stands until another tab is activated.
 * `select` already ignores a rail whose pane is unavailable under the current flags; `isRailShown`
 * lets the host skip a rail that is not on the rail (unpinned, or hidden by default; D66). The sidebar's
 * collapsed state is never touched.
 *
 * Returns that skipped home rail while it applies: from activation until the owner picks another rail item
 * (`selectedId` changes). The host passes it to the Rail, which lights More for it (Figma 3e.5: Tasks from
 * Schedules lights More, not Schedules).
 */
export function useFollowTabRail(activeTabId: string | null, railId: string | null, select: (railId: string) => void, isRailShown?: (railId: string) => boolean, selectedId?: string): string | null {
  const [skipped, setSkipped] = useState<{ railId: string; selectedId: string | undefined } | null>(null);
  useEffect(() => {
    if (!activeTabId || !railId) { setSkipped(null); return; }
    if (isRailShown && !isRailShown(railId)) { setSkipped({ railId, selectedId }); return; }
    setSkipped(null);
    select(railId);
    // Only activation (tab id or its rail) re-selects; a new `select`/`isRailShown`/`selectedId` must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId, railId]);
  return skipped && skipped.selectedId === selectedId ? skipped.railId : null;
}

/** Renders a registered rail pane in the sidebar slot, isolated so a failing pane never blanks the shell. */
export function RailPaneHost({ pane }: { pane: SidebarPane }) {
  const Pane = pane.component;
  return (
    <aside className="st-rail-pane" aria-label={pane.title}>
      <PaneErrorBoundary key={pane.id} name={`sidebar-pane:${pane.id}`}>
        <Pane />
      </PaneErrorBoundary>
      {pane.mode === "simple" ? <SimpleModeFooter /> : null}
    </aside>
  );
}
