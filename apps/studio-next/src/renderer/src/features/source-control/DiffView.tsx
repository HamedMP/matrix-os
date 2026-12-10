import { Button, cx, Icon, IconButton, Menu, MenuItem, Textarea } from "@matrix-os/studio-ui";
import { ChevronDown, ChevronRight, Copy, FileCode, MessageSquarePlus, MoreHorizontal } from "lucide-react";
import { Fragment, useRef, useState, type KeyboardEvent } from "react";
import { splitRows } from "./model";
import type { DiffHunk, DiffLine, FileDiff } from "./types";

/**
 * One file's diff card (3h.1 `3052:14429`): header with collapse, path, +/−, Viewed and a menu; hunk
 * headers on the info tint; tinted added/removed lines with both line numbers. Hovering a line that
 * exists in the new file offers "Comment on line N" (3h.4); comments sit under their line.
 */
export type DiffMode = "unified" | "split";

export interface LineComment { id: string; line: number; body: string }

export function FileCard({
  path, additions, deletions, diff, state, open, viewed, mode, comments, composingLine,
  onToggleOpen, onToggleViewed, onCopyPath, onRetry, onComment, onCompose, onRemoveComment, commentsEnabled,
}: {
  path: string;
  additions: number;
  deletions: number;
  diff: FileDiff | null;
  state: "loading" | "ready" | "error" | "idle";
  open: boolean;
  viewed: boolean;
  mode: DiffMode;
  comments: readonly LineComment[];
  composingLine: number | null;
  commentsEnabled: boolean;
  onToggleOpen(): void;
  onToggleViewed(): void;
  onCopyPath(): void;
  onRetry(): void;
  onComment(line: number, body: string): void;
  onCompose(line: number | null): void;
  onRemoveComment(id: string): void;
}) {
  const [menu, setMenu] = useState(false);
  const menuAnchor = useRef<HTMLButtonElement>(null);
  return (
    <section aria-label={path} className="overflow-hidden rounded-lg border border-border-default bg-surface-base">
      <header className={cx("flex h-[34px] items-center gap-2 pr-1.5 pl-2", open && "border-b border-border-default")}>
        <IconButton icon={open ? ChevronDown : ChevronRight} label={open ? "Collapse file" : "Expand file"} onClick={onToggleOpen} />
        <Icon icon={FileCode} size={14} className="shrink-0 text-text-muted" />
        <button type="button" onClick={onToggleOpen} className="type-mono min-w-0 flex-1 truncate text-left text-text-primary">{path}</button>
        <span className="type-mono-medium shrink-0 text-diff-add-fg">+{additions}</span>
        <span className="type-mono-medium shrink-0 text-diff-del-fg">−{deletions}</span>
        <button
          type="button"
          aria-pressed={viewed}
          onClick={onToggleViewed}
          className={cx("type-small-medium ml-2 h-6 shrink-0 rounded-sm px-2 transition-colors", viewed ? "bg-sidebar-selected text-text-primary" : "text-text-primary hover:bg-surface-hover")}
        >
          Viewed
        </button>
        <IconButton ref={menuAnchor} icon={MoreHorizontal} label="File actions" onClick={() => setMenu((was) => !was)} />
        <Menu label="File actions" anchor={menuAnchor} open={menu} onClose={() => setMenu(false)} align="end">
          <MenuItem icon={Copy} onSelect={() => { setMenu(false); onCopyPath(); }}>Copy path</MenuItem>
        </Menu>
      </header>
      {open ? (
        state === "error" ? (
          <div className="flex items-center gap-2 px-3 py-2.5">
            <span className="type-small flex-1 text-text-muted">Couldn’t load this diff.</span>
            <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>
          </div>
        ) : !diff ? (
          <div className="h-16" aria-busy />
        ) : diff.hunks.length === 0 ? (
          <div className="type-small px-3 py-2.5 text-text-muted">{diff.truncated ? "Binary or too large to show here." : "No line changes (mode or rename only)."}</div>
        ) : (
          <div className="overflow-x-auto pb-1">
            {diff.hunks.map((hunk, index) => (
              <Hunk
                key={`${hunk.header}-${index}`}
                hunk={hunk}
                mode={mode}
                comments={comments}
                composingLine={composingLine}
                commentsEnabled={commentsEnabled}
                onCompose={onCompose}
                onComment={onComment}
                onRemoveComment={onRemoveComment}
              />
            ))}
            {diff.truncated ? <div className="type-caption px-3 py-1.5 text-text-faint">Diff cut short. Open the file in a terminal to see the rest.</div> : null}
          </div>
        )
      ) : null}
    </section>
  );
}

