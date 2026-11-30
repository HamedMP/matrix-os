import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "../Button.js";
import { Dialog } from "../Dialog.js";
import type { ChatArchiveNotice } from "./ChatArchiveFeedback.js";
import { ChatWindowPortal } from "./ChatWindowPortal.js";

const EDITOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .monaco-editor, .cm-editor, .xterm';

function acceptsUndo(event: KeyboardEvent, anchor: HTMLElement | null) {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.shiftKey || event.altKey
    || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return false;
  const host = anchor?.closest("[data-chat-notification-host]");
  if ((host ?? anchor?.parentElement)?.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (target?.closest(EDITOR)) return false;
  if (host && target && target !== document.body && target !== document.documentElement && !host.contains(target)) return false;
  // Native app windows also have role=dialog; only modal/menu workflows block Undo.
  const workflows = document.querySelectorAll('dialog[open], [aria-modal="true"], [role="menu"][data-state="open"]');
  return !Array.from(workflows).some(element => !element.closest('[hidden], [inert], [aria-hidden="true"]'));
}

/** Mounted only for the active desktop Chat; deactivation discards its confirmation. */
export function ChatArchiveUndoShortcut({ notice, busy, error, onUndo }: {
  notice: ChatArchiveNotice;
  busy: boolean;
  error?: string | null;
  onUndo(): void;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [requested, setRequested] = useState<ChatArchiveNotice | null>(null);
  const confirming = requested === notice;
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (busy || confirming || !acceptsUndo(event, anchor.current)) return;
    event.preventDefault();
    setRequested(notice);
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);

  return <>
    <span ref={anchor} hidden />
    {confirming ? <ChatWindowPortal><Dialog open onClose={() => { if (!busy) setRequested(null); }} aria-label="Undo archive?" style={{ maxWidth: 420 }}>
      <h2 style={{ margin: "0 0 8px", fontSize: 16, fontWeight: 600 }}>Undo archive?</h2>
      <p style={{ margin: 0 }}>{notice.chats.length === 1
        ? notice.chatTitle ? `Restore “${notice.chatTitle}” to its previous location?` : "Restore this archived chat to its previous location?"
        : `Restore ${notice.chats.length} archived chats to their previous locations?`}</p>
      {error ? <p role="alert">{error}</p> : null}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 24 }}>
        <Button variant="secondary" disabled={busy} onClick={() => setRequested(null)}>Cancel</Button>
        <Button disabled={busy} onClick={onUndo}>{busy ? "Restoring…" : "Undo archive"}</Button>
      </div>
    </Dialog></ChatWindowPortal> : null}
  </>;
}
