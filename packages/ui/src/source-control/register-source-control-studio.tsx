import { useMemo } from "react";
import { GitBranch } from "lucide-react";
import { STUDIO_LOCAL_COMPUTER_ID } from "@matrix-os/contracts/studio";
import {
  registerRightPanelTab, registerStudioCommand, registerTabSurface, rightPanelTabs, studioCommands, tabSurfaces,
  type RightPanelContext, type TabSurfaceProps,
} from "../studio/registry/registries.js";
import type { StudioHost } from "../studio/registry/studio-host.js";
import type { SourceControlPort } from "./source-control-port.js";
import { SourceControlChangesPanel } from "./SourceControlChangesPanel.js";
import { SourceControlView } from "./SourceControlView.js";

export const SOURCE_CONTROL_FLAG = "studio_v2_chat";
export const SOURCE_CONTROL_TAB_PATH = "__source-control__";
export const SOURCE_CONTROL_RIGHT_PANEL_ID = "changes";

export interface SourceControlScope { computerId: string; projectPath: string | null }
export type CreateSourceControlPort = (scope: SourceControlScope) => SourceControlPort;

/**
 * WS-5 Studio registrations shared by Web and Electron (program D22): the right-panel Changes tab (83.7), the
 * Source control tab (3h.1) and ⌘K "Source control", all behind studio_v2_chat. Each host passes its own port
 * factory. Idempotent.
 */
export function registerSourceControlStudio(host: StudioHost, createPort: CreateSourceControlPort): void {
  function ChangesRightPanel({ context }: { context: RightPanelContext }) {
    const { computerId, projectPath } = context;
    const port = useMemo(() => createPort({ computerId, projectPath }), [computerId, projectPath]);
    return <SourceControlChangesPanel key={`${computerId}:${projectPath ?? ""}`} port={port} />;
  }
  function SourceControlTab({ tabRef }: TabSurfaceProps) {
    const computerId = tabRef.computerId;
    const port = useMemo(() => createPort({ computerId, projectPath: null }), [computerId]);
    const openFile = host.openFile ? (path: string) => host.openFile?.(computerId, path) : undefined;
    return <div className="st-sc-tab"><SourceControlView key={computerId} port={port} onOpenFile={openFile} /></div>;
  }
  if (!rightPanelTabs.get(SOURCE_CONTROL_RIGHT_PANEL_ID)) {
    registerRightPanelTab({ id: SOURCE_CONTROL_RIGHT_PANEL_ID, label: "Changes", icon: GitBranch, order: 20, flag: SOURCE_CONTROL_FLAG, component: ChangesRightPanel });
  }
  if (!tabSurfaces.get(`builtin:${SOURCE_CONTROL_TAB_PATH}`)) {
    registerTabSurface({ id: `builtin:${SOURCE_CONTROL_TAB_PATH}`, kind: "builtin", path: SOURCE_CONTROL_TAB_PATH, title: "Source control", icon: GitBranch, flag: SOURCE_CONTROL_FLAG, component: SourceControlTab });
  }
  if (!studioCommands.get("source-control.open")) {
    registerStudioCommand({
      id: "source-control.open", title: "Source control", group: "Navigate", icon: GitBranch, flag: SOURCE_CONTROL_FLAG,
      keywords: ["changes", "diff", "commit", "git", "branch", "pull request"],
      run: () => host.openTab({ kind: "builtin", computerId: STUDIO_LOCAL_COMPUTER_ID, path: SOURCE_CONTROL_TAB_PATH }, { title: "Source control" }),
    });
  }
}
