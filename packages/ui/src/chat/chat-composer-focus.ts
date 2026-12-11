import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * "Open this chat with its composer focused" (fid-shell Inbox Reply, Figma 97.9), shared by Web and Electron Desktop.
 * A request is one slot: the newest wins, and one that is not taken within REQUEST_TTL_MS (the chat never opened) is
 * dropped the next time anyone looks, so nothing grows and nothing stale steals focus later. The chat surface takes the
 * request once that chat is the active tab and its transcript is mounted, then focuses its own composer.
 */
export const CHAT_COMPOSER_FOCUS_TTL_MS = 15_000;

type Request = { computerId: string; chatId: string; at: number; authorityKey?: string; isCurrent?: () => boolean };

let pending: Request | null = null;
let version = 0;
const listeners = new Set<() => void>();

function changed() {
  version += 1;
  for (const listener of listeners) {
    try { listener(); }
    catch (error: unknown) { console.warn("[chat] Composer focus listener failed:", error instanceof Error ? error.name : "UnknownError"); }
  }
}

/** Ask the surface showing `chatId` on `computerId` to focus its composer once that chat is open. */
export function requestChatComposerFocus(computerId: string, chatId: string, now = Date.now()): void {
  if (!computerId || !chatId) return;
  pending = { computerId, chatId, at: now };
  changed();
}

/** Bind the admitted request before the host switches the visible Chat. */
export function scopeChatComposerFocus(computerId: string, chatId: string, authorityKey: string, isCurrent?: () => boolean): void {
  if (pending?.computerId !== computerId || pending.chatId !== chatId) return;
  pending = { ...pending, authorityKey, isCurrent };
}

/** Drop a request when its host retires or refuses that exact target. */
export function cancelChatComposerFocus(computerId: string, chatId: string): void {
  if (pending?.computerId !== computerId || pending.chatId !== chatId) return;
  pending = null;
  changed();
}

/** Takes the request for `chatId` if it is waiting and fresh; a stale request is dropped. True once per request. */
export function takeChatComposerFocus(chatId: string, now = Date.now(), authorityKey?: string): boolean {
  if (!pending) return false;
  if (now - pending.at > CHAT_COMPOSER_FOCUS_TTL_MS || pending.isCurrent?.() === false) {
    pending = null;
    return false;
  }
  if (pending.chatId !== chatId || (pending.authorityKey && pending.authorityKey !== authorityKey)) return false;
  pending = null;
  return true;
}

/** For tests and diagnostics: the waiting request, if any. */
export function pendingChatComposerFocus(): Readonly<Request> | null {
  return pending;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const snapshot = () => version;

/**
 * A count that goes up each time this surface takes a composer-focus request for `chatId`. Pass `ready` only once the
 * chat is the active tab and its transcript is mounted, so the composer never takes focus before that.
 */
export function useChatComposerFocusRequest(chatId: string | null | undefined, ready: boolean, authorityKey?: string): number {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [taken, setTaken] = useState(0);
  useEffect(() => {
    // react-doctor-disable-next-line react-doctor/no-derived-state-effect -- taking a one-shot request from an external store must happen after commit, once the transcript is mounted
    if (ready && chatId && takeChatComposerFocus(chatId, undefined, authorityKey)) setTaken((count) => count + 1);
  }, [chatId, ready, current, authorityKey]);
  return taken;
}
