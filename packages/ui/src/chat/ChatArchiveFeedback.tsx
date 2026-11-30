import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../Button.js";
import { ChatArchiveUndoShortcut } from "./ChatArchiveUndoShortcut.js";

/** Escape a clipped sidebar while keeping feedback inside the owning Chat window. */
export function ChatLifecycleToast({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<Element | null>(null);
  useLayoutEffect(() => { setHost(anchor.current?.closest("[data-chat-notification-host]") ?? null); }, []);
  const toast = <div role="status" className="desktop-chat-design chat-lifecycle-toast">{children}</div>;
  return <><span ref={anchor} hidden />{host ? createPortal(toast, host) : toast}</>;
}

export interface ChatArchiveNotice {
  label: string;
  chatTitle?: string;
  chats: readonly { chatId: string }[];
  /** Undoing a restore archives the chat again; keyboard archive Undo does not target it. */
  lifecycle?: "active" | "archived";
}

/** Shared desktop archive feedback. The caller owns revision checks, retries and session fencing. */
export function ChatArchiveFeedback({ notice, enabled = true, busy = false, error, onUndo, onViewArchived }: {
  notice: ChatArchiveNotice | null;
  enabled?: boolean;
  busy?: boolean;
  error?: string | null;
  onUndo(): void;
  onViewArchived?(): void;
}) {
  const [dismissed, setDismissed] = useState<ChatArchiveNotice | null>(null);
  const canUndo = Boolean(notice?.chats.length);
  useEffect(() => {
    if (!notice || busy) return;
    const timer = window.setTimeout(() => setDismissed(notice), 6000);
    return () => window.clearTimeout(timer);
  }, [notice, busy]);

  return <>
    {notice && (dismissed !== notice || busy || error) ? <ChatLifecycleToast>
      <span className="chat-lifecycle-label">{error || notice.label}</span>
      {canUndo ? <Button variant="ghost" size="sm" disabled={busy} onClick={onUndo}>Undo</Button> : null}
      {onViewArchived ? <Button variant="ghost" size="sm" disabled={busy} onClick={onViewArchived}>View archived</Button> : null}
    </ChatLifecycleToast> : null}
    {enabled && canUndo && notice && notice.lifecycle !== "archived"
      ? <ChatArchiveUndoShortcut notice={notice} busy={busy} error={error} onUndo={onUndo}/> : null}
  </>;
}
