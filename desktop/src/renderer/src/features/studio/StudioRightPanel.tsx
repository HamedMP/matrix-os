// Studio right sidebar: an explorer for the active project or Matrix Home,
// reusing Matrix's InspectorFilesPanel. Header and activity-tile recipe from
// Orca's RightSidebar (MIT, Copyright (c) 2026 Lovecast Inc.); see
// THIRD_PARTY_NOTICES.md.
import { useMemo } from "react";
import { Files } from "lucide-react";
import type { Tab } from "../../stores/tabs";
import { useBoard } from "../../stores/board";
import { useShellSessions } from "../../stores/shell-sessions";
import { InspectorFilesPanel } from "../panels/InspectorFilesPanel";
import type { WorkFilesScope } from "../work/work-files-scope";
import { RightPanelToggle } from "./StudioTabBar";
import { ICON_STROKE } from "./studio-parts";

const HOME_SCOPE: WorkFilesScope = { kind: "home", chatId: "studio-explorer" };

function useExplorerScope(activeTab: Tab | undefined): { scope: WorkFilesScope; label: string } {
  const projects = useBoard((s) => s.projects);
  const sessions = useShellSessions((s) => s.sessions);
  return useMemo(() => {
    let project = activeTab?.kind === "project" || activeTab?.kind === "work"
      ? projects.find((p) => p.slug === activeTab.projectSlug)
      : undefined;
    if (!project && activeTab?.kind === "terminal") {
      const projectId = sessions.find((s) => s.name === activeTab.sessionName)?.projectId;
      project = projectId ? projects.find((p) => p.id === projectId || p.slug === projectId) : undefined;
    }
    if (!project) return { scope: HOME_SCOPE, label: "Matrix Home" };
    const projectId = project.id ?? project.slug;
    return { scope: { kind: "project", chatId: `studio-explorer:${projectId}`, projectId, label: project.name }, label: project.name };
  }, [activeTab, projects, sessions]);
}

export function StudioRightPanel({ activeTab }: { activeTab: Tab | undefined }) {
  const { scope, label } = useExplorerScope(activeTab);
  return (
    <aside className="studio-right" aria-label="Explorer">
      <div className="studio-right-header titlebar-drag">
        <div className="studio-right-activity">
          <button type="button" className="studio-activity-tile" data-active="" aria-label="Explorer" title="Explorer">
            <span><Files size={14} strokeWidth={ICON_STROKE} /></span>
          </button>
        </div>
        <RightPanelToggle />
      </div>
      <div className="studio-right-body">
        <div className="studio-right-path"><span>{label}</span></div>
        <div className="studio-right-files">
          <InspectorFilesPanel scope={scope} rootLabel={label} scopeLabel={label} browserOnly forceList />
        </div>
      </div>
    </aside>
  );
}
