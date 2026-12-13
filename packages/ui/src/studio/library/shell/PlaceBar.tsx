import { Columns2, List, PanelLeft, PanelLeftOpen, PanelTop, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { Icon, Row, TabStrip, type TabItem } from "../ui";

export interface PlaceBarProps {
  tabs: readonly TabItem[];
  sessionTabs?: readonly TabItem[];
  toggleSidebar: () => void;
  collapsed: boolean;
  onMoveTab: (id: string, dest: string) => void;
  onOpenPlace: (anchor: HTMLElement) => void;
  onNewSession: (anchor: HTMLElement) => void;
  onSearch: (anchor: HTMLElement) => void;
  onSplit?: () => void;
  onTogglePlaces: () => void;
  placesVisible: boolean;
  overviewLabel?: string;
  onOverview: () => void;
  detached?: boolean;
  pageLabel?: string;
  modifier: string;
  showHints?: boolean;
  chrome?: ReactNode;
}

export function PlaceBar({ tabs, sessionTabs, toggleSidebar, collapsed, onMoveTab, onOpenPlace, onNewSession, onSearch,
  onSplit, onTogglePlaces, placesVisible, overviewLabel, onOverview, detached, pageLabel, modifier, showHints, chrome }: PlaceBarProps) {
  const strip = sessionTabs ?? tabs;
  const showTabs = placesVisible || sessionTabs;
  return <div className="st-lib-tabs">
    {chrome}
    <Icon cls={collapsed && !detached ? undefined : "st-lib-mobile-sidebar"} icon={PanelLeft} label="Expand sidebar" action={toggleSidebar} />
    {!showTabs && overviewLabel && <Row className="st-lib-scope-tab" onClick={onOverview}>{overviewLabel}</Row>}
    {showTabs && <TabStrip label={sessionTabs ? "Session tabs" : "Open places"} items={strip}
      hintKind="place" showHints={showHints} modifier={modifier} onMoveTab={onMoveTab}
      trailing={pageLabel && <span className="st-lib-current-page">{pageLabel}</span>} />}
    {showTabs && !detached && <Icon icon={Plus} label="Open place" onClick={event => onOpenPlace(event.currentTarget)} />}
    <span className="st-lib-spacer" />
    {(collapsed || detached) && <Icon icon={Plus} label="New session" onClick={event => onNewSession(event.currentTarget)} />}
    <Icon icon={detached && collapsed ? PanelLeftOpen : PanelTop}
      label={detached ? (collapsed ? "Move tabs to left" : "Move tabs to top") : (placesVisible ? "Use single place" : "Use place tabs")}
      aria-pressed={detached ? undefined : placesVisible} action={onTogglePlaces} />
    <Icon icon={List} label="Find any session" onClick={event => onSearch(event.currentTarget)} />
    <Icon icon={Columns2} label="Split pane" disabled={!onSplit} action={onSplit} />
  </div>;
}
