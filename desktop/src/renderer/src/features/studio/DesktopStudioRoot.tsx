import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { MessageSquare, Plus, Terminal } from "lucide-react";
import { Button } from "@matrix-os/ui";
import {
  buildCurrentComputer, buildSessionTree, SetupChecklist, ComputersPopover, studioHost, type RightPanelContext, computersToTree, OfflineCard, openComputer, RegistryRowMenu, ReconnectBanner, useStudioComputers, EmptyState, fleetHealth, FleetStatus, isTypingTarget, MatrixAgentButton, Rail, RightPanelHost, setActiveContext, ShellLayout,
  ShortcutSheet, StatusBar, StudioSidebar, TabBar, Titlebar, ViewSwitcher, useStudioRootAttributes,
  type SidebarRow,
} from "@matrix-os/ui/studio";
import type { ClientViewMode } from "@matrix-os/contracts/studio";
import { useTabs } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { useShellSessions } from "../../stores/shell-sessions";
import { useUi } from "../../stores/ui";
import { useStudioShell } from "../../stores/studio/studio-shell";
import { desktopComputersStore } from "../../stores/studio/computers";
import { useFirstRun } from "../first-run/first-run-store";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { desktopTabViews } from "./desktop-tab-views";
import { activateStudioTab, activateStudioTabByNumber, closeStudioTab, useStudioTabsView, visibleStudioTabs } from "./studio-actions";
import { desktopStudioMaterial, useDesktopFlagLookup } from "./use-desktop-studio-flags";

const REFRESH_MS = 30_000;

