import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryItem } from "@matrix-os/contracts";
import type { MemoryClient } from "../memory/memory-client.js";
import { ws5HttpStatus } from "./use-chat-branching.js";

/** Notices show for memories learned in this chat within this window, once per memory (L12.2). */
export const REMEMBERED_NOTICE_WINDOW_MS = 30 * 60_000;
const MAX_DISMISSED = 200;
const MAX_PENDING_FORGET_IDS = 50;

function requestId(): string { return `req_mem_${globalThis.crypto.randomUUID().replaceAll("-", "")}`; }

/**
 * "Remembered: “<fact>”" cards (L12.2, R15): nothing is remembered silently. Active facts offer Undo; suggestions
 * offer Keep. Edit opens Memory. Failures use one allowlisted sentence; memory text is never logged.
 */
export function MemoryRememberedNotices({ client, chatId, refreshKey, onOpenMemory, now = Date.now, dismissed: heldDismissed, onDismiss }: {
  client: MemoryClient | null;
  chatId: string | null;
  /** Changes when the transcript changes (message count), so a fresh fact appears after the turn. */
  refreshKey: number | string;
  onOpenMemory?: () => void;
  now?: () => number;
  /** Held by a host that remounts the notices under a moving last message, so dismissals survive the move. */
  dismissed?: readonly string[];
  onDismiss?(id: string): void;
}) {
  /** Items with the chat they were read for: another chat's notices never show here, even before its read returns. */
  const [loaded, setLoaded] = useState<{ chatId: string; items: MemoryItem[] } | null>(null);
  const items = loaded && loaded.chatId === chatId ? loaded.items : [];
  /** A forget keeps its request id until its outcome is known, so a retry after a lost response is recognized. */
  const forgetIds = useRef(new Map<string, string>());
  const [localDismissed, setDismissed] = useState<readonly string[]>([]);
  const dismissed = heldDismissed ?? localDismissed;
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!client || !chatId) { setLoaded(null); return; }
    let current = true;
    client.list({ sourceRef: chatId, includeSuggested: true, limit: 10 }).then((page) => {
      if (!current) return;
      const cutoff = now() - REMEMBERED_NOTICE_WINDOW_MS;
      setLoaded({ chatId, items: page.items.filter((item) => Date.parse(item.createdAt) >= cutoff) });
    }).catch((cause: unknown) => {
      console.warn("[memory] Remembered notices unavailable:", cause instanceof Error ? cause.name : "UnknownError");
    });
    return () => { current = false; };
  }, [chatId, client, now, refreshKey]);
  const dismiss = useCallback((id: string) => {
    if (onDismiss) onDismiss(id);
    else setDismissed((value) => [...value.slice(-(MAX_DISMISSED - 1)), id]);
  }, [onDismiss]);
  const act = useCallback(async (item: MemoryItem, action: "undo" | "keep" | "dismiss") => {
    if (!client) return;
    setError(null);
    const ids = forgetIds.current;
    const key = item.id;
    try {
      // Dismissing a suggestion forgets it, like Dismiss in Memory, so it does not stay pending there.
      if (action === "undo" || action === "dismiss") {
        const clientRequestId = ids.get(key) ?? requestId();
        ids.set(key, clientRequestId);
        if (ids.size > MAX_PENDING_FORGET_IDS) ids.delete(ids.keys().next().value!);
        await client.forget(item.id, { baseRevision: item.revision, suppress: false, clientRequestId });
        ids.delete(key);
      } else await client.confirm(item.id, item.revision);
      dismiss(item.id);
    } catch (cause: unknown) {
      console.warn("[memory] Remembered notice action failed:", cause instanceof Error ? cause.name : "UnknownError");
      // A refusal is final for that request; a timeout or server error keeps the id so a retry is recognized.
      const status = ws5HttpStatus(cause);
      if (status !== undefined && status < 500) ids.delete(key);
      setError("Couldn't change that memory. Try again from Memory.");
    }
  }, [client, dismiss]);
  const dismissedIds = new Set(dismissed);
  const visible = items.filter((item) => !dismissedIds.has(item.id));
  if (visible.length === 0) return null;
  return (
    // ph-no-capture: remembered facts never enter session replay.
    <div className="ph-no-capture flex flex-col gap-1.5 px-4 py-2" data-testid="memory-remembered-notices">
      {visible.map((item) => (
        <div key={item.id} role="status" className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
          style={{ borderColor: "var(--border-default)" }}>
          <div className="min-w-0 flex-1">
            <p style={{ color: "var(--text-primary)" }}>
              {item.state === "active" ? "Remembered" : "Matrix suggests remembering"}: “{item.content}”
            </p>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {item.state === "active" ? "Used in your chats. Change it any time in Memory." : "Nothing is used until you keep it."}
            </p>
          </div>
          {onOpenMemory ? <button type="button" className="text-xs font-medium underline-offset-2 hover:underline" onClick={onOpenMemory}>Edit</button> : null}
          {item.state === "active"
            ? <button type="button" className="text-xs font-medium underline-offset-2 hover:underline" onClick={() => void act(item, "undo")}>Undo</button>
            : <button type="button" className="text-xs font-medium underline-offset-2 hover:underline" onClick={() => void act(item, "keep")}>Keep</button>}
          <button type="button" aria-label="Dismiss" className="text-xs" style={{ color: "var(--text-secondary)" }} onClick={() => { if (item.state === "suggested") void act(item, "dismiss"); else dismiss(item.id); }}>✕</button>
        </div>
      ))}
      {error ? <p role="alert" className="text-xs" style={{ color: "var(--studio-tint-text-failed, var(--danger-text, var(--destructive-text, var(--text-primary))))" }}>{error}</p> : null}
    </div>
  );
}
