import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, Plus, Terminal } from "lucide-react";
import { Button } from "@matrix-os/ui";
import { DesktopComputerBindingProvider } from "../settings/DesktopComputerBindingProvider";
import {
  buildCurrentComputer, buildSessionTree, EmptyState, fleetHealth, FleetStatus, isTypingTarget, Rail, resolveTabSurface, ShellLayout,
  ShortcutSheet, StatusBar, StudioSidebar, TabBar, tabSurfaces, Titlebar, useRegistry, ViewSwitcher, useStudioRootAttributes, visibleEntries,
  type SidebarRow,
} from "@matrix-os/ui/studio";
import type { ClientViewMode } from "@matrix-os/contracts/studio";
import { useTabs, type Tab } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useShellSessions } from "../../stores/shell-sessions";
import { mergeTerminalAgentStatus } from "@matrix-os/ui/terminal-agents";
import { useTerminalAgentEvents } from "../../stores/terminal-agent-events";
import { useUi } from "../../stores/ui";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { useDesktopSchedulesComputer } from "../schedules/schedules-studio";
import { desktopTabViews } from "./desktop-tab-views";
import { StudioSurfacePane } from "./StudioSurfacePane";
import { activateStudioTab, activateStudioTabByNumber, closeStudioTab, isNativeEmbedTab, useStudioTabsView, visibleStudioTabs, sidebarKeyForTab } from "./studio-actions";
import { desktopStudioMaterial, useDesktopFlagLookup, useDesktopStudioGate } from "./use-desktop-studio-flags";

const REFRESH_MS = 30_000;

