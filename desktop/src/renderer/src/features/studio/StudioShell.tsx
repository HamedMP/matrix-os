// Studio OS view (ENG-732, spec 2770): Orca-style shell around Matrix panes.
// Layout, measurements and visual recipes are ported from Orca (MIT,
// Copyright (c) 2026 Lovecast Inc.); see THIRD_PARTY_NOTICES.md.
// Composition only: rail, sidebar, tab bar, panes, right panel, status bar.
import { useEffect, useState } from "react";
import { MessageSquare, SquareTerminal } from "lucide-react";
import { useTabs } from "../../stores/tabs";
import { useConnection } from "../../stores/connection";
import { useShellSessions } from "../../stores/shell-sessions";
import { useStudioLayout } from "../../stores/studio-layout";
import { useUi } from "../../stores/ui";
import { resolveSettingsSectionId, type SettingsSectionId } from "../settings/SettingsView";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { StudioPresentationContext, StudioTerminalControlsHost } from "./studio-context";
import { ICON_STROKE, EMPTY_TAB_HISTORY, resolveStudioShortcut, sessionTitle, stepTabHistory, visitTab, type TabHistory } from "./studio-model";
import { KeyCaps } from "./studio-parts";
import { StudioRail } from "./StudioRail";
import { StudioSidebar } from "./StudioSidebar";
import { StudioTitlebar } from "./StudioTitlebar";
import { StudioTabBar } from "./StudioTabBar";
import { StudioRightPanel } from "./StudioRightPanel";
import { StudioStatusBar } from "./StudioStatusBar";
import { StudioSettingsHeader, StudioSettingsNav } from "./StudioSettings";
import "./studio-tokens.css";
import "./studio.css";

function StudioEmptyState({ onNewTerminal }: { onNewTerminal: () => void }) {
  const open = useTabs((s) => s.openTab);
  return (
    <div className="studio-empty">
      <div className="studio-empty-icon"><SquareTerminal size={22} strokeWidth={ICON_STROKE} /></div>
      <div className="studio-empty-title">Nothing open</div>
      <div className="studio-empty-description">Start a terminal or a chat on your Matrix computer.</div>
      <div className="studio-empty-actions">
        <button type="button" className="studio-empty-action" onClick={onNewTerminal}>
          <SquareTerminal size={15} strokeWidth={ICON_STROKE} /><span>New terminal</span>
        </button>
        <button type="button" className="studio-empty-action" onClick={() => open({ kind: "chat", title: "Chat", closable: false })}>
          <MessageSquare size={15} strokeWidth={ICON_STROKE} /><span>New chat</span>
        </button>
        <div className="studio-empty-hint"><span>Search everything</span><KeyCaps keys={["⌘", "K"]} /></div>
      </div>
    </div>
  );
}

