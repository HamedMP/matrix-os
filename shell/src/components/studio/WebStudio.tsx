"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { MessageSquare, Plus, Terminal } from "lucide-react";
import { Button } from "@matrix-os/ui";
import {
  BROWSER_RESERVED_SHORTCUTS, buildSessionTree, EmptyState, fleetHealth, FleetStatus, isTypingTarget, Rail, ShellLayout, ShortcutSheet, StatusBar,
  isStudioInboxRef, StudioFolderBrowserDialog, StudioInboxContext, StudioScopePageContext, StudioSidebar, studioHost, TabBar, Titlebar, ViewSwitcher, resolveTabSurface, tabSurfaces, useRegistry, useStudioRootAttributes, visibleEntries, type SidebarRow, type StudioScopeItemRow,
} from "@matrix-os/ui/studio";
import type { ClientViewMode } from "@matrix-os/contracts/studio";
import { useWebSchedulesComputer } from "@/components/schedules/schedules-studio";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager } from "@/hooks/useWindowManager";
import { useWebStudioShell } from "@/stores/studio/studio-shell";
import { WebTabSurface } from "./WebTabSurfaces";
import { Settings } from "@/components/Settings";
import { useSettingsNavigation } from "@/hooks/useSettingsNavigation";
import { useWebStudioStartup, type WebStudioStartupProps } from "./use-web-studio-startup";
import { useWebStudioIntegration } from "./use-web-studio-integration";
import { openWebStudioApp } from "./use-web-studio-apps";
import { WebProjectAgentContextNavigation } from "@/components/chat/WebProjectAgentContext";
import { useWebStudioAttention } from "./use-web-studio-attention";
import { useShellFlagLookup } from "./use-shell-studio-flags";
import { useWebSpaceChatLauncher } from "./use-web-space-chat-launcher";
import { useWebStudioComputer } from "./use-web-studio-computer";
import { useWebStudioOwnerSpaces, type WebStudioSpaceSession } from "./use-web-studio-owner-spaces";
import { useWebStudioProjectPicker } from "./use-web-studio-project-picker";
import { WebHostedProjectComputersContext, WebProjectCheckoutContext } from "./web-project-checkout-occurrences";
import { webBuiltinTabRef, webChats, webCurrentComputer, webHostedProjectWindowPath, webTabViews } from "./web-studio-model";

export interface WebStudioProps extends WebStudioStartupProps {
  chat?: ChatState;
  ownerSpaceSession?: WebStudioSpaceSession;
  onOpenCommandPalette?: () => void;
  onViewChange: (mode: ClientViewMode) => void;
}

