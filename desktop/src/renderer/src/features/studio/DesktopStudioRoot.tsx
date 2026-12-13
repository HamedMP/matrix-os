import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, MessageSquare, Plus, Terminal } from "lucide-react";
import { Button } from "@matrix-os/ui";
import { DesktopComputerBindingProvider } from "../settings/DesktopComputerBindingProvider";
import {
  buildCurrentComputer, buildSessionTree, EmptyState, fleetHealth, FleetStatus, IconButton, isMacPlatform,
  isStudioInboxRef, isTypingTarget, Menu, Rail, resolveTabSurface, ShellLayout, ShortcutSheet, SidebarInlineCreate, StatusBar,
  StudioFolderBrowserDialog, StudioInboxContext, StudioProjectPageContext, studioProjectPageId, StudioScopePageContext, StudioSidebar, TabBar, tabSurfaces, Titlebar, useRegistry, ViewSwitcher, useStudioRootAttributes, visibleEntries,
  type SidebarRow, type TreeComputer,
} from "@matrix-os/ui/studio";
import { isHostedAdoptedHerdrWorkspaceId } from "@matrix-os/contracts/herdr-terminals";
import type { ClientViewMode } from "@matrix-os/contracts/studio";
import { useTabs, type Tab } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useConnection } from "../../stores/connection";
import { useRuntimeComputers } from "../../stores/runtime-computers";
import { isValidShellSessionName, useShellSessions } from "../../stores/shell-sessions";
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
import { localSessionName, useLocalTerminals } from "../terminal-window/use-local-terminals";
import { createComputerTab } from "../terminal-window/computer-terminals";
import { captureStudioRuntime, launchStudioTerminal, studioNativeComputerId } from "./studio-terminal-launch";
import { useDesktopProjectPicker } from "./use-desktop-project-picker";
import { bindDesktopStudioFolderCreate } from "./desktop-studio-folder-create";
import { DesktopStudioTerminalPane, type StudioPaneTerminal } from "./DesktopStudioTerminalPane";
import { desktopHostedAuthority } from "./desktop-exact-terminal";
import { useDesktopHostedHerdr } from "./use-desktop-hosted-herdr";
import { useDesktopStudioSpaces } from "./use-desktop-studio-spaces";
import { useDesktopStudioAttention } from "./use-desktop-studio-attention";

const REFRESH_MS = 30_000;

