import { useEffect, useEffectEvent, useState } from "react";

/**
 * A row menu action that finishes inside the opened Chat (L10.1 Rename and Share…): the sidebar opens the Chat and
 * asks for the action; the Chat's own header control (title editor, Share) takes the request once it shows that Chat.
 * One request at a time, for one Chat, for a few seconds, so a later visit never edits or shares by surprise.
 */
export type ChatActionRequestKind = "rename" | "share";

const REQUEST_TTL_MS = 10_000;
const REQUEST_EVENT = "matrix:chat-action-request";

let pending: { chatId: string; kind: ChatActionRequestKind; at: number } | null = null;

export function requestChatAction(chatId: string, kind: ChatActionRequestKind): void {
  pending = { chatId, kind, at: Date.now() };
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REQUEST_EVENT));
}

/** Takes the pending request when it is for this Chat and action and still fresh. */
export function takeChatActionRequest(chatId: string, kind: ChatActionRequestKind): boolean {
  if (!pending || pending.chatId !== chatId || pending.kind !== kind) return false;
  const fresh = Date.now() - pending.at <= REQUEST_TTL_MS;
  pending = null;
  return fresh;
}

/** Runs `onRequest` when a request for `chatId` arrives, or is waiting when this control mounts or becomes ready. */
export function useChatActionRequest(chatId: string | null | undefined, kind: ChatActionRequestKind, onRequest: () => void, ready = true): void {
  const [signal, setSignal] = useState(0);
  const run = useEffectEvent(onRequest);
  useEffect(() => {
    const listener = () => setSignal((value) => value + 1);
    window.addEventListener(REQUEST_EVENT, listener);
    return () => window.removeEventListener(REQUEST_EVENT, listener);
  }, []);
  useEffect(() => {
    if (chatId && ready && takeChatActionRequest(chatId, kind)) run();
  }, [chatId, kind, ready, signal]);
}
