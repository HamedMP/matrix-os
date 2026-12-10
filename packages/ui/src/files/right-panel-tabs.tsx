"use client";

import { FolderTree, Globe2, Search, type LucideIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ComponentType } from "react";
import { BrowserPreviewTab, type Ws9BrowserPreviewSource as BrowserPreviewSource } from "./BrowserPreviewTab";
import type { FilesExplorerProps } from "./FilesExplorer";
import { FilesTree } from "./FilesTree";
import type { FilesComputer, FilesProjectRef } from "./files-provider";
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
  /** The active project's folder on its computer, absolute (Source control, terminal cwd). */
  projectPath: string | null;
  /** The active project's identity (WS-3); Files and Search ask the computer where it lives. */
  project?: FilesProjectRef | null;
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

type RootState = { key: string; root: string | null };

/**
 * The project's folder as the computer's Files API addresses it. A gateway takes home-relative paths
 * and only it knows its home, so it is asked (`projectRoot`); a provider without that (This Mac)
 * takes the absolute folder. `undefined` while asking, `null` when the computer can't place it.
 */
function useProjectFilesRoot(computer: FilesComputer | null, context: StudioRightPanelContext): string | null | undefined {
  const provider = computer?.provider ?? null;
  const project = context.project ?? null;
  const asks = Boolean(provider?.projectRoot);
  const key = computer && project ? [computer.id, project.id ?? "", project.slug].join("\u0000") : "";
  const [resolved, setResolved] = useState<RootState | null>(null);
  // Asked once per computer + project (`key`); a provider object recreated per render doesn't re-ask.
  const lookup = useEffectEvent((signal: AbortSignal) =>
    provider?.projectRoot && project ? provider.projectRoot(project, signal) : Promise.resolve(null));
  useEffect(() => {
    if (!asks || !key) return;
    const controller = new AbortController();
    lookup(controller.signal).then(
      (root) => { if (!controller.signal.aborted) setResolved({ key, root }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[files] Project folder lookup failed:", error instanceof Error ? error.name : "UnknownError");
        setResolved({ key, root: null });
      },
    );
    return () => controller.abort();
  }, [asks, key]);
  if (!computer) return null;
  if (!asks) return context.projectPath;
  if (!project) return null;
  return resolved?.key === key ? resolved.root : undefined;
}

function Unplaced() {
  return <p role="status" className="p-4 text-[12px] opacity-60">This project's files aren't available on this computer.</p>;
}

function Locating() {
  return <p role="status" className="p-4 text-[12px] opacity-60">Finding the project's files…</p>;
}

/**
 * F-15 / F-16: the Files and Search tabs for WS-3's right panel. Each host
 * registers them with one line:
 * `for (const tab of createWs9RightPanelTabs({ computerFor })) registerRightPanelTab(tab)`.
 */
export function createWs9RightPanelTabs(deps: Ws9RightPanelDeps): readonly Ws9RightPanelTab[] {
  const focused = (context: StudioRightPanelContext) => context.projectPath !== null || Boolean(context.project);
  function FilesTab({ context }: { context: StudioRightPanelContext }) {
    const computer = context.computerId ? deps.computerFor(context.computerId) : null;
    const root = useProjectFilesRoot(computer, context);
    if (!computer || !focused(context)) return <NothingFocused what="files" />;
    if (root === undefined) return <Locating />;
    if (root === null) return <Unplaced />;
    return <FilesPanelTab computer={computer} projectPath={root} onOpenFile={(_target, path) => context.openFile(path)} />;
  }
  function SearchTab({ context }: { context: StudioRightPanelContext }) {
    const computer = context.computerId ? deps.computerFor(context.computerId) : null;
    const root = useProjectFilesRoot(computer, context);
    if (!computer || !focused(context)) return <NothingFocused what="search" />;
    if (root === undefined) return <Locating />;
    if (root === null) return <Unplaced />;
    return <ProjectSearchPanel computer={computer} root={root} onOpenAt={(path, line) => context.openFile(path, { line })} />;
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
