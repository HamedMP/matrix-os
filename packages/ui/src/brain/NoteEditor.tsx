import { useState, type KeyboardEvent } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { ConflictBanner } from "./ConflictBanner.js";
import { formatAgo, noteBreadcrumb } from "./brain-format.js";
import { NoteTitle } from "./NoteTitle.js";
import type { BrainConflictErrorLike, BrainSaveState } from "./note-editor-types.js";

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
  nowMs?: number;
}

function saveLabel(save: BrainSaveState, saveError: string | null, updatedAt: string | null, nowMs: number): string {
  if (save === "saving") return "Saving…";
  if (save === "error") return saveError ?? "Couldn't save";
  const ago = formatAgo(updatedAt, nowMs);
  return ago ? `Edited ${ago}` : "";
}

/** Markdown note editor. Edits are optimistic; the store saves them with the note's etag. */
export function NoteEditor(props: NoteEditorProps) {
  const { path, draft, updatedAt, save, saveError, conflict } = props;
  const [renderedAt] = useState(() => Date.now());
  const nowMs = props.nowMs ?? renderedAt;
  const crumbs = noteBreadcrumb(path);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      props.onSaveNow();
    }
  };
  return (
    <section className="mxb-note" aria-label={crumbs.at(-1)}>
      <header className="mxb-note__bar">
        <NoteTitle path={path} onRename={props.onRename} />
        <span className={`mxb-note__meta${save === "error" ? " mxb-note__meta--error" : ""}`} role="status">
          {saveLabel(save, saveError, updatedAt, nowMs)}{save !== "error" && " · Markdown"}
        </span>
        <span className="mxb-note__spacer" />
        {props.onAsk && (
          <button type="button" className="mxb-button" onClick={props.onAsk} title="Ask about this note">
            <Sparkles size={14} aria-hidden="true" /> Ask about this note
          </button>
        )}
        <button type="button" className="mxb-icon-button" onClick={props.onDelete} aria-label="Move note to Trash" title="Move to Trash">
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </header>
      {conflict && (
        <ConflictBanner deletedElsewhere={conflict.current === null} mine={draft} theirs={conflict.current?.content ?? null}
          onKeepMine={props.onKeepMine} onUseTheirs={props.onUseTheirs} />
      )}
      <textarea
        className="mxb-note__text"
        value={draft}
        onChange={(event) => props.onChange(event.target.value)}
        onKeyDown={onKeyDown}
        spellCheck
        aria-label="Note text"
      />
    </section>
  );
}
