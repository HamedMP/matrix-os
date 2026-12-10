import { useRef, useState, type PointerEvent } from "react";
import { PanelRight } from "lucide-react";
import { useRegistry } from "../registry/create-registry.js";
import { rightPanelTabs, visibleEntries, type RightPanelContext, type RightPanelTab } from "../registry/registries.js";
import { IconButton } from "../primitives/IconButton.js";
import { clampRightPanelWidth } from "../model/layout.js";
import { PageTabs } from "../primitives/PageTab.js";
import { PaneErrorBoundary } from "./PaneErrorBoundary.js";
import { EmptyState } from "./EmptyState.js";

export interface RightPanelHostProps {
  tabId: string | null;
  onTabChange: (id: string) => void;
  width: number;
  /** Committed once on release; while dragging only a ghost line moves, so tab content never reflows. */
  onWidthChange?: (width: number) => void;
  isFlagOn: (flag: string) => boolean;
  /** Passed to every registered tab; changes with the active tab (D22). */
  context: RightPanelContext;
  onTabError?: (name: string, errorName: string) => void;
  /** The strip's close X (Figma 83.7); hidden when absent. */
  onClose?: () => void;
}

/**
 * A tab's count after its label, from the tab's own hook (one component per tab, so hook order stays stable). The
 * prop has a hook name on purpose: a prop called `use` collides with React's `use()` under the React Compiler.
 */
function TabCount({ useTabCount, context }: { useTabCount: NonNullable<RightPanelTab["useCount"]>; context: RightPanelContext }) {
  const count = useTabCount(context);
  return count ? <span className="st-page-tab-count" aria-hidden>{count}</span> : null;
}

/**
 * Right panel host `3097:51487` (R41): a sibling of the tabs, not a window. Registered tabs (Files,
 * Changes, Search, Browser preview), each behind its own error boundary; width 240–560.
 */
export function RightPanelHost({ tabId, onTabChange, width, onWidthChange, isFlagOn, context, onTabError, onClose }: RightPanelHostProps) {
  const tabs = visibleEntries(useRegistry(rightPanelTabs), isFlagOn);
  const active = tabs.find((tab) => tab.id === tabId) ?? tabs[0] ?? null;
  const start = useRef<{ x: number; width: number } | null>(null);
  const [ghost, setGhost] = useState<number | null>(null);
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setGhost(clampRightPanelWidth(start.current.width - (event.clientX - start.current.x)));
  };
  const finish = (commit: boolean) => {
    if (commit && ghost !== null) onWidthChange?.(ghost);
    start.current = null;
    setGhost(null);
  };
  return (
    <aside className="st-right-panel" style={{ ["--st-right-w" as string]: `${width}px` }} aria-label="Right panel">
      {onWidthChange ? (
        <div
          className="st-right-panel-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize right panel"
          aria-valuenow={width}
          aria-valuemin={240}
          aria-valuemax={560}
          tabIndex={0}
          data-dragging={ghost !== null ? "true" : undefined}
          onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); start.current = { x: event.clientX, width }; }}
          onPointerMove={onPointerMove}
          onPointerUp={() => finish(true)}
          onPointerCancel={() => finish(false)}
          onLostPointerCapture={() => finish(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") onWidthChange(clampRightPanelWidth(width + 16));
            if (event.key === "ArrowRight") onWidthChange(clampRightPanelWidth(width - 16));
          }}
        />
      ) : null}
      {ghost !== null ? <div className="st-right-panel-ghost" style={{ width: ghost }} aria-hidden /> : null}
      {tabs.length > 0 || onClose ? (
        <div className="st-right-panel-tabs">
          {/* Figma 3b.14's icon row (t1jb: text tabs wrapped at six tabs); 83.7's count stays as the badge. */}
          <PageTabs label="Right panel" variant="icon" value={active?.id ?? ""} onChange={onTabChange}
            items={tabs.map((tab) => ({ id: tab.id, label: tab.label, icon: tab.icon, badge: tab.useCount ? <TabCount key={tab.id} useTabCount={tab.useCount} context={context} /> : undefined }))} />
          {onClose ? <IconButton icon={PanelRight} label="Collapse right panel" className="st-right-panel-close" onClick={onClose} /> : null}
        </div>
      ) : null}
      <div className="st-right-panel-body">
        {active ? (
          <PaneErrorBoundary key={active.id} name={`right-panel:${active.id}`} onError={onTabError}>
            <active.component context={context} />
          </PaneErrorBoundary>
        ) : (
          <EmptyState icon={PanelRight} title="Nothing here yet" description="Files, changes and previews appear here when they are available." />
        )}
      </div>
    </aside>
  );
}