function useCurrentComputerData(hostedAuthority: string | null) {
  const api = useConnection((s) => s.api);
  const runtimeSlot = useConnection((s) => s.runtimeSlot);
  const handle = useConnection((s) => s.handle);
  const computers = useRuntimeComputers((s) => s.computers);
  const shells = useShellSessions((s) => s.sessions);
  const catalogAuthority = useShellSessions((s) => s.catalogAuthority);
  // Live agent facts arrive in their own store; merge them as the Terminals page does, so an agent that
  // starts working or needs help shows in the sidebar at once.
  const agentTabs = useTerminalAgentEvents((s) => s.tabs);
  const sessions = useMemo(() => mergeTerminalAgentStatus(shells, agentTabs), [shells, agentTabs]);
  const projects = useBoard((s) => s.projects);
  useEffect(() => {
    if (!api) return;
    const refresh = () => {
      const binding = hostedAuthority ? captureStudioRuntime(`computer:${runtimeSlot}`) : null;
      if (hostedAuthority && !binding?.current()) return;
      void useShellSessions.getState().load(binding?.client ?? api, binding ? hostedAuthority ?? undefined : undefined);
      void useBoard.getState().loadProjects(api);
    };
    refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [api, hostedAuthority, runtimeSlot]);
  const label = computers.find((c) => c.runtimeSlot === runtimeSlot)?.label ?? (handle ? "Main computer" : "This computer");
  const kind = computers.find((c) => c.runtimeSlot === runtimeSlot)?.kind === "owned" ? "owned" as const : "matrix" as const;
  // `name` is the terminal address (the open key); the user's name for it is `subtitle`.
  const namedSessions = useMemo(() => sessions.map((s) => ({ ...s, title: s.subtitle })), [sessions]);
  return { label, kind, runtimeSlot: runtimeSlot ?? "primary", namedSessions, catalogAuthority, projects, connected: Boolean(api) };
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
  const hostedAuthority = useConnection(desktopHostedAuthority);
  const data = useCurrentComputerData(hostedAuthority);
  const native = useLocalTerminals();
  const mount = useRef<object | null>(null);
  const [selection, setSelection] = useState<"all" | string>("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [folderCreate, setFolderCreate] = useState<ReturnType<typeof bindDesktopStudioFolderCreate>>(null);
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

  const computerId = `computer:${data.runtimeSlot}`;
  const herdr = useDesktopHostedHerdr(hostedAuthority, computerId);
  const startTerminal = (target = selection) => {
    const lifetime = mount.current;
    if (lifetime) void launchStudioTerminal(target, computerId, native.create, () => mount.current === lifetime);
  };
  const startFromShortcut = useEffectEvent(() => startTerminal());
  useLayoutEffect(() => {
    const lifetime = {};
    mount.current = lifetime;
    useStudioTabsView.setState({ newTerminal: () => startFromShortcut() });
    useStudioTabsView.getState().setMounted(true);
    return () => {
      mount.current = null;
      useStudioTabsView.setState({ newTerminal: undefined, mounted: false });
    };
  }, []);

  useDesktopSchedulesComputer(selection === "all" ? computerId : selection);
  const connection = data.connected ? "connected" as const : "offline" as const;
  const computer = useMemo(() => {
    const ordinary = buildCurrentComputer({
      id: computerId, label: data.label, kind: data.kind, connection, projects: data.projects, sessions: data.namedSessions, now: Date.now(),
    });
    if (herdr.workspaces.length === 0) return ordinary;
    const loose = ordinary.projects.find(({ id }) => id === "__loose__");
    const adopted = { id: "__loose__", name: loose?.name ?? "Terminals", sessions: loose?.sessions ?? [], workspaces: herdr.workspaces };
    return { ...ordinary, projects: [...ordinary.projects.filter(({ id }) => id !== "__loose__"), adopted] };
  }, [computerId, data.label, data.kind, connection, data.projects, data.namedSessions, herdr.workspaces]);
  const localLabel = isMacPlatform() ? "This Mac" : "This computer";
  const projectPicker = useDesktopProjectPicker({
    computerId, label: data.label, localLabel, selection, signedIn: status === "signed-in",
  });
  const { local: localProjects, hosted: hostedProjects } = projectPicker;
  const computers = useMemo<readonly TreeComputer[]>(() => native.state.status === "ready" ? [{
    id: "local", label: localLabel, kind: "local", connection: "connected",
    projects: localProjects.projects.map(({ projectId, name }) => ({ id: projectId, name, sessions: [] })),
  }, computer] : [computer], [computer, localLabel, native.state.status, localProjects.projects]);
  const rows = useMemo(() => buildSessionTree({ computers, selection: selection === "all" ? "all" : selection, collapsed, filter: search }), [computers, selection, collapsed, search]);
  const allRows = useMemo(() => buildSessionTree({ computers, selection: "all" }), [computers]);
  const visibleTabs = useMemo(() => visibleStudioTabs(tabs, hidden), [tabs, hidden]);
  const tabViews = useMemo(() => desktopTabViews(visibleTabs, { name: data.label, kind: data.kind, connection }, localLabel,
    (id) => localProjects.titleForTab(id) ?? hostedProjects.titleForTab(id)).map((view, index) => {
    const tab = visibleTabs[index];
    const row = tab?.sessionName ? herdr.rows.get(tab.sessionName) : undefined;
    if (tab?.studioTerminalBirth?.source !== "hosted-herdr") return view;
    return row && tab.studioTerminalBirth.incarnation === row.incarnation
      ? { ...view, title: row.title, foregroundAgent: row.foregroundAgent, blockTitleReplay: true }
      : { ...view, blockTitleReplay: true };
  }), [visibleTabs, data.label, data.kind, connection, herdr.rows, localLabel, localProjects.titleForTab, hostedProjects.titleForTab]);
  const health = fleetHealth([{ id: computerId, label: data.label, connection }], status === "signed-in");
  const shellEnabled = useDesktopStudioGate((state) => state.shell) === true;
  const surfaces = visibleEntries(useRegistry(tabSurfaces), isFlagOn);
  const surfaceFor = (tab?: Tab) => shellEnabled && tab?.kind === "studio" && tab.studioRef ? resolveTabSurface(tab.studioRef, surfaces) : null;
  const activeTab = visibleTabs.find(({ id }) => id === activeTabId);
  const activeSurface = surfaceFor(activeTab);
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
    if (row.type === "project" && row.computerId === "local") {
      localProjects.openKnownProject(row.project.id);
      return;
    }
    if (row.type === "session" && isHostedAdoptedHerdrWorkspaceId(row.session.id.split(":")[0] ?? "")) {
      if (row.computerId === computerId) herdr.open(row.session.id);
      return;
    }
    const open = useTabs.getState().openTab;
    if (row.type === "session") open({ kind: "terminal", title: row.session.title, sessionName: row.session.id });
    else if (row.type === "project" && row.project.id !== "__loose__") open({ kind: "project", title: row.project.name, projectSlug: row.project.id });
    else if (row.type === "computer") setSelection(row.computer.id);
    else return;
    const id = useTabs.getState().activeTabId;
    if (id) activateStudioTab(id);
  };
  const attention = useDesktopStudioAttention(hostedAuthority, computerId);
  const ownerSpaces = useDesktopStudioSpaces({ authority: hostedAuthority, computerId, catalogAuthority: data.catalogAuthority,
    sessions: data.namedSessions, rows: allRows });

  // A new chat opens on a draft (not the Chat index), as the ⌘N new-context shortcut does.
  const newChat = () => { useTabs.getState().openTab({ kind: "chat", title: "Chat", closable: false, chatView: "draft" }); const id = useTabs.getState().activeTabId; if (id) activateStudioTab(id); };
  const newTerminal = () => startTerminal();
  const renderComputerActions = (row: TreeComputer) => {
    if (row.connection !== "connected") return null;
    return <span onClick={(event) => event.stopPropagation()}>
      <Menu label={`New in ${row.label}`} trigger={<IconButton icon={Plus} label={`New in ${row.label}`} />}
        sections={[{ id: "create", items: [
          { id: "new-terminal", label: "New terminal", icon: Terminal, onSelect: () => startTerminal(row.id) },
          ...(row.id === "local" && projectPicker.openLocalFolder ? [{ id: "open-local-folder", label: "Choose a folder…",
            onSelect: projectPicker.openLocalFolder }] : []),
          ...(row.id === computerId && status === "signed-in" ? [{ id: "new-folder", label: "New folder",
            onSelect: () => setFolderCreate(bindDesktopStudioFolderCreate(row.id)) }] : []),
          ...(row.id === computerId && projectPicker.openHostedFolder ? [{ id: "choose-folder", label: "Choose a folder…",
            icon: FolderOpen, onSelect: projectPicker.openHostedFolder }] : []),
        ] }]} />
    </span>;
  };
  const describeTerminal = (name: string): StudioPaneTerminal | undefined => {
    const nativeComputer = studioNativeComputerId(name);
    if (nativeComputer) {
      const fact = native.state.status === "ready" ? native.state.facts.find(({ id }) => localSessionName(id) === name) : undefined;
      if (!fact) return undefined;
      return { title: fact.title, computerName: nativeComputer === "local" ? localLabel : nativeComputer.slice(4), cwd: fact.folder, live: !fact.finished };
    }
    const adopted = herdr.rows.get(name);
    if (adopted) return { title: adopted.title, computerName: data.label, live: true };
    const session = hostedAuthority && data.namedSessions.find(({ name: key }) => key === name);
    if (!session) return undefined;
    const cwd = session.cwd && !session.cwd.startsWith("~") ? `~/${session.cwd}` : session.cwd;
    return { title: session.title || session.tabId, computerName: data.label, cwd, live: session.status !== "exited" };
  };
  const createBeside = async (name: string): Promise<string | null> => {
    const nativeComputer = studioNativeComputerId(name);
    if (nativeComputer) {
      const machine = nativeComputer.startsWith("ssh:") ? nativeComputer.slice(4) : undefined;
      const id = await native.create(machine ? { machine } : {});
      return id && studioNativeComputerId(localSessionName(id)) === nativeComputer ? localSessionName(id) : null;
    }
    const binding = captureStudioRuntime(computerId);
    const session = useShellSessions.getState().sessions.find(({ name: key }) => key === name);
    if (!binding || !session || !binding.current()) return null;
    try {
      const created = await createComputerTab(binding.client, "Shell", { workspaceId: session.workspaceId, cwd: session.cwd });
      if (!binding.current()) return null;
      useShellSessions.getState().adoptCreatedSession(created);
      return created;
    } catch (error: unknown) {
      console.warn("[studio] Sibling terminal unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  };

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
              <Button tone="studio" variant="ghost" size="md" onClick={projectPicker.openFolder ?? (() => useUi.getState().setCreateProjectOpen(true))}>Add project</Button>
            </>}
          />
        ) : visibleTabs.map((tab) => {
          const active = tab.id === activeTabId;
          const name = tab.kind === "terminal" && !tab.sharedScopeId ? tab.sessionName : undefined;
          const nativeComputer = name ? studioNativeComputerId(name) : null;
          const recognized = name && (nativeComputer || isValidShellSessionName(name));
          const adopted = name && isHostedAdoptedHerdrWorkspaceId(name.split(":")[0] ?? "");
          const bound = tab.studioRef?.kind !== "terminal" || tab.studioRef.computerId === computerId;
          const authority = nativeComputer ?? (bound ? hostedAuthority : null);
          const computerName = nativeComputer === "local" ? localLabel : nativeComputer?.slice(4) ?? data.label;
          let panel = <TabPane tab={tab} active={active && !((overlayOpen || projectPicker.isOpen) && isNativeEmbedTab(tab))} visible={active} />;
          if (tab.studioRef && surfaceFor(tab)?.page) {
            panel = <StudioSurfacePane tabId={tab.id} studioRef={tab.studioRef} active={active}
              onBack={active ? () => backFromPage(tab.id) : undefined} />;
          } else if (name && recognized) {
            panel = authority && (!adopted || tab.studioTerminalBirth?.source === "hosted-herdr") ? <DesktopStudioTerminalPane key={authority} tabId={tab.id} sessionName={name}
              authority={authority} native={Boolean(nativeComputer)} title={tab.title} computerName={computerName} active={active}
              exactBirth={tab.studioTerminalBirth} computerId={computerId} verifyExact={adopted ? herdr.verify : undefined}
              describe={describeTerminal} close={() => closeStudioTab(tab.id)} createBeside={createBeside} />
              : <p role="status">Terminal unavailable on this computer.</p>;
          }
          if (studioProjectPageId(tab.studioRef)) {
            const host = tab.studioRef?.computerId === "local" ? localProjects.projectHost : hostedProjects.projectHost;
            panel = <StudioProjectPageContext.Provider value={host}>{panel}</StudioProjectPageContext.Provider>;
          }
          return <div key={tab.id} className="st-tab-panel" role={pageActive ? undefined : "tabpanel"}
            aria-labelledby={pageActive ? undefined : `st-tab-${tab.id}`} hidden={!active}>
            <TabErrorBoundary tabTitle={tab.title} onClose={() => closeStudioTab(tab.id)}>
              {panel}
            </TabErrorBoundary>
          </div>;
        })}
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
            onOpen={(row) => { if (!ownerSpaces.openSidebarMember(row)) openRow(row); }}
            onOpenInTab={openRow}
            canOpenInTab={(row) => row.computerId === computerId && herdr.rows.has(row.session.id)}
            onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
            onNew={newTerminal}
            ownerSpaces={ownerSpaces.sidebar}
            onAddProject={projectPicker.openFolder}
            attention={attention}
            archiveSelected={isStudioInboxRef(activeTab?.studioRef)}
            computerActions={renderComputerActions}
            computerInlineCreate={(row) => folderCreate?.computerId === row.id && folderCreate.current()
              ? <SidebarInlineCreate place={folderCreate.place} modes={[folderCreate.mode]} initialMode="folder" computerLabel={row.label}
                onClose={() => setFolderCreate(null)} /> : null}
            selectedKey={sidebarKeyForTab(tabs.find((t) => t.id === activeTabId), computerId)}
          />
        )}
        main={main}
        statusBar={<StatusBar isFlagOn={isFlagOn} left={<FleetStatus health={health} />} onOpenPalette={() => useUi.getState().setPaletteOpen(true)} />}
      />
      <StudioFolderBrowserDialog controller={projectPicker.controller} host={projectPicker.browserHost} />
      {sheetOpen ? <ShortcutSheet open onClose={() => setSheetOpen(false)} isFlagOn={isFlagOn} onOpenSettings={() => { setSheetOpen(false); useUi.getState().requestSettingsSection("shortcuts"); useTabs.getState().openTab({ kind: "settings", title: "Settings" }); }} /> : null}
    </div>
  );
  return <DesktopComputerBindingProvider enabled selection={selection}>
    <StudioScopePageContext.Provider value={ownerSpaces.page}>
      <StudioInboxContext.Provider value={attention ? { attention } : null}>{surface}</StudioInboxContext.Provider>
    </StudioScopePageContext.Provider>
  </DesktopComputerBindingProvider>;
}

export { activateStudioTabByNumber };
