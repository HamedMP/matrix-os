"use client";

import { FolderTree, Globe2, Search, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";
import { BrowserPreviewTab, type Ws9BrowserPreviewSource as BrowserPreviewSource } from "./BrowserPreviewTab";
import type { FilesExplorerProps } from "./FilesExplorer";
import { FilesTree } from "./FilesTree";
import type { FilesComputer } from "./files-provider";
import { ProjectSearchPanel } from "./ProjectSearchPanel";

/** F-15 Files tab: the same explorer, rows, previews and menus as the window, in the panel variant. */
export function FilesPanelTab({ computer, projectPath, onOpenFile }: {
  computer: FilesComputer;
  projectPath: string;
  onOpenFile: FilesExplorerProps["onOpenFile"];
}) {
  // Figma 3b.6: the project as a tree. A new project or computer starts a new tree.
  return <FilesTree key={`${computer.id}\u0000${projectPath}`} computer={computer} root={projectPath} onOpenFile={(target, path, entry) => onOpenFile?.(target, path, entry)} />;
}

// swarm-stub: WS-3 `RightPanelTab` context prop (D22). Same fields WS-3 passes to `component`.
export interface StudioRightPanelContext {
  computerId: string | null;
  /** The active project's folder, home-relative. */
  projectPath: string | null;
  openFile: (path: string, options?: { line?: number }) => void;
}

export interface Ws9RightPanelDeps {
  /** The Files provider of a Studio computer id (WS-3 `clientFor(computerId)`), or null. */
  computerFor: (computerId: string) => FilesComputer | null;
  /** B-14 Browser preview; the Preview tab is registered only with it. */
  browserPreview?: Ws9BrowserPreviewSource;
}

export type Ws9BrowserPreviewSource = BrowserPreviewSource<StudioRightPanelContext>;

/** WS-3 `RightPanelTab` shape: `{ id, label, icon, component({ context }), order?, flag? }`. */
export interface Ws9RightPanelTab {
  id: "files" | "search" | "browser-preview";
  label: string;
  icon: LucideIcon;
  component: ComponentType<{ context: StudioRightPanelContext }>;
  order?: number;
  flag?: string;
}

function NothingFocused({ what }: { what: string }) {
  return <p role="status" className="p-4 text-[12px] opacity-60">Open a project to see its {what}.</p>;
}

/**
 * F-15 / F-16: the Files and Search tabs for WS-3's right panel. Each host
 * registers them with one line:
 * `for (const tab of createWs9RightPanelTabs({ computerFor })) registerRightPanelTab(tab)`.
 */
export function createWs9RightPanelTabs(deps: Ws9RightPanelDeps): readonly Ws9RightPanelTab[] {
  function FilesTab({ context }: { context: StudioRightPanelContext }) {
    const computer = context.computerId ? deps.computerFor(context.computerId) : null;
    if (!computer || context.projectPath === null) return <NothingFocused what="files" />;
    return <FilesPanelTab computer={computer} projectPath={context.projectPath} onOpenFile={(_target, path) => context.openFile(path)} />;
  }
  function SearchTab({ context }: { context: StudioRightPanelContext }) {
    const computer = context.computerId ? deps.computerFor(context.computerId) : null;
    if (!computer || context.projectPath === null) return <NothingFocused what="search" />;
    return <ProjectSearchPanel computer={computer} root={context.projectPath} onOpenAt={(path, line) => context.openFile(path, { line })} />;
  }
  const preview = deps.browserPreview;
  function PreviewTab({ context }: { context: StudioRightPanelContext }) {
    return preview ? <BrowserPreviewTab context={context} source={preview} /> : null;
  }
  return [
    // Figma 3b.14 order: Files 10, Changes 20, Search 30, Preview 40 (a tie with Changes opened the panel on Changes).
    { id: "files", label: "Files", icon: FolderTree, component: FilesTab, order: 10, flag: "studio_v2_ws9" },
    { id: "search", label: "Search", icon: Search, component: SearchTab, order: 30, flag: "studio_v2_ws9" },
    ...(preview ? [{ id: "browser-preview" as const, label: "Preview", icon: Globe2, component: PreviewTab, order: 40, flag: "studio_v2_ws9" }] : []),
  ];
}
