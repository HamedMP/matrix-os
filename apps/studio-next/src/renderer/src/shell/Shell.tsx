import { PanelRight } from "lucide-react";
import { memo, Suspense, useRef, type KeyboardEvent } from "react";
import { useClient } from "@/platform/client";
import type { Tab } from "@/platform/feature";
import { registry } from "@/platform/registry";
import { SessionRowsHost } from "@/platform/session-rows";
import { useThemeController } from "@/platform/theme";
import { useComputersRefresher } from "@/platform/use-computers";
import { configureTakeoverRails, useWorkspace } from "@/platform/workspace";
import { Button, EmptyState, GlyphIcon, IconButton, InfoTip } from "@matrix-os/studio-ui";
import { CommandPalette } from "./CommandPalette";
import { useCommandKeys } from "./commands";
import { ConfirmHost } from "./confirm";
import { useHostBridge } from "./host-bridge";
import { badgeText, panelWidth, resolvePanel, stripPanels, type StripPanel } from "./right-panels";
import { NotificationStack } from "./NotificationStack";
import { Rail } from "./Rail";
import { ShortcutSheet } from "./ShortcutSheet";
import { SIDEBAR_ID, SidebarResizer } from "./SidebarResizer";
import { StatusBar } from "./StatusBar";
import { TabBar } from "./TabBar";
import { Titlebar } from "./Titlebar";

configureTakeoverRails(registry.features.filter((feature) => feature.takeover).map((feature) => feature.id));

/** The rail's column (`w-10` in Rail). */
const RAIL_WIDTH = 40;

/**
 * The app frame (Figma 3b.13 / 3b.1 / 4.1): chrome with titlebar, rail and sidebar on the
 * left, the rounded main card (tab bar + workspace + optional right panel) on the right,
 * the status bar across the bottom. Hiding the sidebar keeps the titlebar across the top.
 * The sidebar's width follows its drag handle; only the left column re-renders while dragging.
 */
export function Shell() {
  const client = useClient();
  useThemeController();
  useComputersRefresher();
  useCommandKeys(client);
  useHostBridge(client);
  const sidebarOpen = useWorkspace((state) => state.sidebarOpen);

  return (
    <div className="flex h-full flex-col bg-surface-chrome">
      {sidebarOpen ? (
        <div className="flex min-h-0 flex-1">
          <LeftColumn />
          <MainCard />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <Titlebar width="full" />
          <div className="flex min-h-0 flex-1">
            <Rail />
            <MainCard flushTop />
          </div>
        </div>
      )}
      <StatusBar />
      <NotificationStack />
      <CommandPalette />
      <ShortcutSheet />
      <SessionRowsHost />
      {registry.overlays.map((Overlay, index) => <Suspense key={index} fallback={null}><Overlay /></Suspense>)}
      <ConfirmHost />
    </div>
  );
}

/** Titlebar, rail and sidebar at the sidebar's width, with the resize handle on its right edge. */
function LeftColumn() {
  const sidebarWidth = useWorkspace((state) => state.sidebarWidth);
  return (
    <div className="flex h-full shrink-0 flex-col" style={{ width: RAIL_WIDTH + sidebarWidth }}>
      <Titlebar width={RAIL_WIDTH + sidebarWidth} />
      <div className="relative flex min-h-0 flex-1">
        <MemoRail />
        <div className="flex h-full min-w-0 shrink-0 flex-col" style={{ width: sidebarWidth }}>
          <SidebarHost />
        </div>
        <SidebarResizer />
      </div>
    </div>
  );
}

const MemoRail = memo(Rail);

/** Memoized: dragging the handle changes the column's width, not the sidebar's content. */
const SidebarHost = memo(function SidebarHost() {
  const rail = useWorkspace((state) => state.rail);
  const feature = registry.features.find((candidate) => candidate.id === rail);
  const Sidebar = feature?.sidebar;
  return (
    <aside id={SIDEBAR_ID} aria-label={`${feature?.rail?.label ?? "Studio"} sidebar`} className="flex h-full min-w-0 flex-1 flex-col">
      {/* No spinner while a code-split sidebar loads: the column stays calm and empty for a frame. */}
      {Sidebar ? <Suspense fallback={null}><Sidebar /></Suspense> : null}
    </aside>
  );
});

const useTakeover = () => useWorkspace((state) => registry.features.find((feature) => feature.id === state.rail)?.takeover === true);

function MainCard({ flushTop = false }: { flushTop?: boolean }) {
  const takeover = useTakeover();
  return (
    <main className={`flex h-full min-w-0 flex-1 flex-col pr-1.5 ${flushTop ? "" : "pt-1.5"}`}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border-default bg-surface-base">
        {takeover ? null : <TabBar />}
        <div className="flex min-h-0 flex-1">
          <Workspace />
          {takeover ? null : <RightPanel />}
        </div>
      </div>
    </main>
  );
}

