import { useEffect, useRef, useState } from "react";
import { GitBranch } from "lucide-react";
import { EmptyState } from "../studio/shell/EmptyState.js";
import { SOURCE_CONTROL_COPY } from "./source-control-model.js";
import type { SourceControlPort } from "./source-control-port.js";
import { SourceControlDiffCard, SourceControlDiffToolbar, type SourceControlDiffLayout } from "./SourceControlDiff.js";
import { SourceControlLoadError } from "./SourceControlParts.js";
import { SourceControlSidebar } from "./SourceControlSidebar.js";
import type { SourceControlSidebarState } from "./source-control-session.js";
import { useSourceControl } from "./use-source-control.js";
import { useReviewBatch, type SourceControlReview } from "./use-review-batch.js";
import { ReviewBatchPanel } from "../agents/ReviewBatchPanel.js";

export interface SourceControlViewProps {
  port: SourceControlPort;
  onOpenFile?: (path: string) => void;
  /** 3h.4 line comments batched to agents; without it diff lines offer no Comment action. */
  review?: SourceControlReview;
  /** The file the view opens on (a "<file> (diff)" tab). */
  initialPath?: string | null;
  /**
   * Figma 3h.1 with a diff tab: the sidebar lives in the right panel. When set, the view draws no sidebar of its own
   * and hands its sidebar state here on every render, then null when it unmounts.
   */
  onSidebar?: (sidebar: SourceControlSidebarState | null) => void;
}

/** 3h.1 "Source control · changes + diff" `3052:14429`: every changed file's diff, with the commit panel beside it. */
export function SourceControlView({ port, onOpenFile, review, initialPath, onSidebar }: SourceControlViewProps) {
  const view = useSourceControl(port);
  const batch = useReviewBatch(review, `Review · ${view.status?.branch ?? "changes"}`);
  const [layout, setLayout] = useState<SourceControlDiffLayout>("unified");
  const [expandedState, setExpanded] = useState<string[] | null>(null);
  const [viewed, setViewed] = useState<string[]>([]);
  const filesRef = useRef<HTMLDivElement>(null);
  const statusFiles = view.status?.files ?? [];
  // A "<file> (diff)" tab lists its file first (Figma 3h.1); the rest keep the repo's order.
  const pinned = initialPath ? statusFiles.find((file) => file.path === initialPath) : undefined;
  const files = pinned ? [pinned, ...statusFiles.filter((file) => file !== pinned)] : statusFiles;
  const expanded = expandedState ?? (files[0] ? [files[0].path] : []);
  const activePath = view.selectedPath ?? files[0]?.path ?? null;
  const activeIndex = files.findIndex((file) => file.path === activePath);
  const expandedSet = new Set(expanded);
  const viewedSet = new Set(viewed);

  const toggle = (path: string) => setExpanded(expanded.includes(path) ? expanded.filter((entry) => entry !== path) : [...expanded, path]);
  const reveal = (path: string) => {
    view.select(path);
    if (!expanded.includes(path)) setExpanded([...expanded, path]);
    const card = [...(filesRef.current?.querySelectorAll<HTMLElement>("[data-file]") ?? [])].find((element) => element.dataset.file === path);
    card?.scrollIntoView?.({ block: "nearest" });
  };
  // Each new initial file is revealed once (Web reuses one window for every "<file> (diff)" open).
  const revealedInitial = useRef<string | null>(null);
  const initialReady = Boolean(initialPath && files.some((file) => file.path === initialPath));
  useEffect(() => {
    if (!initialPath || !initialReady || revealedInitial.current === initialPath) return;
    revealedInitial.current = initialPath;
    // Only the opened file is expanded; the others start collapsed.
    view.select(initialPath);
    setExpanded([initialPath]);
  }, [initialPath, initialReady, view]);
  // Handed over after every render so the panel's sidebar and this page never disagree.
  useEffect(() => { onSidebar?.({ view, port, activePath, onSelect: reveal }); });
  useEffect(() => () => onSidebar?.(null), [onSidebar]);
  const toggleViewed = (path: string) => {
    const nowViewed = !viewed.includes(path);
    setViewed(nowViewed ? [...viewed, path] : viewed.filter((entry) => entry !== path));
    if (nowViewed) setExpanded(expanded.filter((entry) => entry !== path));
  };

  return (
    <div className="st-sc-view ph-no-capture">
      <div className="st-sc-main">
        {view.loadState === "error" ? <SourceControlLoadError stale={view.status !== null} notRepository={view.loadErrorKind === "not_a_repository"} onRetry={() => void view.refresh()} /> : null}
        {view.status && files.length === 0 ? (
          <EmptyState icon={GitBranch} title={SOURCE_CONTROL_COPY.emptyTitle} description={SOURCE_CONTROL_COPY.emptyDescription} />
        ) : null}
        {view.status && files.length > 0 ? (
          <>
            <SourceControlDiffToolbar status={view.status} layout={layout} onLayoutChange={setLayout}
              onPrevious={activeIndex > 0 ? () => reveal(files[activeIndex - 1]!.path) : undefined}
              onNext={activeIndex >= 0 && activeIndex < files.length - 1 ? () => reveal(files[activeIndex + 1]!.path) : undefined} />
            <div className="st-sc-files" ref={filesRef}>
              {files.map((file) => (
                <SourceControlDiffCard key={file.path} file={file} entry={view.diffs[file.path]} expanded={expandedSet.has(file.path)}
                  viewed={viewedSet.has(file.path)} layout={layout} onToggle={() => toggle(file.path)} onToggleViewed={() => toggleViewed(file.path)}
                  loadDiff={view.loadDiff} onOpenFile={onOpenFile}
                  onComment={batch.addComment ? (line, body) => batch.addComment!({ path: file.path, line, body }) : undefined} />
              ))}
            </div>
          </>
        ) : null}
      </div>
      {onSidebar ? null : <SourceControlSidebar view={view} port={port} activePath={activePath} onSelect={reveal} />}
      {review && batch.batchId ? (
        <div className="st-sc-review-float">
          <ReviewBatchPanel client={review.client as Parameters<typeof ReviewBatchPanel>[0]["client"]} batchId={batch.batchId} revision={batch.revision} agents={review.agents} onClose={batch.close} />
        </div>
      ) : null}
    </div>
  );
}
