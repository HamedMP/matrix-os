import { Sparkles } from "@renderer/lib/hugeicons";
import { Component, useContext, type ErrorInfo, type ReactNode } from "react";
import { Button, EmptyState } from "../../design/primitives";
import type { Tab } from "../../stores/tabs";
import TaskWorkspace from "../workspace/TaskWorkspace";
import TerminalView from "../terminal/TerminalView";
import SettingsView, { type SettingsSectionId } from "../settings/SettingsView";
import HomeTab from "./HomeTab";
import AppLauncher from "../embeds/AppLauncher";
import TerminalsTab from "../terminal/TerminalsTab";
import EmbedHost from "../embeds/EmbedHost";
import { tabEmbedPersistence } from "../embeds/tab-embed-persistence";
import FilesWorkspace from "../files/FilesWorkspace";
import WorkTab from "../work/WorkTab";
import { StudioBoundChatTab } from "../chat/StudioBoundChatTab";
import BrowserTab from "../browser/Ws9NativeBrowser";
import DesktopEditorWorkspace from "../editor/DesktopEditorWorkspace";
import NotesWorkspace from "../notes/NotesWorkspace";
import DesktopChatCollaboration from "../chat/DesktopChatCollaboration";
import { DesktopSharedTerminal } from "../terminal/DesktopSharedTerminal";
import { StudioSurfacePane } from "../studio/StudioSurfacePane";
import { StudioTerminalPanes } from "../studio/StudioTerminalPanes";
import { InStudioPaneContext, StudioPaneControlsHostContext, StudioPaneFindRequestContext } from "../studio/studio-pane-context";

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
  onSettingsClose,
}: {
  tab: Tab;
  active: boolean;
  visible?: boolean;
  layoutRevision?: string;
  visualScale?: number;
  settingsSection?: SettingsSectionId;
  onSettingsSectionChange?: (section: SettingsSectionId) => void;
  /** Studio's full-view Settings: its header × (same as Back to app). */
  onSettingsClose?: () => void;
}) {
  // D42: a terminal hosted in Studio follows the app Light/Dark mode; Desktop and Canvas keep their look.
  const inStudio = useContext(InStudioPaneContext);
  const paneControlsHost = useContext(StudioPaneControlsHostContext);
  const paneFindRequest = useContext(StudioPaneFindRequestContext);
  switch (tab.kind) {
    case "home":
      return <HomeTab active={active} layoutRevision={layoutRevision} visualScale={visualScale} />;
    case "browser":
      return <BrowserTab active={active} layoutRevision={layoutRevision} visualScale={visualScale} tabId={tab.id} />;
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
      if (tab.studioRef?.kind === "chat") return <StudioBoundChatTab chat={tab.studioRef} tabId={tab.id} title={tab.chatTitle ?? tab.title} active={active} visible={visible} />;
      return <WorkTab tabId={tab.id} route="chat" active={active} visible={visible} initialChatId={tab.chatId} initialChatView={tab.chatView} initialChatTitle={tab.chatTitle} sharedScopeId={tab.sharedScopeId} />;
    case "terminals":
      return <TerminalsTab active={active} visible={visible} visualScale={visualScale} studioTabId={inStudio ? tab.id : undefined} />;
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
        ? <EmbedHost kind="shared-app" target={tab.sharedAppTarget} active={active} visible={visible} layoutRevision={layoutRevision} visualScale={visualScale} {...tabEmbedPersistence(tab.id)} />
        : tab.slug
        ? <EmbedHost kind="app" slug={tab.slug} appIdentity={tab.appIdentity} active={active} visible={visible} layoutRevision={layoutRevision} visualScale={visualScale} {...tabEmbedPersistence(tab.id)} />
        : null;
    case "project":
      return <WorkTab route="project" projectSlug={tab.projectSlug} active={active} visible={visible} initialChatId={tab.chatId} initialChatTitle={tab.chatTitle} />;
    case "task":
      return tab.taskId ? <TaskWorkspace taskId={tab.taskId} projectSlug={tab.projectSlug} active={active} /> : null;
    case "terminal":
      return tab.sharedScopeId
        ? <DesktopSharedTerminal scopeId={tab.sharedScopeId} />
        : tab.sessionName && inStudio
        // Studio hosts Herdr panes: ⌘D / ⌘⇧D split the tab with client-side panes (spec 2706).
        ? <StudioTerminalPanes tabId={tab.id} sessionName={tab.sessionName} active={active} visualScale={visualScale} followAppTheme controlsHost={paneControlsHost} findRequest={paneFindRequest} />
        : tab.sessionName
        ? <TerminalView sessionName={tab.sessionName} active={active} visualScale={visualScale} />
        : null;
    case "settings":
      return <SettingsView automaticCreditRefreshEnabled={visible} active={active && visible} section={settingsSection} onSectionChange={onSettingsSectionChange} onClose={onSettingsClose} />;
    case "shared":
      return <DesktopChatCollaboration />;
    case "studio":
      return tab.studioRef ? <StudioSurfacePane tabId={tab.id} studioRef={tab.studioRef} active={active} /> : null;
    default:
      return null;
  }
}
