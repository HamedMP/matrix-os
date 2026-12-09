import { useEffect } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Ellipsis, FileText } from "lucide-react";
import { Button } from "../Button.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { Menu, type MenuEntry } from "../studio/shell/Menu.js";
import { changeSummary, SOURCE_CONTROL_COPY, splitDiffRows } from "./source-control-model.js";
import type { SourceControlDiffLine, SourceControlFile, SourceControlHunk, SourceControlStatus } from "./source-control-port.js";
import { SourceControlLineCounts } from "./SourceControlParts.js";
import type { SourceControlDiffEntry } from "./use-source-control.js";

export type SourceControlDiffLayout = "unified" | "split";

const SIGN = { context: "", add: "+", del: "-" } as const;

function UnifiedLine({ line }: { line: SourceControlDiffLine }) {
  return (
    <div className="st-sc-line" data-kind={line.kind}>
      <span className="st-sc-num" aria-hidden>{line.oldLine ?? ""}</span>
      <span className="st-sc-num" aria-hidden>{line.newLine ?? ""}</span>
      <span className="st-sc-sign" aria-hidden>{SIGN[line.kind]}</span>
      <span className="st-sc-code">{line.text}</span>
    </div>
  );
}

function SplitHalf({ line, side }: { line: SourceControlDiffLine | null; side: "old" | "new" }) {
  return (
    <div className="st-sc-half" data-kind={line?.kind ?? "empty"}>
      <span className="st-sc-num" aria-hidden>{(side === "old" ? line?.oldLine : line?.newLine) ?? ""}</span>
      <span className="st-sc-sign" aria-hidden>{line && line.kind !== "context" ? SIGN[line.kind] : ""}</span>
      <span className="st-sc-code">{line?.text ?? ""}</span>
    </div>
  );
}

function Hunk({ hunk, layout }: { hunk: SourceControlHunk; layout: SourceControlDiffLayout }) {
  return (
    <div className="st-sc-hunk">
      <div className="st-sc-hunk-header">{hunk.header}</div>
      {layout === "unified"
        ? hunk.lines.map((line) => <UnifiedLine key={`${line.kind}:${line.oldLine ?? ""}:${line.newLine ?? ""}`} line={line} />)
        : splitDiffRows(hunk).map((row) => (
            <div key={`${row.left?.oldLine ?? ""}:${row.right?.newLine ?? ""}`} className="st-sc-split-row" data-split-row>
              <SplitHalf line={row.left} side="old" />
              <SplitHalf line={row.right} side="new" />
            </div>
          ))}
    </div>
  );
}

/** The hunks of one file, or its loading/error line. Shared by 3h.1's file cards and 83.7's inline diff. */
export function SourceControlFileDiff({ path, entry, layout = "unified", density }: { path: string; entry: SourceControlDiffEntry | undefined; layout?: SourceControlDiffLayout; density?: "compact" }) {
  return (
    <section className="st-sc-diff" aria-label={`Diff of ${path}`} aria-busy={!entry || entry.state === "loading" ? true : undefined} data-density={density}>
      {entry?.state === "ready"
        ? entry.diff.hunks.map((hunk) => <Hunk key={hunk.header} hunk={hunk} layout={layout} />)
        : entry?.state === "error" ? <p className="st-sc-diff-note">{SOURCE_CONTROL_COPY.diffError}</p> : null}
    </section>
  );
}

export interface SourceControlDiffCardProps {
  file: SourceControlFile;
  entry: SourceControlDiffEntry | undefined;
  expanded: boolean;
  viewed: boolean;
  layout: SourceControlDiffLayout;
  onToggle(): void;
  onToggleViewed(): void;
  loadDiff(path: string): void;
  onOpenFile?: (path: string) => void;
}

/** File card `3052:14877`: chevron, file icon, path, +/−, Viewed and ⋯, then the hunks when expanded. */
export function SourceControlDiffCard({ file, entry, expanded, viewed, layout, onToggle, onToggleViewed, loadDiff, onOpenFile }: SourceControlDiffCardProps) {
  useEffect(() => { if (expanded) loadDiff(file.path); }, [expanded, file.path, loadDiff]);
  const items: MenuEntry[] = [
    ...(onOpenFile ? [{ id: "open", label: "Open file", icon: FileText, onSelect: () => onOpenFile(file.path) }] : []),
    { id: "toggle", label: expanded ? "Collapse" : "Expand", onSelect: onToggle },
  ];
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <article className="st-sc-card" data-file={file.path} aria-label={file.path}>
      <header className="st-sc-card-header">
        <button type="button" className="st-sc-card-toggle" aria-expanded={expanded} aria-label={`${expanded ? "Collapse" : "Expand"} ${file.path}`} onClick={onToggle}>
          <Chevron aria-hidden strokeWidth={1.75} className="st-sc-chevron" />
          <FileText aria-hidden strokeWidth={1.75} className="st-sc-file-icon" />
          <span className="st-sc-card-path">{file.path}</span>
        </button>
        <SourceControlLineCounts additions={file.additions} deletions={file.deletions} />
        <Button tone="studio" variant="ghost" size="sm" aria-pressed={viewed} onClick={onToggleViewed}>Viewed</Button>
        <Menu label={`Actions for ${file.path}`} align="end" sections={[{ id: "file", items }]}
          trigger={<IconButton icon={Ellipsis} label={`More actions for ${file.path}`} />} />
      </header>
      {expanded ? <SourceControlFileDiff path={file.path} entry={entry} layout={layout} /> : null}
    </article>
  );
}

export interface SourceControlDiffToolbarProps {
  status: SourceControlStatus;
  layout: SourceControlDiffLayout;
  onLayoutChange(layout: SourceControlDiffLayout): void;
  onPrevious?: () => void;
  onNext?: () => void;
}

/** Diff toolbar `3052:14776`: branch, base, totals, Unified/Split and previous/next file. */
export function SourceControlDiffToolbar({ status, layout, onLayoutChange, onPrevious, onNext }: SourceControlDiffToolbarProps) {
  return (
    <div className="st-sc-toolbar" role="toolbar" aria-label="Diff">
      <span className="st-sc-toolbar-branch">{status.branch}</span>
      {status.base ? <span className="st-sc-toolbar-muted st-sc-toolbar-base">vs {status.base}</span> : null}
      <span className="st-sc-toolbar-muted">{changeSummary(status.files)}</span>
      <span className="st-sc-spacer" />
      <div className="st-view-switcher" role="radiogroup" aria-label="Diff layout">
        {(["unified", "split"] as const).map((mode) => (
          <button key={mode} type="button" role="radio" aria-checked={layout === mode} className="st-view-switcher-item" onClick={() => onLayoutChange(mode)}>
            {mode === "unified" ? "Unified" : "Split"}
          </button>
        ))}
      </div>
      <IconButton icon={ArrowLeft} label="Previous file" disabled={!onPrevious} onClick={onPrevious} />
      <IconButton icon={ArrowRight} label="Next file" disabled={!onNext} onClick={onNext} />
    </div>
  );
}