function useCurrentComputerData() {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const handle = useConnection((s) => s.handle);
  const computers = useRuntimeComputers((s) => s.computers);
  const shells = useShellSessions((s) => s.sessions);
  // Live agent facts arrive in their own store; merge them as the Terminals page does, so an agent that
  // starts working or needs help shows in the sidebar at once.
  const agentTabs = useTerminalAgentEvents((s) => s.tabs);
  const sessions = useMemo(() => mergeTerminalAgentStatus(shells, agentTabs), [shells, agentTabs]);
  const projects = useBoard((s) => s.projects);
  useEffect(() => {
    if (!api) return;
    const refresh = () => {
      void useShellSessions.getState().load(api);
      void useBoard.getState().loadProjects(api);
    };
    refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [api]);
  const label = computers.find((c) => c.runtimeSlot === runtimeSlot)?.label ?? (handle ? "Main computer" : "This computer");
  const kind = computers.find((c) => c.runtimeSlot === runtimeSlot)?.kind === "owned" ? "owned" as const : "matrix" as const;
  // `name` is the terminal address (the open key); the user's name for it is `subtitle`.
  const namedSessions = useMemo(() => sessions.map((s) => ({ ...s, title: s.subtitle })), [sessions]);
  return { label, kind, runtimeSlot: runtimeSlot ?? "primary", namedSessions, projects, connected: Boolean(api) };
}

export interface DesktopStudioRootProps {
  onViewChange: (mode: ClientViewMode) => void;
  /** A renderer overlay (palette, dialog) is open: native app views step back so they cannot cover it. */
  overlayOpen?: boolean;
}

/**
 * Studio on Electron Desktop for the current computer (spec 2781 A3). Shares Electron's tab workspace,
 * so Desktop ↔ Canvas ↔ Studio keeps every open chat, terminal and app (R26).
 */
export function DesktopStudioRoot({ onViewChange, overlayOpen = false }: DesktopStudioRootProps) {
  const isFlagOn = useDesktopFlagLookup();
  const layout = useStudioShell((s) => s.layout);
  const setLayout = useStudioShell((s) => s.setLayout);
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  const hidden = useStudioTabsView((s) => s.hidden);
  const status = useConnection((s) => s.status);
  const data = useCurrentComputerData();
  const [selection, setSelection] = useState<"all" | string>("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  useStudioRootAttributes(true, "system", desktopStudioMaterial());

  // A tab hidden by ⌘W that comes back through ⌘⇧T, the palette or a link shows again in the strip.
  // Native app pages paint above the renderer; the sheet takes the overlay lease so they hide while it is open.
  useEffect(() => {
    if (!sheetOpen) return;
    useUi.getState().acquireRendererOverlay();
    return () => useUi.getState().releaseRendererOverlay();
  }, [sheetOpen]);

  // On mount the active tab always shows: it may have been reopened while Desktop or Canvas was on screen.
  const previousActive = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    // Only a new focus action shows a hidden tab; closing the last tab must not bring it straight back.
    if (activeTabId !== previousActive.current && activeTabId && useStudioTabsView.getState().hidden.includes(activeTabId)) {
      useStudioTabsView.getState().show(activeTabId);
    }
    previousActive.current = activeTabId;
  }, [activeTabId]);

  useEffect(() => {
    useStudioTabsView.getState().setMounted(true);
    return () => useStudioTabsView.getState().setMounted(false);
  }, []);

  const computerId = `computer:${data.runtimeSlot}`;
  useDesktopSchedulesComputer(selection === "all" ? computerId : selection);
  const connection = data.connected ? "connected" as const : "offline" as const;
  const computer = useMemo(() => buildCurrentComputer({
    id: computerId, label: data.label, kind: data.kind, connection, projects: data.projects, sessions: data.namedSessions, now: Date.now(),
  }), [computerId, data.label, data.kind, connection, data.projects, data.namedSessions]);
  const computers = useMemo(() => [computer], [computer]);
  const rows = useMemo(() => buildSessionTree({ computers, selection: selection === "all" ? "all" : selection, collapsed, filter: search }), [computers, selection, collapsed, search]);
  const visibleTabs = useMemo(() => visibleStudioTabs(tabs, hidden), [tabs, hidden]);
  const tabViews = useMemo(() => desktopTabViews(visibleTabs, { name: data.label, kind: data.kind, connection }), [visibleTabs, data.label, data.kind, connection]);
  const health = fleetHealth([{ id: computerId, label: data.label, connection }], status === "signed-in");
  const shellEnabled = useDesktopStudioGate((state) => state.shell) === true;
  const surfaces = visibleEntries(useRegistry(tabSurfaces), isFlagOn);
  const surfaceFor = (tab?: Tab) => shellEnabled && tab?.kind === "studio" && tab.studioRef ? resolveTabSurface(tab.studioRef, surfaces) : null;
  const activeSurface = surfaceFor(visibleTabs.find(({ id }) => id === activeTabId));
  const pageActive = activeSurface?.page === true;
  const previousApp = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const backFocus = useRef<{ tabId: string | null } | null>(null);
  useLayoutEffect(() => {
    if (activeTabId && !pageActive) previousApp.current = activeTabId;
    const pending = backFocus.current;
    backFocus.current = null;
    const root = rootRef.current;
    if (!pending || !root || pageActive || pending.tabId !== activeTabId) return;
    const control = pending.tabId
      ? root.ownerDocument.getElementById(`st-tab-${pending.tabId}`)
      : root.querySelector<HTMLElement>("[data-studio-empty-new-chat]");
    if (control && root.contains(control)) control.focus();
  }, [activeTabId, pageActive]);

  const backFromPage = (pageId: string) => {
    const current = useTabs.getState();
    if (!pageActive || current.activeTabId !== pageId) return;
    const apps = visibleStudioTabs(current.tabs, useStudioTabsView.getState().hidden).filter((tab) => !surfaceFor(tab)?.page);
    const destination = apps.find(({ id }) => id === previousApp.current) ?? apps.at(-1);
    backFocus.current = { tabId: destination?.id ?? null };
    if (destination) activateStudioTab(destination.id);
    else closeStudioTab(pageId);
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    {
      const mod = event.metaKey || event.ctrlKey;
      if (event.ctrlKey && event.metaKey && /^Digit[1-3]$/.test(event.code)) {
        event.preventDefault();
        onViewChange((["desktop", "canvas", "studio"] as const)[Number(event.code.slice(5)) - 1]!);
        return;
      }
      if (!pageActive && mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setLayout({ sidebarCollapsed: !useStudioShell.getState().layout.sidebarCollapsed });
        return;
      }
      if (event.key === "?" && !mod && !isTypingTarget(event.target)) {
        event.preventDefault();
        setSheetOpen(true);
      }
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const openRow = (row: SidebarRow) => {
    const open = useTabs.getState().openTab;
    if (row.type === "session") open({ kind: "terminal", title: row.session.title, sessionName: row.session.id });
    else if (row.type === "project" && row.project.id !== "__loose__") open({ kind: "project", title: row.project.name, projectSlug: row.project.id });
    else if (row.type === "computer") setSelection(row.computer.id);
    else return;
    const id = useTabs.getState().activeTabId;
    if (id) activateStudioTab(id);
  };

  // A new chat opens on a draft (not the Chat index), as the ⌘N new-context shortcut does.
  const newChat = () => { useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false, chatView: "draft" }); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };
  const newTerminal = () => { useTabs.getState().openTab({ kind: "terminals", title: "Terminal" }); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };

  const main = (
    <>
      {pageActive ? null : <TabBar
        tabs={tabViews}
        activeId={activeTabId}
        onActivate={activateStudioTab}
        onClose={closeStudioTab}
        onNew={newTerminal}
        onMove={(id, to) => useTabs.setState((state) => {
          // `to` indexes the visible strip; hidden Chat/Files tabs keep their place in the full list.
          const target = visibleTabs[to];
          const from = state.tabs.findIndex((t) => t.id === id);
          if (from < 0 || !target || target.id === id) return state;
          const next = [...state.tabs];
          const [tab] = next.splice(from, 1);
          const at = next.findIndex((t) => t.id === target.id);
          next.splice(from <= state.tabs.findIndex((t) => t.id === target.id) ? at + 1 : at, 0, tab!);
          return { tabs: next };
        })}
      />}
      <div className="st-tab-panels">
        {visibleTabs.length === 0 ? (
          <EmptyState
            icon={MessageSquare}
            title={`Nothing open on ${data.label}`}
            description="Start a chat or a terminal. Both keep running when you close the tab."
            actions={<>
              <Button tone="studio" variant="primary" size="md" onClick={newChat} data-studio-empty-new-chat><Plus aria-hidden />New chat</Button>
              <Button tone="studio" variant="outline" size="md" onClick={newTerminal}><Terminal aria-hidden />New terminal</Button>
              <Button tone="studio" variant="ghost" size="md" onClick={() => useUi.getState().setCreateProjectOpen(true)}>Add project</Button>
            </>}
          />
        ) : visibleTabs.map((tab) => (
          <div key={tab.id} className="st-tab-panel" role={pageActive ? undefined : "tabpanel"}
            aria-labelledby={pageActive ? undefined : `st-tab-${tab.id}`} hidden={tab.id !== activeTabId}>
            <TabErrorBoundary tabTitle={tab.title} onClose={() => closeStudioTab(tab.id)}>
              {tab.studioRef && surfaceFor(tab)?.page
                ? <StudioSurfacePane tabId={tab.id} studioRef={tab.studioRef} active={tab.id === activeTabId}
                    onBack={tab.id === activeTabId ? () => backFromPage(tab.id) : undefined} />
                : <TabPane tab={tab} active={tab.id === activeTabId && !(overlayOpen && isNativeEmbedTab(tab))} visible={tab.id === activeTabId} />}
            </TabErrorBoundary>
          </div>
        ))}
      </div>
    </>
  );

  const surface = (
    <div ref={rootRef} className="st-studio-root" data-testid="studio-root">
      <ShellLayout
        sidebarWidth={layout.sidebarWidth}
        sidebarCollapsed={pageActive || layout.sidebarCollapsed}
        onSidebarWidthChange={(sidebarWidth) => setLayout({ sidebarWidth })}
        titlebar={(
          <Titlebar
            trafficLights={desktopStudioMaterial() === "vibrancy" ? "native" : "none"}
            signedIn={status === "signed-in"}
            actions={<ViewSwitcher value="studio" onChange={onViewChange} />}
            sidebarCollapsed={pageActive || layout.sidebarCollapsed}
            onToggleSidebar={pageActive ? undefined : () => setLayout({ sidebarCollapsed: !layout.sidebarCollapsed })}
          />
        )}
        rail={<Rail activeId={activeSurface?.railId ?? "studio"} isFlagOn={isFlagOn} onSelect={(id) => {
          if (id === "studio" && pageActive && activeTabId) backFromPage(activeTabId);
          if (id === "apps") useTabs.getState().openTab({ kind: "apps", title: "Apps" });
          if (id === "settings") useTabs.getState().openTab({ kind: "settings", title: "Settings" });
          const active = useTabs.getState().activeTabId;
          if ((id === "apps" || id === "settings") && active) activateStudioTab(active);
        }} />}
        sidebar={pageActive ? null : (
          <StudioSidebar
            computers={computers}
            rows={rows}
            selection={selection}
            onSelect={setSelection}
            signedIn={status === "signed-in"}
            search={search}
            onSearch={setSearch}
            split={layout.paneSplit}
            onSplitChange={(paneSplit) => setLayout({ paneSplit })}
            onOpen={openRow}
            onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
            onNew={newTerminal}
            selectedKey={sidebarKeyForTab(tabs.find((t) => t.id === activeTabId), computerId)}
          />
        )}
        main={main}
        statusBar={<StatusBar isFlagOn={isFlagOn} left={<FleetStatus health={health} />} onOpenPalette={() => useUi.getState().setPaletteOpen(true)} />}
      />
      {sheetOpen ? <ShortcutSheet open onClose={() => setSheetOpen(false)} isFlagOn={isFlagOn} onOpenSettings={() => { setSheetOpen(false); useUi.getState().requestSettingsSection("shortcuts"); useTabs.getState().openTab({ kind: "settings", title: "Settings" }); }} /> : null}
    </div>
  );
  return <DesktopComputerBindingProvider enabled selection={selection}>{surface}</DesktopComputerBindingProvider>;
}

export { activateStudioTabByNumber };
