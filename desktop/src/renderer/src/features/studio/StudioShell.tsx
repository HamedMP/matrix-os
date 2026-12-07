// Studio OS view (ENG-732, spec 2770): Orca-style shell around Matrix panes.
// Layout, measurements and visual recipes are ported from Orca (MIT,
// Copyright (c) 2026 Lovecast Inc.); see THIRD_PARTY_NOTICES.md.
// Composition only: rail, sidebar, tab bar, panes, right panel, status bar.
import { useState } from "react";
import { MessageSquare, SquareTerminal } from "lucide-react";
import { useTabs } from "../../stores/tabs";
import { useStudioLayout } from "../../stores/studio-layout";
import { TabErrorBoundary, TabPane } from "../mission-control/TabContent";
import { StudioPresentationContext, StudioTerminalControlsHost } from "./studio-context";
import type { SettingsSectionId } from "../settings/SettingsView";
import { ICON_STROKE } from "./studio-model";
import { useStudioEnvironment, useStudioSettingsSection, useTabHistory } from "./use-studio-shell";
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

function StudioPanes({ controlsHost, settingsSection, onSettingsSectionChange, onNewTerminal }: {
  controlsHost: HTMLDivElement | null;
  settingsSection: SettingsSectionId;
  onSettingsSectionChange: (section: SettingsSectionId) => void;
  onNewTerminal: () => void;
}) {
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  return (
    <div className="studio-workspace">
      <StudioPresentationContext.Provider value={true}>
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const settingsProps = tab.kind === "settings" ? { settingsSection, onSettingsSectionChange } : {};
          return (
            <div key={tab.id} className="studio-pane" hidden={!active}>
              <StudioTerminalControlsHost.Provider value={active ? controlsHost : null}>
                <TabErrorBoundary tabTitle={tab.title} onClose={() => useTabs.getState().closeTab(tab.id)}>
                  <TabPane tab={tab} active={active} visible={active} {...settingsProps} />
                </TabErrorBoundary>
              </StudioTerminalControlsHost.Provider>
            </div>
          );
        })}
      </StudioPresentationContext.Provider>
      {tabs.some((tab) => tab.id === activeTabId) ? null : <StudioEmptyState onNewTerminal={onNewTerminal} />}
    </div>
  );
}

export default function StudioShell() {
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);
  const sidebarOpen = useStudioLayout((s) => s.sidebarOpen);
  const rightPanelOpen = useStudioLayout((s) => s.rightPanelOpen);
  const [controlsHost, setControlsHost] = useState<HTMLDivElement | null>(null);
  const activeTab = tabs.find((tab) => tab.id === activeTabId);
  const settingsActive = activeTab?.kind === "settings";
  const newTerminal = useStudioEnvironment();
  const history = useTabHistory(activeTabId, tabs.map((tab) => tab.id));
  const [settingsSection, setSettingsSection] = useStudioSettingsSection();
  const closeSettings = () => {
    if (activeTab?.kind !== "settings") return;
    if (activeTab.closable) useTabs.getState().closeTab(activeTab.id);
    else history.step(-1);
  };
  const titlebar = (
    <StudioTitlebar
      canBack={history.canBack}
      canForward={history.canForward}
      onBack={() => history.step(-1)}
      onForward={() => history.step(1)}
    />
  );

  const startTerminal = () => { void newTerminal(); };
  const layout = {
    "data-page": settingsActive ? "settings" : "workspace",
    "data-sidebar": sidebarOpen || settingsActive ? "open" : "closed",
    "data-right": rightPanelOpen && !settingsActive ? "open" : "closed",
  };
  const left = settingsActive
    ? <StudioSettingsNav section={settingsSection} onSectionChange={setSettingsSection} onBack={closeSettings} />
    : <StudioSidebar activeTab={activeTab} onNewTerminal={startTerminal} />;
  const bar = settingsActive
    ? <StudioSettingsHeader section={settingsSection} onClose={closeSettings} />
    : <StudioTabBar leading={sidebarOpen ? null : titlebar} activeTab={activeTab} controlsHostRef={setControlsHost} onNewTerminal={startTerminal} />;
  const leftVisible = layout["data-sidebar"] === "open";

  return (
    <div className="studio-root" {...layout}>
      {leftVisible ? <div className="studio-titlebar-left titlebar-drag">{settingsActive ? null : titlebar}</div> : null}
      <StudioRail activeTab={activeTab} />
      {leftVisible ? left : null}
      <main className="studio-main">
        {bar}
        <StudioPanes controlsHost={controlsHost} settingsSection={settingsSection} onSettingsSectionChange={setSettingsSection} onNewTerminal={startTerminal} />
      </main>
      {layout["data-right"] === "open" ? <StudioRightPanel activeTab={activeTab} /> : null}
      <StudioStatusBar />
    </div>
  );
}