/** Studio on Web Desktop for the current computer (spec 2781 A4). Shares the Web window manager with Desktop and Canvas. */
export function WebStudio({ chat, ownerSpaceSession, onOpenCommandPalette, onViewChange, ...startup }: WebStudioProps) {
  const attention = useWebStudioAttention(ownerSpaceSession?.session);
  const shellFlagLookup = useShellFlagLookup();
  const { settingsOpen, settingsDefaultSection, settingsNavigationRequestId, setSettingsOpen, openSettings } = useSettingsNavigation();
  const windows = useWindowManager((s) => s.windows);
  const focusedWindowId = useWindowManager((s) => s.focusedWindowId);
  const layout = useWebStudioShell((s) => s.layout);
  const setLayout = useWebStudioShell((s) => s.setLayout);
  const [selection, setSelection] = useState<"all" | string>("all");
  useWebSchedulesComputer(selection);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  useStudioRootAttributes(true);

  const { id: computerId, label: computerLabel, connection } = useWebStudioComputer(chat?.connected ?? true);
  const computers = useMemo(() => computerId
    ? [webCurrentComputer({ id: computerId, label: computerLabel, connected: connection === "connected", windows })]
    : [], [computerId, computerLabel, connection, windows]);
  const currentSelection = selection === computerId ? selection : "all";
  const chats = useMemo(() => webChats(chat?.conversations ?? []), [chat?.conversations]);
  const rows = useMemo(() => buildSessionTree({ computers, selection: currentSelection, collapsed, filter: search, chats }), [computers, currentSelection, collapsed, search, chats]);
  const ownerSpaces = useWebStudioOwnerSpaces(ownerSpaceSession, chat);
  const tabs = useMemo(() => webTabViews(windows, { name: computerLabel, kind: "matrix", connection }), [windows, computerLabel, connection]);
  // Every window minimized (e.g. after Web Desktop's "show desktop") still shows a tab: the first one.
  const activeId = focusedWindowId ?? windows.find((w) => !w.minimized)?.id ?? windows[0]?.id ?? null;
  const surfaces = visibleEntries(useRegistry(tabSurfaces), shellFlagLookup);
  const activeWindow = windows.find((win) => win.id === activeId);
  const activeSurface = activeWindow && resolveTabSurface(webBuiltinTabRef(activeWindow), surfaces);
  const pageActive = activeSurface?.page === true;
  const projectPicker = useWebStudioProjectPicker(settingsOpen || pageActive);
  const lastAppWindow = useRef<string | null>(null);
  useEffect(() => {
    if (activeId && !pageActive) lastAppWindow.current = activeId;
  }, [activeId, pageActive]);
  useEffect(() => {
    if (focusedWindowId || !activeId || windows.some((w) => !w.minimized)) return;
    useWindowManager.getState().restoreAndFocusWindow(activeId);
  }, [activeId, focusedWindowId, windows]);
  const health = fleetHealth(computers, true);

  const open = useCallback((name: string, path: string) => useWindowManager.getState().openWindow(name, path, 0), []);
  const activate = (id: string) => useWindowManager.getState().restoreAndFocusWindow(id);
  const integration = useWebStudioIntegration({ openSettings, openApp: open });
  useWebStudioStartup({ ...startup, openSettings, open });
  const close = (id: string) => useWindowManager.getState().closeWindow(id);
  const backFromPage = () => {
    const appWindows = useWindowManager.getState().windows.filter((win) => !resolveTabSurface(webBuiltinTabRef(win), surfaces)?.page);
    const target = appWindows.find((win) => win.id === lastAppWindow.current) ?? appWindows.at(-1);
    if (target) activate(target.id);
    else if (activeId) close(activeId);
  };
  // Project Chat's file, preview and MCP-settings handoffs (Web Desktop supplies the same from Desktop.tsx).
  const projectNavigation = useMemo(() => ({
    openFiles: () => openWebStudioApp("__file-browser__", "Files", { openSettings, open }),
    openPreview: () => openWebStudioApp("__preview-window__", "Preview", { openSettings, open }),
    openMcpSettings: () => openSettings("integrations"),
    mcpSettingsOpen: settingsOpen,
  }), [open, openSettings, settingsOpen]);

  useEffect(() => studioHost.bind({
    openTab(ref, options) {
      if (ref.kind === "builtin") {
        useWindowManager.getState().openWindow(options?.title ?? ref.path.replaceAll("_", ""), webHostedProjectWindowPath(ref) ?? ref.path, 0, { studioBuiltinRef: ref });
      }
      else if (ref.kind === "app") open(options?.title ?? ref.path, ref.path);
      else if (ref.kind === "chat") { chat?.switchConversation(ref.chatId); open("Chat", "__chat__"); }
      else if (ref.kind === "terminal") open("Terminal", "__terminal__");
    },
    openSettings() {
      // WS-15's settings registry maps page ids to sections; until then Settings opens at its default page.
      openSettings();
    },
  }), [chat, openSettings]);

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const mod = event.metaKey || event.ctrlKey;
    if (event.ctrlKey && event.metaKey && /^Digit[1-3]$/.test(event.code)) {
      event.preventDefault();
      onViewChange((["desktop", "canvas", "studio"] as const)[Number(event.code.slice(5)) - 1]!);
    } else if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
      event.preventDefault();
      if (!pageActive) setLayout({ sidebarCollapsed: !useWebStudioShell.getState().layout.sidebarCollapsed });
    } else if (mod && !event.shiftKey && /^[1-9]$/.test(event.key)) {
      const list = useWindowManager.getState().windows;
      const target = event.key === "9" ? list.at(-1) : list[Number(event.key) - 1];
      if (target) { event.preventDefault(); activate(target.id); }
    } else if (event.key === "?" && !mod && !isTypingTarget(event.target)) {
      event.preventDefault();
      setSheetOpen(true);
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const openRow = (row: SidebarRow) => {
    if (row.type === "session") activate(row.session.id);
    else if (row.type === "chat") { chat?.switchConversation(row.chat.id); open("Chat", "__chat__"); }
  };
  const launchSpaceChat = useWebSpaceChatLauncher({
    selectedSpaceId: ownerSpaces.sidebar?.selectedId ?? null,
    covered: settingsOpen,
    reader: ownerSpaces.reader,
    canOpenRow: ownerSpaces.canOpenRow,
    openMemberChat: ownerSpaces.openMemberChat,
    activateChat: () => open("Chat", "__chat__"),
  });
  const openSidebarRow = (row: SidebarRow) => {
    const spaceId = ownerSpaces.sidebar?.selectedId;
    if (!spaceId) openRow(row);
    else if (row.type === "chat") launchSpaceChat(row, spaceId, "sidebar");
  };
  const openSpaceRow = (row: StudioScopeItemRow, spaceId: string) => launchSpaceChat(row, spaceId, "page");
  const newChat = () => { void chat?.newChat(); open("Chat", "__chat__"); };
  const newTerminal = () => open("Terminal", "__terminal__");

  return (
    <WebProjectAgentContextNavigation.Provider value={projectNavigation}>
    <StudioScopePageContext.Provider value={{ spaces: ownerSpaces.sidebar?.spaces ?? [], status: ownerSpaces.status, onOpen: openSpaceRow, canOpenRow: ownerSpaces.canOpenRow, retryMembers: ownerSpaces.retryMembers }}>
    <WebProjectCheckoutContext.Provider value={projectPicker.occurrences}>
    <WebHostedProjectComputersContext.Provider value={projectPicker.computers}>
    <StudioInboxContext.Provider value={attention ? { attention } : null}>
    <div className="st-studio-root" data-testid="web-studio">
      <ShellLayout
        sidebarWidth={layout.sidebarWidth}
        sidebarCollapsed={pageActive || layout.sidebarCollapsed}
        onSidebarWidthChange={(sidebarWidth) => setLayout({ sidebarWidth })}
        titlebar={<Titlebar signedIn actions={<ViewSwitcher value="studio" onChange={onViewChange} />} sidebarCollapsed={layout.sidebarCollapsed} onToggleSidebar={pageActive ? undefined : () => setLayout({ sidebarCollapsed: !layout.sidebarCollapsed })} />}
        rail={<Rail activeId={activeSurface?.railId ?? "studio"} isFlagOn={shellFlagLookup} onSelect={(id) => {
          if (id === "studio" && pageActive) backFromPage();
          if (id === "apps") onOpenCommandPalette?.();
          if (id === "settings") openSettings();
        }} />}
        sidebar={pageActive ? null : (
          // Chat titles and session names can carry prompt text: keep them out of session replay.
          <div className="ph-no-capture" style={{ display: "contents" }}>
          <StudioSidebar
            computers={computers} rows={rows} selection={currentSelection} onSelect={setSelection} signedIn search={search} onSearch={setSearch}
            onAddProject={projectPicker.onAddProject}
            attention={attention} archiveSelected={activeWindow ? isStudioInboxRef(webBuiltinTabRef(activeWindow)) : false}
            split={layout.paneSplit} onSplitChange={(paneSplit) => setLayout({ paneSplit })}
            ownerSpaces={ownerSpaces.sidebar}
            notice={ownerSpaces.error ? <p role="alert">{ownerSpaces.error}</p> : undefined}
            onOpen={openSidebarRow} onToggle={(key) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))} onNew={newTerminal}
            selectedKey={activeId && computerId ? `s:${computerId}:${activeId}` : null}
          />
          </div>
        )}
        main={(
          <>
            {pageActive ? null : (
              <div className="ph-no-capture" style={{ display: "contents" }}>
                <TabBar tabs={tabs} activeId={activeId} onActivate={activate} onClose={close} onNew={newTerminal} />
              </div>
            )}
            <div className="st-tab-panels">
              {windows.length === 0 ? (
                <div className="ph-no-capture" style={{ display: "contents" }}>
                  <EmptyState
                    icon={MessageSquare}
                    title={computerId ? `Nothing open on ${computerLabel}` : "Nothing open"}
                    description="Start a chat or a terminal. Both keep running when you close the tab."
                    actions={<>
                      <Button tone="studio" variant="primary" size="md" onClick={newChat}><Plus aria-hidden />New chat</Button>
                      <Button tone="studio" variant="outline" size="md" onClick={newTerminal}><Terminal aria-hidden />New terminal</Button>
                    </>}
                  />
                </div>
              ) : windows.map((win) => (
                <div key={win.id} className="st-tab-panel" role={pageActive ? undefined : "tabpanel"} aria-labelledby={pageActive ? undefined : `st-tab-${win.id}`} hidden={win.id !== activeId}>
                  <WebTabSurface win={win} chat={chat} active={win.id === activeId} onPageBack={pageActive && win.id === activeId ? backFromPage : undefined} />
                </div>
              ))}
            </div>
          </>
        )}
        statusBar={<StatusBar isFlagOn={shellFlagLookup} left={<span className="ph-no-capture" style={{ display: "contents" }}><FleetStatus health={health} /></span>} onOpenPalette={onOpenCommandPalette} />}
      />
      <Settings
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        defaultSection={settingsDefaultSection}
        navigationRequestId={settingsNavigationRequestId}
        onOpenAgentTerminal={(action) => { setSettingsOpen(false); integration.openSetupTerminal(action); }}
        onOpenProviderTerminalSession={(sessionId) => { setSettingsOpen(false); integration.openExistingProviderTerminal(sessionId); }}
        onOpenGithubDisconnectTerminal={(sessionId) => { setSettingsOpen(false); integration.openExistingProviderTerminal(sessionId); }}
        onOpenImportedChat={(chatId) => { chat?.switchConversation(chatId); setSettingsOpen(false); open("Chat", "__chat__"); }}
      />
      <StudioFolderBrowserDialog controller={projectPicker.controller} host={projectPicker.host} />
      {sheetOpen ? <ShortcutSheet open onClose={() => setSheetOpen(false)} isFlagOn={shellFlagLookup} omitShortcuts={BROWSER_RESERVED_SHORTCUTS} /> : null}
    </div>
    </StudioInboxContext.Provider>
    </WebHostedProjectComputersContext.Provider>
    </WebProjectCheckoutContext.Provider>
    </StudioScopePageContext.Provider>
    </WebProjectAgentContextNavigation.Provider>
  );
}
