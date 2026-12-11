import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Eye, PenLine, Sparkles, Trash2 } from "lucide-react";
import { MarkdownView, type WikiLinkStatus } from "./MarkdownView.js";
import { toggleTaskLine } from "./markdown-blocks.js";
import { useNoteMode, type NoteMode } from "./use-note-mode.js";
import { ConflictBanner } from "./ConflictBanner.js";
import { formatAgo, noteBreadcrumb } from "./brain-format.js";
import { NoteTitle } from "./NoteTitle.js";
import type { BrainConflictErrorLike, BrainSaveState } from "./note-editor-types.js";
import { formatShortcut } from "../studio/primitives/primitive-model.js";

export interface NoteEditorProps {
  path: string;
  draft: string;
  updatedAt: string | null;
  save: BrainSaveState;
  saveError: string | null;
  conflict: BrainConflictErrorLike | null;
  onChange(text: string): void;
  onSaveNow(): void;
  onKeepMine(): void;
  onUseTheirs(): void;
  onDelete(): void;
  /** Renames the note in its folder. Omitted: the name is read-only. */
  onRename?(name: string): void;
  /** "Ask about this note": Ask scoped to this note and its 1-hop neighbours. */
  onAsk?(): void;
  /** Opens a [[wiki link]] from the rendered view. Omitted: links render but do nothing. */
  onOpenLink?(target: string): void;
  linkStatus?(target: string): WikiLinkStatus;
  nowMs?: number;
  toolbarActions?: ReactNode;
  aside?: ReactNode;
}

function isToggleKey(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "e";
}

function saveLabel(save: BrainSaveState, saveError: string | null, updatedAt: string | null, nowMs: number): string {
  if (save === "saving") return "Saving…";
  if (save === "error") return saveError ?? "Couldn't save";
  const ago = formatAgo(updatedAt, nowMs);
  return ago ? `Edited ${ago}` : "";
}

function ModeToggle({ mode, onToggle }: { mode: NoteMode; onToggle(): void }) {
  const editing = mode === "edit";
  const shortcut = formatShortcut("Mod+Shift+E");
  return (
    <button type="button" className="mxb-button" aria-pressed={editing} onClick={onToggle}
      title={`${editing ? "Show the rendered note" : "Edit the Markdown"} (${shortcut})`}>
      {editing ? <Eye size={14} aria-hidden="true" /> : <PenLine size={14} aria-hidden="true" />}
      {editing ? "Preview" : "Edit"}
    </button>
  );
}

/** Markdown note editor. Edits are optimistic; the store saves them with the note's etag. */
export function NoteEditor(props: NoteEditorProps) {
  const { path, draft, updatedAt, save, saveError, conflict } = props;
  const [renderedAt] = useState(() => Date.now());
  const nowMs = props.nowMs ?? renderedAt;
  const crumbs = noteBreadcrumb(path);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const { mode, setMode, toggle } = useNoteMode(path, draft, Boolean(conflict), textRef);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      props.onSaveNow();
    }
  };
  const onSectionKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!isToggleKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    toggle();
  };
  const editor = (
    <>
      {conflict && (
        <ConflictBanner deletedElsewhere={conflict.current === null} mine={draft} theirs={conflict.current?.content ?? null}
          onKeepMine={props.onKeepMine} onUseTheirs={props.onUseTheirs} />
      )}
      {mode === "edit" ? (
        <textarea
          ref={textRef}
          className="mxb-note__text"
          value={draft}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={onKeyDown}
          spellCheck
          aria-label="Note text"
        />
      ) : (
        <MarkdownView content={draft} onEdit={() => setMode("edit")}
          onToggleTask={(line) => props.onChange(toggleTaskLine(draft, line))}
          onOpenLink={(target) => props.onOpenLink?.(target)} linkStatus={props.linkStatus} />
      )}
    </>
  );
  return (
    <section className={props.aside ? "mxb-note mxb-main__split" : "mxb-note"} aria-label={crumbs.at(-1)} onKeyDown={onSectionKeyDown}>
      <header className="mxb-note__bar" data-shared-toolbar={props.toolbarActions ? "" : undefined}>
        <NoteTitle path={path} onRename={props.onRename} />
        <span className={`mxb-note__meta${save === "error" ? " mxb-note__meta--error" : ""}`} role="status">
          {saveLabel(save, saveError, updatedAt, nowMs)}{save !== "error" && " · Markdown"}
        </span>
        <span className="mxb-note__spacer" />
        <div className="mxb-note__controls" role="group" aria-label="Note actions">
          <ModeToggle mode={mode} onToggle={toggle} />
          {props.onAsk && (
            <button type="button" className="mxb-button" onClick={props.onAsk} title="Ask about this note">
              <Sparkles size={14} aria-hidden="true" /> Ask about this note
            </button>
          )}
          {props.toolbarActions && <div className="mxb-note__actions">{props.toolbarActions}</div>}
          <button type="button" className="mxb-icon-button" onClick={props.onDelete} aria-label="Move note to Trash" title="Move to Trash">
            <Trash2 size={15} aria-hidden="true" />
          </button>
        </div>
      </header>
      {props.aside ? <div className="mxb-note__body">{editor}</div> : editor}
      {props.aside}
    </section>
  );
}
