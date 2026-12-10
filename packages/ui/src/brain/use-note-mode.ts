import { useEffect, useRef, useState, type RefObject } from "react";

export type NoteMode = "preview" | "edit";

/** A new note (only a title, or nothing) opens for writing; anything with content opens rendered. */
export function initialNoteMode(draft: string): NoteMode {
  const body = draft.split("\n").filter((line) => !/^#{1,6}\s/.test(line)).join("").trim();
  return body.length === 0 ? "edit" : "preview";
}

/**
 * Preview/Edit per opened note: chosen once when a note opens (new or conflicted notes open in Edit),
 * then it follows the person. A conflict appearing switches to Edit. Entering Edit by a person's
 * action focuses the text.
 */
export function useNoteMode(path: string, draft: string, conflicted: boolean, textRef: RefObject<HTMLTextAreaElement | null>) {
  const initial = (): NoteMode => (conflicted ? "edit" : initialNoteMode(draft));
  const [shown, setShown] = useState(() => ({ path, mode: initial(), conflicted }));
  if (shown.path !== path) setShown({ path, mode: initial(), conflicted });
  else if (conflicted !== shown.conflicted) setShown({ ...shown, mode: conflicted ? "edit" : shown.mode, conflicted });
  const mode: NoteMode = shown.path === path ? shown.mode : "edit";
  const focusText = useRef(false);
  useEffect(() => {
    if (mode !== "edit" || !focusText.current) return;
    focusText.current = false;
    textRef.current?.focus();
  }, [mode, textRef]);
  const setMode = (next: NoteMode) => {
    focusText.current = next === "edit";
    setShown((current) => ({ ...current, path, mode: next }));
  };
  return { mode, setMode, toggle: () => setMode(mode === "edit" ? "preview" : "edit") };
}
