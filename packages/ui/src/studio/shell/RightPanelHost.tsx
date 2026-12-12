import { useRegistry } from "../registry/create-registry.js";
import { rightPanelTabs, visibleEntries } from "../registry/registries.js";
import { PageTabs } from "../primitives/PageTab.js";
import { PaneErrorBoundary } from "./PaneErrorBoundary.js";
import { EmptyState } from "./EmptyState.js";
import { PanelRight } from "lucide-react";

export interface RightPanelHostProps {
  tabId: string | null;
  onTabChange: (id: string) => void;
  width: number;
  isFlagOn: (flag: string) => boolean;
  onTabError?: (name: string, errorName: string) => void;
}

/** Right panel host `3097:51487`: registered tabs (Files, Changes, Search, Browser), each behind its own boundary. */
export function RightPanelHost({ tabId, onTabChange, width, isFlagOn, onTabError }: RightPanelHostProps) {
  const tabs = visibleEntries(useRegistry(rightPanelTabs), isFlagOn);
  const active = tabs.find((tab) => tab.id === tabId) ?? tabs[0] ?? null;
  return (
    <aside className="st-right-panel" style={{ ["--st-right-w" as string]: `${width}px` }} aria-label="Right panel">
      {tabs.length > 0 ? (
        <div className="st-right-panel-tabs">
          <PageTabs label="Right panel" value={active?.id ?? ""} onChange={onTabChange} items={tabs.map((tab) => ({ id: tab.id, label: tab.label }))} />
        </div>
      ) : null}
      <div className="st-right-panel-body">
        {active ? (
          <PaneErrorBoundary key={active.id} name={`right-panel:${active.id}`} onError={onTabError}>
            <active.component />
          </PaneErrorBoundary>
        ) : (
          <EmptyState icon={PanelRight} title="Nothing here yet" description="Files, changes and previews appear here when they are available." />
        )}
      </div>
    </aside>
  );
}
