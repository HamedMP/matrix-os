import { useState, type KeyboardEvent } from "react";
import { noteBreadcrumb } from "./brain-format.js";

export interface NoteTitleProps {
  path: string;
  onRename?(name: string): void;
}

/** The note's breadcrumb. Its last part renames the note in place: Enter saves, Esc cancels. */
export function NoteTitle({ path, onRename }: NoteTitleProps) {
  const crumbs = noteBreadcrumb(path);
  const current = crumbs.at(-1) ?? "";
  const [editing, setEditing] = useState<string | null>(null);
  const commit = () => {
    const next = editing?.trim();
    setEditing(null);
    if (next && next !== current) onRename?.(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") { event.preventDefault(); commit(); }
    else if (event.key === "Escape") { event.preventDefault(); setEditing(null); }
  };
  return (
    <nav className="mxb-note__crumbs" aria-label="Note path">
      {crumbs.slice(0, -1).map((crumb, index) => (
        <span key={`${index}:${crumb}`}>{crumb}<span className="mxb-note__sep" aria-hidden="true"> / </span></span>
      ))}
      {editing !== null ? (
        <input
          className="mxb-note__rename" value={editing} aria-label="Note name" maxLength={200}
          ref={(element) => element?.focus()}
          onChange={(event) => setEditing(event.target.value)} onKeyDown={onKeyDown} onBlur={commit}
        />
      ) : onRename ? (
        <button type="button" className="mxb-note__crumb--current mxb-note__rename-button" title="Rename" onClick={() => setEditing(current)}>
          {current}
        </button>
      ) : (
        <span className="mxb-note__crumb--current">{current}</span>
      )}
    </nav>
  );
}
