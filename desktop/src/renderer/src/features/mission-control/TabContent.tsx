import { Sparkles } from "@renderer/lib/hugeicons";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, EmptyState } from "../../design/primitives";
import type { Tab } from "../../stores/tabs";
import TerminalView from "../terminal/TerminalView";
import SettingsView, { type SettingsSectionId } from "../settings/SettingsView";
import HomeTab from "./HomeTab";
import AppLauncher from "../embeds/AppLauncher";
import TerminalsTab from "../terminal/TerminalsTab";
import EmbedHost from "../embeds/EmbedHost";
import FilesWorkspace from "../files/FilesWorkspace";
import WorkTab from "../work/WorkTab";
import BrowserTab from "../browser/BrowserTab";
import DesktopEditorWorkspace from "../editor/DesktopEditorWorkspace";
import NotesWorkspace from "../notes/NotesWorkspace";
import DesktopChatCollaboration from "../chat/DesktopChatCollaboration";
import { DesktopSharedTerminal } from "../terminal/DesktopSharedTerminal";
import { DesktopControlTower } from "../control-tower/DesktopControlTower";
import { useConnection } from "../../stores/connection";
import type { FactoryEmployee } from "@matrix-os/contracts/factory/client";

/** Open computer switches Electron Desktop to the employee's factory computer. */
function openEmployeeComputer(employee: FactoryEmployee): void {
  void useConnection.getState().selectRuntime(employee.runtimeSlot).catch((error: unknown) => {
    console.warn("[control-tower] computer switch failed:", error instanceof Error ? error.name : typeof error);
  });
}

export class TabErrorBoundary extends Component<{
  children: ReactNode;
  tabTitle: string;
  onClose: () => void;
}, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn(
      `[tabs] ${this.props.tabTitle} workspace failed (${error.name}; component stack: ${info.componentStack ? "present" : "missing"})`,
    );
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <EmptyState
        icon={<Sparkles size={28} />}
        headline={`${this.props.tabTitle} couldn't open`}
        description="Close this tab and try again. Your project and task data are safe."
        action={<Button variant="primary" onClick={this.props.onClose}>Close tab</Button>}
      />
    );
  }
}

export function TabPane({
  tab,
  active,
  visible = active,
  layoutRevision,
  visualScale = 1,
  settingsSection,
  onSettingsSectionChange,
}: {
  tab: Tab;
  active: boolean;
  visible?: boolean;
  layoutRevision?: string;
  visualScale?: number;
  settingsSection?: SettingsSectionId;
  onSettingsSectionChange?: (section: SettingsSectionId) => void;
}) {
  switch (tab.kind) {
    case "home":
      return <HomeTab active={active} layoutRevision={layoutRevision} visualScale={visualScale} />;
    case "browser":
      return <BrowserTab active={active} layoutRevision={layoutRevision} visualScale={visualScale} />;
    case "work":
      return <WorkTab
        tabId={tab.id}
        route={tab.workRoute ?? "chat"}
        projectSlug={tab.projectSlug}
        active={active}
        visible={visible}
        initialChatId={tab.chatId}
        initialChatView={tab.chatView}
        initialChatTitle={tab.chatTitle}
        sharedScopeId={tab.sharedScopeId}
      />;
    case "chat":
      return <WorkTab tabId={tab.id} route="chat" active={active} visible={visible} initialChatId={tab.chatId} initialChatView={tab.chatView} initialChatTitle={tab.chatTitle} sharedScopeId={tab.sharedScopeId} />;
    case "terminals":
      return <TerminalsTab active={active} visible={visible} visualScale={visualScale} />;
    case "files":
      return <FilesWorkspace />;
    case "editor":
      return <DesktopEditorWorkspace />;
    case "vscode":
      return <EmbedHost kind="code-editor" active={active} layoutRevision={layoutRevision} visualScale={visualScale} />;
    case "notes":
      return <NotesWorkspace active={active} />;
    case "apps":
      return <AppLauncher />;
    case "projects":
      return <WorkTab route="projects" active={active} visible={visible} />;
    case "app":
      return tab.sharedAppTarget
        ? <EmbedHost kind="shared-app" target={tab.sharedAppTarget} active={active} visible={visible} layoutRevision={layoutRevision} visualScale={visualScale} />
        : tab.slug
        ? <EmbedHost kind="app" slug={tab.slug} appIdentity={tab.appIdentity} active={active} visible={visible} layoutRevision={layoutRevision} visualScale={visualScale} />
        : null;
    case "project":
      return <WorkTab route="project" projectSlug={tab.projectSlug} active={active} visible={visible} initialChatId={tab.chatId} initialChatTitle={tab.chatTitle} />;
    case "terminal":
      return tab.sharedScopeId
        ? <DesktopSharedTerminal scopeId={tab.sharedScopeId} />
        : tab.sessionName
        ? <TerminalView sessionName={tab.sessionName} active={active} visualScale={visualScale} />
        : null;
    case "settings":
      return <SettingsView automaticCreditRefreshEnabled={visible} active={active && visible} section={settingsSection} onSectionChange={onSettingsSectionChange} />;
    case "shared":
      return <DesktopChatCollaboration />;
    case "control-tower":
      return <DesktopControlTower active={active && visible} onOpenComputer={openEmployeeComputer} />;
    default:
      return null;
  }
}
