"use client";

import type { ReactNode } from "react";
import { FilesExplorer, type FilesExplorerProps } from "./FilesExplorer";
import type { FilesComputer } from "./files-provider";
import { ProjectSearchPanel } from "./ProjectSearchPanel";

/** F-15 Files tab: the same explorer, rows, previews and menus as the window, in the panel variant. */
export function FilesPanelTab({ computer, projectPath, onOpenFile }: {
  computer: FilesComputer;
  projectPath: string;
  onOpenFile: FilesExplorerProps["onOpenFile"];
}) {
  return <FilesExplorer variant="panel" computers={[computer]} initialLocation={{ computerId: computer.id, path: projectPath }} onOpenFile={onOpenFile} />;
}

export interface Ws9RightPanelContext {
  /** The active project's computer and folder (home-relative). */
  computer: FilesComputer;
  projectPath: string;
  openFile: (computer: FilesComputer, path: string) => void;
  /** WS-3 `studio.openTab` for a file at a line (F-16 Enter on a match). */
  openFileAt: (computer: FilesComputer, path: string, line: number) => void;
}

export interface Ws9RightPanelTab {
  id: "files" | "search";
  label: string;
  render: (context: Ws9RightPanelContext) => ReactNode;
}

// swarm-stub: `registerRightPanelTab` from WS-3 (packages/ui/src/studio/registries). Each host adds
// one line: `for (const tab of WS9_RIGHT_PANEL_TABS) registerRightPanelTab(tab)` once WS-3 lands.
export const WS9_RIGHT_PANEL_TABS: readonly Ws9RightPanelTab[] = [
  {
    id: "files",
    label: "Files",
    render: (context) => (
      <FilesPanelTab computer={context.computer} projectPath={context.projectPath} onOpenFile={(computer, path) => context.openFile(computer, path)} />
    ),
  },
  {
    id: "search",
    label: "Search",
    render: (context) => (
      <ProjectSearchPanel computer={context.computer} root={context.projectPath} onOpenAt={(path, line) => context.openFileAt(context.computer, path, line)} />
    ),
  },
];