export default function StudioShell() {
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  const api = useConnection((s) => s.api);
  const sidebarOpen = useStudioLayout((s) => s.sidebarOpen);
  const rightPanelOpen = useStudioLayout((s) => s.rightPanelOpen);
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  const [history, setHistory] = useState<TabHistory>(EMPTY_TAB_HISTORY);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const tabIds = tabs.map((tab) => tab.id);
  const settingsActive = activeTab?.kind === "settings";
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("agents-providers");
  const requestedSettingsSection = useUi((s) => s.requestedSettingsSection);

  // Settings is controlled here so Studio can host its nav; honor deep links.
  useEffect(() => {
    if (!requestedSettingsSection) return;
    const resolved = resolveSettingsSectionId(requestedSettingsSection);
    if (resolved) setSettingsSection(resolved);
    useUi.getState().clearRequestedSettingsSection();
  }, [requestedSettingsSection]);

  // Studio's palette applies document-wide only while Studio is mounted so
  // portaled menus and the command palette match; Desktop never sees it.
  useEffect(() => {
    document.body.setAttribute("data-studio", "");
    return () => document.body.removeAttribute("data-studio");
  }, []);

  useEffect(() => {
    if (!api) return;
    void useShellSessions.getState().load(api);
    const timer = window.setInterval(() => { void useShellSessions.getState().load(api); }, 20_000);
    return () => window.clearInterval(timer);
  }, [api]);

  useEffect(() => {
    if (activeTabId) setHistory((h) => visitTab(h, activeTabId));
  }, [activeTabId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { tabs: current, activeTabId: activeId, focusTab } = useTabs.getState();
      const action = resolveStudioShortcut(event, current.map((t) => t.id), activeId);
      if (!action) return;
      event.preventDefault();
      if (action.type === "focus-tab") focusTab(action.tabId);
      else if (action.type === "toggle-sidebar") useStudioLayout.getState().toggleSidebar();
      else useStudioLayout.getState().toggleRightPanel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const newTerminal = async () => {
    if (!api) return;
    const created = await useShellSessions.getState().create(api);
    if (created) useTabs.getState().openTab({ kind: "terminal", sessionName: created.name, title: sessionTitle(created) });
  };
  const step = (direction: -1 | 1) => {
    const next = stepTabHistory(history, direction, tabIds);
    if (!next) return;
    setHistory(next);
    useTabs.getState().focusTab(next.entries[next.index]!);
  };
  const closeSettings = () => {
    if (activeTab?.kind !== "settings") return;
    if (activeTab.closable) useTabs.getState().closeTab(activeTab.id);
    else step(-1);
  };
  const titlebar = (
    <StudioTitlebar
      canBack={stepTabHistory(history, -1, tabIds) !== null}
      canForward={stepTabHistory(history, 1, tabIds) !== null}
      onBack={() => step(-1)}
      onForward={() => step(1)}
    />
  );

  return (
    <div className="studio-root" data-page={settingsActive ? "settings" : "workspace"}
      data-sidebar={sidebarOpen || settingsActive ? "open" : "closed"} data-right={rightPanelOpen && !settingsActive ? "open" : "closed"}>
      {settingsActive ? <div className="studio-titlebar-left titlebar-drag" />
        : sidebarOpen ? <div className="studio-titlebar-left titlebar-drag">{titlebar}</div> : null}
      <StudioRail activeTab={activeTab} />
      {settingsActive ? <StudioSettingsNav section={settingsSection} onSectionChange={setSettingsSection} onBack={closeSettings} />
        : sidebarOpen ? <StudioSidebar activeTab={activeTab} onNewTerminal={() => { void newTerminal(); }} /> : null}

      <main className="studio-main">
        {settingsActive ? <StudioSettingsHeader section={settingsSection} onClose={closeSettings} /> : (
          <StudioTabBar leading={sidebarOpen ? null : titlebar} activeTab={activeTab} controlsHostRef={setControlsHost}
            onNewTerminal={() => { void newTerminal(); }} />
        )}
        <div className="studio-workspace">
          <StudioPresentationContext.Provider value={true}>
            {tabs.map((tab) => {
              const active = tab.id === activeTabId;
              return (
                <div key={tab.id} className="studio-pane" hidden={!active}>
                  <StudioTerminalControlsHost.Provider value={active ? controlsHost : null}>
                    <TabErrorBoundary tabTitle={tab.title} onClose={() => useTabs.getState().closeTab(tab.id)}>
                      {tab.kind === "settings"
                        ? <TabPane tab={tab} active={active} visible={active} settingsSection={settingsSection} onSettingsSectionChange={setSettingsSection} />
                        : <TabPane tab={tab} active={active} visible={active} />}
                    </TabErrorBoundary>
                  </StudioTerminalControlsHost.Provider>
                </div>
              );
            })}
          </StudioPresentationContext.Provider>
          {activeTab ? null : <StudioEmptyState onNewTerminal={() => { void newTerminal(); }} />}
        </div>
      </main>

      {rightPanelOpen && !settingsActive ? <StudioRightPanel activeTab={activeTab} /> : null}
      <StudioStatusBar />
    </div>
  );
}