function Hunk({ hunk, mode, comments, composingLine, commentsEnabled, onCompose, onComment, onRemoveComment }: {
  hunk: DiffHunk;
  mode: DiffMode;
  comments: readonly LineComment[];
  composingLine: number | null;
  commentsEnabled: boolean;
  onCompose(line: number | null): void;
  onComment(line: number, body: string): void;
  onRemoveComment(id: string): void;
}) {
  const after = (line: DiffLine | null) => {
    const at = line?.newLine ?? null;
    if (at === null || line?.kind === "del") return null;
    const here = comments.filter((comment) => comment.line === at);
    if (!here.length && composingLine !== at) return null;
    return (
      <div className="flex flex-col gap-2 border-y border-border-default bg-surface-sunken px-3 py-2">
        {here.map((comment) => (
          <div key={comment.id} className="flex items-start gap-2 rounded-md border border-border-default bg-surface-raised px-2.5 py-2">
            <span className="type-body min-w-0 flex-1 whitespace-pre-wrap text-text-primary">{comment.body}</span>
            <Button size="sm" variant="ghost" onClick={() => onRemoveComment(comment.id)}>Remove</Button>
          </div>
        ))}
        {composingLine === at ? <CommentComposer line={at} onCancel={() => onCompose(null)} onAdd={(body) => { onComment(at, body); onCompose(null); }} /> : null}
      </div>
    );
  };
  return (
    <div>
      <div className="type-mono flex h-[22px] items-center bg-tint-info px-3 text-tint-text-info">{hunk.header}</div>
      {mode === "unified"
        ? hunk.lines.map((line, index) => (
          <Fragment key={index}>
            <UnifiedRow line={line} commentsEnabled={commentsEnabled} onCompose={onCompose} />
            {after(line)}
          </Fragment>
        ))
        : splitRows(hunk).map((row, index) => (
          <Fragment key={index}>
            <div className="grid grid-cols-2">
              <SplitCell line={row.left} side="old" />
              <SplitCell line={row.right} side="new" commentsEnabled={commentsEnabled} onCompose={onCompose} />
            </div>
            {after(row.right)}
          </Fragment>
        ))}
    </div>
  );
}

const rowTone = (kind: DiffLine["kind"] | undefined) => (kind === "add" ? "bg-diff-add-bg" : kind === "del" ? "bg-diff-del-bg" : "");
const textTone = (kind: DiffLine["kind"] | undefined) => (kind === "add" ? "text-diff-add-fg" : kind === "del" ? "text-diff-del-fg" : "text-text-primary");

function CommentGutter({ line, enabled, onCompose }: { line: DiffLine; enabled: boolean; onCompose(line: number | null): void }) {
  if (!enabled || line.kind === "del" || line.newLine === null) return <span className="w-5 shrink-0" />;
  const at = line.newLine;
  return (
    <button
      type="button"
      aria-label={`Comment on line ${at}`}
      title={`Comment on line ${at}`}
      onClick={() => onCompose(at)}
      className="flex size-5 shrink-0 items-center justify-center rounded-sm text-text-muted opacity-0 group-hover:opacity-100 hover:bg-surface-hover focus-visible:opacity-100"
    >
      <Icon icon={MessageSquarePlus} size={12} />
    </button>
  );
}

function UnifiedRow({ line, commentsEnabled, onCompose }: { line: DiffLine; commentsEnabled: boolean; onCompose(line: number | null): void }) {
  return (
    <div className={cx("group flex h-[22px] min-w-max items-center", rowTone(line.kind))}>
      <span className="flex w-6 shrink-0 justify-center"><CommentGutter line={line} enabled={commentsEnabled} onCompose={onCompose} /></span>
      <span className="type-mono w-9 shrink-0 pr-2 text-right text-text-faint">{line.oldLine ?? ""}</span>
      <span className="type-mono w-9 shrink-0 pr-2 text-right text-text-faint">{line.newLine ?? ""}</span>
      <span className={cx("type-mono w-5 shrink-0 text-center", line.kind === "context" ? "text-text-faint" : textTone(line.kind))}>{line.kind === "add" ? "+" : line.kind === "del" ? "-" : ""}</span>
      <span className={cx("type-mono pr-4 whitespace-pre", textTone(line.kind))}>{line.text}</span>
    </div>
  );
}

function SplitCell({ line, side, commentsEnabled = false, onCompose }: { line: DiffLine | null; side: "old" | "new"; commentsEnabled?: boolean; onCompose?(line: number | null): void }) {
  if (!line) return <div className="h-[22px] bg-surface-sunken" />;
  const number = side === "old" ? line.oldLine : line.newLine;
  return (
    <div className={cx("group flex h-[22px] min-w-0 items-center overflow-hidden", side === "old" && "border-r border-border-default", line.kind !== "context" && rowTone(line.kind))}>
      <span className="flex w-6 shrink-0 justify-center">{side === "new" && onCompose ? <CommentGutter line={line} enabled={commentsEnabled} onCompose={onCompose} /> : null}</span>
      <span className="type-mono w-9 shrink-0 pr-2 text-right text-text-faint">{number ?? ""}</span>
      <span className={cx("type-mono min-w-0 flex-1 truncate pr-2 whitespace-pre", textTone(line.kind))}>{line.text}</span>
    </div>
  );
}

function CommentComposer({ line, onCancel, onAdd }: { line: number; onCancel(): void; onAdd(body: string): void }) {
  const [body, setBody] = useState("");
  const add = () => { if (body.trim()) onAdd(body.trim()); };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") { event.preventDefault(); onCancel(); }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); add(); }
  };
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        autoFocus
        aria-label={`Comment on line ${line}`}
        placeholder={`Comment on line ${line}`}
        value={body}
        maxLength={2000}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={onKeyDown}
        className="min-h-14"
      />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={!body.trim()} onClick={add}>Add to review</Button>
      </div>
    </div>
  );
}
