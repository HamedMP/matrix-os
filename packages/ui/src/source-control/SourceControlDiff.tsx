import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Ellipsis, FileText, MessageSquarePlus } from "lucide-react";
import { Button } from "../Button.js";
import { IconButton } from "../studio/primitives/IconButton.js";
import { Menu, type MenuEntry } from "../studio/shell/Menu.js";
import { changeSummary, SOURCE_CONTROL_COPY, splitDiffRows } from "./source-control-model.js";
import type { SourceControlDiffLine, SourceControlFile, SourceControlHunk, SourceControlStatus } from "./source-control-port.js";
import { SourceControlLineCounts } from "./SourceControlParts.js";
import type { SourceControlDiffEntry } from "./use-source-control.js";

export type SourceControlDiffLayout = "unified" | "split";

const SIGN = { context: "", add: "+", del: "-" } as const;

/** 3h.4: a review comment is added to the batch with this; it rejects when the add fails. */
export type SourceControlLineComment = (line: number, body: string) => Promise<void>;

/** The new file's line a comment refers to. Removed lines have none: a review comment's line is read in the new file. */
const commentLineOf = (line: SourceControlDiffLine) => (line.kind === "del" ? null : line.newLine ?? null);

function CommentComposer({ line, onSubmit, onCancel }: { line: number; onSubmit: SourceControlLineComment; onCancel(): void }) {
  const [body, setBody] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const label = `Comment on line ${line}`;
  const submit = () => {
    const text = body.trim();
    if (!text || state === "saving") return;
    setState("saving");
    onSubmit(line, text).then(() => onCancel(), (error: unknown) => {
      console.warn("[source-control] review comment not added:", error instanceof Error ? error.name : "UnknownError");
      setState("failed");
    });
  };
  return (
    <div className="st-sc-comment" data-comment-line={line}>
      <textarea className="st-input st-sc-comment-input" aria-label={label} placeholder="Leave a comment for the agent" value={body} rows={2} maxLength={2000}
        autoFocus onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); onCancel(); }
          else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); submit(); }
        }} />
      {state === "failed" ? <p className="st-sc-alert" role="alert">Couldn't add the comment. Try again.</p> : null}
      <div className="st-sc-comment-actions">
        <Button tone="studio" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button tone="studio" variant="primary" size="sm" disabled={!body.trim() || state === "saving"} onClick={submit}>Add to review</Button>
      </div>
    </div>
  );
}

function UnifiedLine({ line, onComment }: { line: SourceControlDiffLine; onComment?: (line: number) => void }) {
  const target = commentLineOf(line);
  return (
    <div className="st-sc-line" data-kind={line.kind}>
      {onComment && target !== null ? (
        <button type="button" className="st-sc-line-comment" aria-label={`Comment on line ${target}`} title="Comment" onClick={() => onComment(target)}>
          <MessageSquarePlus aria-hidden strokeWidth={1.75} />
        </button>
      ) : null}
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

function Hunk({ hunk, layout, comment }: { hunk: SourceControlHunk; layout: SourceControlDiffLayout; comment?: { open: number | null; onOpen(line: number): void; onSubmit: SourceControlLineComment; onClose(): void } }) {
  return (
    <div className="st-sc-hunk">
      <div className="st-sc-hunk-header">{hunk.header}</div>
      {layout === "unified"
        ? hunk.lines.map((line) => {
            const key = `${line.kind}:${line.oldLine ?? ""}:${line.newLine ?? ""}`;
            const composerHere = comment && comment.open !== null && commentLineOf(line) === comment.open;
            return (
              <div key={key}>
                <UnifiedLine line={line} onComment={comment?.onOpen} />
                {composerHere ? <CommentComposer line={comment.open!} onSubmit={comment.onSubmit} onCancel={comment.onClose} /> : null}
              </div>
            );
          })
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
export function SourceControlFileDiff({ path, entry, layout = "unified", density, onComment }: { path: string; entry: SourceControlDiffEntry | undefined; layout?: SourceControlDiffLayout; density?: "compact"; onComment?: SourceControlLineComment }) {
  // One open composer per file; comments are offered on the unified layout (3h.4).
  const [open, setOpen] = useState<number | null>(null);
  const comment = onComment && layout === "unified" ? { open, onOpen: setOpen, onSubmit: onComment, onClose: () => setOpen(null) } : undefined;
  return (
    <section className="st-sc-diff" aria-label={`Diff of ${path}`} aria-busy={!entry || entry.state === "loading" ? true : undefined} data-density={density} data-commentable={comment ? "" : undefined}>
      {entry?.state === "ready"
        ? entry.diff.hunks.map((hunk) => <Hunk key={hunk.header} hunk={hunk} layout={layout} comment={comment} />)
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
  onComment?: SourceControlLineComment;
}

/** File card `3052:14877`: chevron, file icon, path, +/−, Viewed and ⋯, then the hunks when expanded. */
export function SourceControlDiffCard({ file, entry, expanded, viewed, layout, onToggle, onToggleViewed, loadDiff, onOpenFile, onComment }: SourceControlDiffCardProps) {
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
        {/* The menu is portalled outside the replay-blocked view. Keep the path on its trigger. */}
        <Menu label="File actions" align="end" sections={[{ id: "file", items }]}
          trigger={<IconButton icon={Ellipsis} label={`More actions for ${file.path}`} />} />
      </header>
      {expanded ? <SourceControlFileDiff path={file.path} entry={entry} layout={layout} onComment={onComment} /> : null}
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