function Workspace() {
  const tabs = useWorkspace((state) => state.tabs);
  const activeTabId = useWorkspace((state) => state.activeTabId);
  const rail = useWorkspace((state) => state.rail);
  const home = registry.features.find((feature) => feature.id === rail)?.home
    ?? registry.features.find((feature) => feature.id === "studio")?.home;
  const Home = home;
  const takeover = useTakeover();
  // A tab's surface mounts the first time it is shown, then stays mounted (terminals keep their
  // sockets). Restored tabs that were never looked at cost nothing at start-up.
  const shown = useRef(new Set<string>());
  if (activeTabId && !takeover) shown.current.add(activeTabId);
  for (const id of shown.current) if (!tabs.some((tab) => tab.id === id)) shown.current.delete(id);
  return (
    <div className="relative flex min-w-0 flex-1 flex-col bg-surface-base">
      {tabs.map((tab) => {
        const active = tab.id === activeTabId && !takeover;
        if (!active && !shown.current.has(tab.id)) return null;
        return <TabPanel key={tab.id} tab={tab} active={active} />;
      })}
      {(takeover || !activeTabId) && Home ? <Suspense fallback={null}><Home /></Suspense> : null}
    </div>
  );
}

/**
 * One tab's surface. Memoized on (tab, active): a status change on one terminal re-renders that
 * terminal only, not every mounted xterm, chat transcript and file browser.
 */
const TabPanel = memo(function TabPanel({ tab, active }: { tab: Tab; active: boolean }) {
  const Surface = registry.surfaces.get(tab.kind)?.component;
  return (
    <section role="tabpanel" aria-label={tab.title} hidden={!active} className="min-h-0 flex-1 flex-col data-[on=true]:flex" data-on={active}>
      <Suspense fallback={null}>
        {Surface ? <Surface tab={tab} active={active} /> : <MissingSurface tab={tab} />}
      </Suspense>
    </section>
  );
});

/** A restored tab whose kind this build no longer has (a removed feature): say so and offer to close it. */
function MissingSurface({ tab }: { tab: Tab }) {
  return (
    <EmptyState
      className="m-auto"
      icon={PanelRight}
      title="This tab can’t open here"
      description={<span className="inline-flex items-center gap-1">This version of Studio has no “{tab.kind}” view.<InfoTip label="Why">It was saved by another version of Studio. Its work on the computer is untouched.</InfoTip></span>}
      actions={<Button size="sm" variant="outline" onClick={() => useWorkspace.getState().closeTab(tab.id)}>Close tab</Button>}
    />
  );
}

const STRIP = stripPanels(registry.rightPanels);

/**
 * The right panel (Figma 3b.14 `3097:51342`, 340 px): the icon strip of panel tabs (labels as
 * tooltips, a count on Changes) and the collapse button; panels outside the strip (Chat history)
 * show their title instead.
 */
function RightPanel() {
  const panelId = useWorkspace((state) => state.rightPanel);
  const toggle = useWorkspace((state) => state.toggleRightPanel);
  const show = useWorkspace((state) => state.showRightPanel);
  const tabsRef = useRef<HTMLDivElement>(null);
  const panel = resolvePanel(registry.rightPanels, panelId);
  if (!panelId || !panel) return null;
  const Panel = panel.component;
  const inStrip = STRIP.some((entry) => entry.id === panel.id);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = STRIP.findIndex((entry) => entry.id === panel.id);
    const next = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? STRIP.length - 1 : null;
    if (next === null || STRIP.length === 0) return;
    event.preventDefault();
    const target = STRIP[(next + STRIP.length) % STRIP.length]!;
    show(target.id);
    tabsRef.current?.querySelector<HTMLElement>(`[data-panel="${target.id}"]`)?.focus();
  };

  return (
    <aside aria-label={panel.title} style={{ width: panelWidth(panel) }} className="flex shrink-0 flex-col border-l border-border-default bg-surface-base">
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-border-default px-1.5">
        {inStrip ? (
          <div ref={tabsRef} role="tablist" aria-label="Panels" onKeyDown={onKeyDown} className="flex items-center gap-0.5">
            {STRIP.map((entry) => <StripTab key={entry.id} panel={entry} selected={entry.id === panel.id} onSelect={() => show(entry.id)} />)}
          </div>
        ) : (
          <span className="type-small-medium min-w-0 truncate pl-1.5 text-text-primary">{panel.title}</span>
        )}
        <span className="flex-1" />
        <IconButton icon={PanelRight} label="Hide panel" onClick={() => toggle()} />
      </div>
      <div role={inStrip ? "tabpanel" : undefined} aria-label={inStrip ? panel.title : undefined} className="min-h-0 flex-1 overflow-auto">
        <Suspense fallback={null}><Panel /></Suspense>
      </div>
    </aside>
  );
}

function StripTab({ panel, selected, onSelect }: { panel: StripPanel; selected: boolean; onSelect(): void }) {
  const count = panel.useCount?.() ?? null;
  const label = count ? `${panel.title} · ${count}` : panel.title;
  return (
    <IconButton
      label={label}
      role="tab"
      aria-selected={selected}
      aria-pressed={undefined}
      tabIndex={selected ? 0 : -1}
      data-panel={panel.id}
      active={selected}
      onClick={onSelect}
      className="relative"
    >
      <GlyphIcon glyph={panel.icon} size={14} />
      {count ? (
        <span aria-hidden className="type-overline absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-text-primary px-[3px] text-[9px] leading-none text-surface-base">
          {badgeText(count)}
        </span>
      ) : null}
    </IconButton>
  );
}
