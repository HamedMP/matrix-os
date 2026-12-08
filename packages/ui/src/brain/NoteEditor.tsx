import { useState, type KeyboardEvent } from "react";
import { Trash2 } from "lucide-react";
import { ConflictBanner } from "./ConflictBanner.js";
import { formatAgo, noteBreadcrumb } from "./brain-format.js";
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
        <nav className="mxb-note__crumbs" aria-label="Note path">
          {crumbs.map((crumb, index) => (
            <span key={`${index}:${crumb}`} className={index === crumbs.length - 1 ? "mxb-note__crumb--current" : undefined}>
              {index > 0 && <span className="mxb-note__sep" aria-hidden="true"> / </span>}{crumb}
            </span>
          ))}
        </nav>
        <span className={`mxb-note__meta${save === "error" ? " mxb-note__meta--error" : ""}`} role="status">
          {saveLabel(save, saveError, updatedAt, nowMs)}{save !== "error" && " · Markdown"}
        </span>
        <span className="mxb-note__spacer" />
        <button type="button" className="mxb-icon-button" onClick={props.onDelete} aria-label="Move note to Trash" title="Move to Trash">
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </header>
      {conflict && <ConflictBanner deletedElsewhere={conflict.current === null} onKeepMine={props.onKeepMine} onUseTheirs={props.onUseTheirs} />}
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