/** R22: the list refreshes on mount, window focus and every 30 s while visible; refresh never flashes loading over shown data. */
function useFleetRefresh() {
  const authGeneration = useConnection((s) => s.authGeneration);
  useEffect(() => {
    desktopComputersStore.signOut();
    const refresh = () => { void desktopComputersStore.refresh(); };
    // Focus also restarts retrying for computers that gave up after 5 tries (R18).
    const onFocus = () => { desktopComputersStore.reconnect(); refresh(); };
    refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [authGeneration]);
  return useStudioComputers(desktopComputersStore);
}

function useCurrentComputerData() {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const handle = useConnection((s) => s.handle);
  const computers = useRuntimeComputers((s) => s.computers);
  const sessions = useShellSessions((s) => s.sessions);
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
}

/**
 * Studio on Electron Desktop for the current computer (spec 2781 A3). Shares Electron's tab workspace,
 * so Desktop ↔ Canvas ↔ Studio keeps every open chat, terminal and app (R26).
 */
export function DesktopStudioRoot({ onViewChange }: DesktopStudioRootProps) {
  const isFlagOn = useDesktopFlagLookup();
  const layout = useStudioShell((s) => s.layout);
  const setLayout = useStudioShell((s) => s.setLayout);
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  const hidden = useStudioTabsView((s) => s.hidden);
  const status = useConnection((s) => s.status);
  const data = useCurrentComputerData();
  const fleet = useFleetRefresh();
  const firstRunHydrated = useFirstRun((s) => s.hydrated);
  const facts = useFirstRun((s) => s.state.facts);
  const refreshFleet = useCallback(() => { void desktopComputersStore.refresh(); }, []);
  const [selection, setSelection] = useState<"all" | string>("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);
  useStudioRootAttributes(true, "system", desktopStudioMaterial());

  // A tab hidden by ⌘W that comes back through ⌘⇧T, the palette or a link shows again in the strip.
  // Native app pages paint above the renderer; the sheet takes the overlay lease so they hide while it is open.
  useEffect(() => {
    if (!sheetOpen) return;
    useUi.getState().acquireRendererOverlay();
    return () => useUi.getState().releaseRendererOverlay();
  }, [sheetOpen]);

  const previousActive = useRef(activeTabId);
  useEffect(() => {
    // Only a new focus action shows a hidden tab; closing the last tab must not bring it straight back.
    if (activeTabId !== previousActive.current && activeTabId && useStudioTabsView.getState().hidden.includes(activeTabId)) {
      useStudioTabsView.getState().show(activeTabId);
    }
    previousActive.current = activeTabId;
  }, [activeTabId]);

  // Checklist facts come only from what really happened (R38); the store loads before anything is recorded.
  useEffect(() => { if (!useFirstRun.getState().hydrated) void useFirstRun.getState().load(); }, []);
  useEffect(() => {
    if (!firstRunHydrated) return;
    const observe = useFirstRun.getState().observe;
    if (status === "signed-in") observe("signed-in");
    if (data.connected) observe("computer-connected");
    if (tabs.some((t) => t.kind === "terminal" || t.kind === "terminals")) observe("terminal-opened");
    if (tabs.some((t) => t.kind === "project" || (t.kind === "work" && t.workRoute === "project"))) observe("project-opened");
    if (data.namedSessions.some((s) => s.agent && s.agentVisualStatus)) observe("agent-started");
  }, [firstRunHydrated, status, data.connected, data.namedSessions, tabs]);

  useEffect(() => {
    useStudioTabsView.getState().setMounted(true);
    return () => useStudioTabsView.getState().setMounted(false);
  }, []);

  const computerId = `computer:${data.runtimeSlot}`;
  const currentEntry = fleet.computers[computerId];
  const connection = !data.connected ? "offline" as const : currentEntry?.connection === "reconnecting" || currentEntry?.connection === "offline" ? currentEntry.connection : "connected" as const;
  const computer = useMemo(() => buildCurrentComputer({
    id: computerId, label: data.label, kind: data.kind, connection, projects: data.projects, sessions: data.namedSessions, now: Date.now(),
  }), [computerId, data.label, data.kind, connection, data.projects, data.namedSessions]);
  const computers = useMemo(() => [computer, ...computersToTree(fleet, Date.now(), new Set([computerId]))], [computer, fleet, computerId]);
  const rows = useMemo(() => buildSessionTree({ computers, selection: selection === "all" ? "all" : selection, collapsed, filter: search }), [computers, selection, collapsed, search]);
  const visibleTabs = useMemo(() => visibleStudioTabs(tabs, hidden), [tabs, hidden]);
  const tabViews = useMemo(() => desktopTabViews(visibleTabs, { name: data.label, kind: data.kind, connection }), [visibleTabs, data.label, data.kind, connection]);
  const activeTabEntry = tabs.find((t) => t.id === activeTabId);
  const activeProject = activeTabEntry?.projectSlug ?? null;
  const projectPath = data.projects.find((p) => p.slug === activeProject)?.localPath ?? null;
  const panelContext = useMemo<RightPanelContext>(() => ({
    computerId,
    projectPath,
    activeTab: activeTabEntry?.studioRef ?? null,
    openFile: (path, at) => studioHost.host.openFile?.(computerId, path, at),
  }), [computerId, projectPath, activeTabEntry?.studioRef]);
  useEffect(() => { setActiveContext({ computerId, projectId: activeProject, tabId: activeTabId }); }, [computerId, activeProject, activeTabId]);
  const health = fleetHealth(computers.map((c) => ({ id: c.id, label: c.label, connection: c.connection })), status === "signed-in");

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    {
      const mod = event.metaKey || event.ctrlKey;
      if (event.ctrlKey && event.metaKey && /^Digit[1-3]$/.test(event.code)) {
        event.preventDefault();
        onViewChange((["desktop", "canvas", "studio"] as const)[Number(event.code.slice(5)) - 1]!);
        return;
      }
      if (mod && event.altKey && !event.shiftKey && event.code === "KeyB") {
        event.preventDefault();
        const rp = useStudioShell.getState().layout.rightPanel;
        setLayout({ rightPanel: { ...rp, open: !rp.open } });
        return;
      }
      if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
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
    else if (row.type === "computer") { setSelection(row.computer.id); return; }
    else return;
    const id = useTabs.getState().activeTabId;
    if (id) activateStudioTab(id);
  };

  const newChat = () => { useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false }); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };
  const newTerminal = () => { useTabs.getState().openTab({ kind: "terminals", title: "Terminal" }); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };

  const main = (
    <>
      <TabBar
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
      />
      {connection === "reconnecting" ? <ReconnectBanner computer={data.label} /> : null}
      <div className="st-tab-panels">
        {connection === "offline" && visibleTabs.length > 0 ? (
          <OfflineCard computer={data.label} retry={currentEntry?.retry} stopped={currentEntry?.retryStopped} onReconnect={() => desktopComputersStore.reconnect(computerId)} />
        ) : null}
        {visibleTabs.length === 0 ? (
          <div className="st-empty-with-checklist">
          <EmptyState
            icon={MessageSquare}
            title={`Nothing open on ${data.label}`}
            description="Start a chat or a terminal. Both keep running when you close the tab."
            actions={<>
              <Button tone="studio" variant="primary" size="md" onClick={newChat}><Plus aria-hidden />New chat</Button>
              <Button tone="studio" variant="outline" size="md" onClick={newTerminal}><Terminal aria-hidden />New terminal</Button>
              <Button tone="studio" variant="ghost" size="md" onClick={() => useUi.getState().setCreateProjectOpen(true)}>Add project</Button>
            </>}
          />
            {firstRunHydrated ? <SetupChecklist facts={facts} /> : null}
          </div>
        ) : visibleTabs.map((tab) => (
          <div key={tab.id} className="st-tab-panel" role="tabpanel" aria-labelledby={`st-tab-${tab.id}`} hidden={tab.id !== activeTabId}>
            <TabErrorBoundary tabTitle={tab.title} onClose={() => closeStudioTab(tab.id)}>
              <TabPane tab={tab} active={tab.id === activeTabId} visible={tab.id === activeTabId} />
            </TabErrorBoundary>
          </div>
        ))}
      </div>
    </>
  );

  return (
    <div className="st-studio-root" data-testid="studio-root">
      <ShellLayout
        sidebarWidth={layout.sidebarWidth}
        sidebarCollapsed={layout.sidebarCollapsed}
        onSidebarWidthChange={(sidebarWidth) => setLayout({ sidebarWidth })}
        titlebar={(
          <Titlebar
            trafficLights={desktopStudioMaterial() === "vibrancy" ? "native" : "none"}
            signedIn={status === "signed-in"}
            agentSlot={<MatrixAgentButton context={{ computerId, projectId: activeProject, tabId: activeTabId }} isFlagOn={isFlagOn} />}
            actions={<ViewSwitcher value="studio" onChange={onViewChange} />}
            sidebarCollapsed={layout.sidebarCollapsed}
            onToggleSidebar={() => setLayout({ sidebarCollapsed: !layout.sidebarCollapsed })}
          />
        )}
        rail={<Rail activeId="studio" isFlagOn={isFlagOn} onSelect={(id) => {
          if (id === "apps") useTabs.getState().openTab({ kind: "apps", title: "Apps" });
          if (id === "settings") useTabs.getState().openTab({ kind: "settings", title: "Settings" });
          const active = useTabs.getState().activeTabId;
          if ((id === "apps" || id === "settings") && active) activateStudioTab(active);
        }} />}
        sidebar={(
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
            selectedKey={null}
            wrapRow={(row, element) => <RegistryRowMenu row={row} isFlagOn={isFlagOn}>{element}</RegistryRowMenu>}
          />
        )}
        main={main}
        rightPanel={layout.rightPanel.open ? (
          <RightPanelHost
            context={panelContext}
            tabId={layout.rightPanel.tab}
            width={layout.rightPanel.width}
            isFlagOn={isFlagOn}
            onTabChange={(tab) => setLayout({ rightPanel: { ...layout.rightPanel, tab } })}
            onWidthChange={(width) => setLayout({ rightPanel: { ...layout.rightPanel, width } })}
          />
        ) : undefined}
        statusBar={<StatusBar isFlagOn={isFlagOn} left={<FleetStatus health={health} popoverOpen={popoverOpen} wrapHealth={(segment) => (
          <ComputersPopover
            open={popoverOpen}
            onOpenChange={setPopoverOpen}
            trigger={segment}
            computers={computers.map((c) => ({ id: c.id, label: c.label, kind: c.kind, connection: c.connection, meta: c.meta ?? "", stale: c.stale, version: fleet.computers[c.id]?.version }))}
            onRefresh={refreshFleet}
            onOpenComputer={(id) => openComputer(id, computers.find((c) => c.id === id)?.label)}
            onReconnect={(id) => desktopComputersStore.reconnect(id)}
          />
        )} />} onOpenPalette={() => useUi.getState().setPaletteOpen(true)} />}
      />
      {sheetOpen ? <ShortcutSheet open onClose={() => setSheetOpen(false)} isFlagOn={isFlagOn} onOpenSettings={() => { setSheetOpen(false); useTabs.getState().openTab({ kind: "settings", title: "Settings" }); }} /> : null}
    </div>
  );
}

export { activateStudioTabByNumber };
