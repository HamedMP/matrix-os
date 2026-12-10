"use client";

import { FolderTree, Globe2, Search, type LucideIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState, type ComponentType, type ReactNode } from "react";
import { BrowserPreviewTab, type Ws9BrowserPreviewSource as BrowserPreviewSource } from "./BrowserPreviewTab";
import type { FilesExplorerProps } from "./FilesExplorer";
import { FilesTree } from "./FilesTree";
import type { FilesComputer, FilesProjectRef } from "./files-provider";
import { ProjectSearchPanel } from "./ProjectSearchPanel";
import { Button } from "../Button";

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

type RootState = { key: string; attempt: number; root: string | null; failed: boolean };
type ProjectFilesRoot =
  | { kind: "locating" }
  | { kind: "unplaced" }
  | { kind: "failed"; retry: () => void }
  | { kind: "root"; root: string };

/**
 * The project's folder as the computer's Files API addresses it. A gateway takes home-relative paths
 * and only it knows its home, so it is asked (`projectRoot`); a provider without that (This computer)
 * takes the absolute folder. The gateway's "no such project here" (null) is `unplaced`; a failed
 * lookup (offline, 5xx, timeout) is `failed` and can be retried.
 */
function useProjectFilesRoot(computer: FilesComputer | null, context: StudioRightPanelContext): ProjectFilesRoot {
  const provider = computer?.provider ?? null;
  const project = context.project ?? null;
  const asks = Boolean(provider?.projectRoot);
  const key = computer && project ? [computer.id, project.id ?? "", project.slug].join("\u0000") : "";
  const [attempt, setAttempt] = useState(0);
  const [resolved, setResolved] = useState<RootState | null>(null);
  // Asked once per computer + project (`key`) and per Retry; a provider object recreated per render doesn't re-ask.
  const lookup = useEffectEvent((signal: AbortSignal) =>
    provider?.projectRoot && project ? provider.projectRoot(project, signal) : Promise.resolve(null));
  useEffect(() => {
    if (!asks || !key) return;
    const controller = new AbortController();
    lookup(controller.signal).then(
      (root) => { if (!controller.signal.aborted) setResolved({ key, attempt, root, failed: false }); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[files] Project folder lookup failed:", error instanceof Error ? error.name : "UnknownError");
        setResolved({ key, attempt, root: null, failed: true });
      },
    );
    return () => controller.abort();
  }, [asks, key, attempt]);
  if (!computer) return { kind: "unplaced" };
  if (!asks) return context.projectPath === null ? { kind: "unplaced" } : { kind: "root", root: context.projectPath };
  if (!project) return { kind: "unplaced" };
  if (resolved?.key !== key || resolved.attempt !== attempt) return { kind: "locating" };
  if (resolved.failed) return { kind: "failed", retry: () => setAttempt((count) => count + 1) };
  return resolved.root === null ? { kind: "unplaced" } : { kind: "root", root: resolved.root };
}

const STATUS = "p-4 text-[12px] opacity-60";

function ProjectRootGate({ state, children }: { state: ProjectFilesRoot; children: (root: string) => ReactNode }) {
  if (state.kind === "root") return <>{children(state.root)}</>;
  if (state.kind === "locating") return <p role="status" className={STATUS}>Finding the project's files…</p>;
  if (state.kind === "unplaced") return <p role="status" className={STATUS}>This project's files aren't available on this computer.</p>;
  return (
    <div role="status" className="flex items-center gap-2 p-4 text-[12px]">
      <span className="opacity-60">Couldn't find the project's files.</span>
      <Button tone="studio" variant="ghost" size="sm" onClick={state.retry}>Retry</Button>
    </div>
  );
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
    return <ProjectRootGate state={root}>{(path) => <FilesPanelTab computer={computer} projectPath={path} onOpenFile={(_target, file) => context.openFile(file)} />}</ProjectRootGate>;
  }
  function SearchTab({ context }: { context: StudioRightPanelContext }) {
    const computer = context.computerId ? deps.computerFor(context.computerId) : null;
    const root = useProjectFilesRoot(computer, context);
    if (!computer || !focused(context)) return <NothingFocused what="search" />;
    return <ProjectRootGate state={root}>{(path) => <ProjectSearchPanel computer={computer} root={path} onOpenAt={(file, line) => context.openFile(file, { line })} />}</ProjectRootGate>;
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
