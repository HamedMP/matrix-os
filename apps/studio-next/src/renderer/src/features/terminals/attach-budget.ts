import { useSyncExternalStore } from "react";

/**
 * Which panes may hold a live attachment. The SDK allows 8 terminal sockets per page;
 * the visible tab's panes come first, then panes of the warm tabs (the three most recently
 * shown, Figma 6.5), so switching back is instant and a cold tab paints its last frame.
 */
export const MAX_ATTACHMENTS = 7; // one spare socket for an overview or a retry

interface Request { priority: number; at: number }
const requests = new Map<string, Request>();
const listeners = new Set<() => void>();
let granted = new Set<string>();
let seq = 0;

function recompute(): void {
  const ranked = [...requests.entries()]
    .filter(([, request]) => request.priority > 0)
    .sort((a, b) => b[1].priority - a[1].priority || b[1].at - a[1].at)
    .slice(0, MAX_ATTACHMENTS)
    .map(([id]) => id);
  const next = new Set(ranked);
  if (next.size === granted.size && ranked.every((id) => granted.has(id))) return;
  granted = next;
  for (const listener of listeners) listener();
}

/** priority: 2 = on screen, 1 = warm, 0 = cold (no attachment). */
export function requestAttachment(paneId: string, priority: number): void {
  const current = requests.get(paneId);
  if (current?.priority === priority) return;
  requests.set(paneId, { priority, at: priority > (current?.priority ?? -1) ? ++seq : current?.at ?? ++seq });
  recompute();
}

export function releaseAttachment(paneId: string): void {
  if (requests.delete(paneId)) recompute();
}

export function useAttachmentGranted(paneId: string): boolean {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => granted.has(paneId),
  );
}
