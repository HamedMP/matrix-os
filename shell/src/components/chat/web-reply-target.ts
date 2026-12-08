import { useSyncExternalStore } from "react";
import type { WebChatSubmitOptions } from "./useChatComposerDraft";

/** The message the user is replying to, per open chat (WS-5 A3). Bounded; cleared when sent or cancelled. */
type Target = { messageId: string; label: string };
const MAX_CHATS = 32;
/** Mounted reply chips and composers; bounded, the oldest subscription is dropped first. */
const MAX_LISTENERS = 64;
const targets = new Map<string, Target>();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };

export function setWebReplyTarget(chatId: string, target: Target | null): void {
  if (target === null) targets.delete(chatId);
  else {
    if (!targets.has(chatId) && targets.size >= MAX_CHATS) targets.delete(targets.keys().next().value!);
    targets.set(chatId, { messageId: target.messageId, label: target.label.slice(0, 500) });
  }
  emit();
}

function subscribe(listener: () => void): () => void {
  if (!listeners.has(listener) && listeners.size >= MAX_LISTENERS) listeners.delete(listeners.values().next().value!);
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useWebReplyTarget(chatId: string | null | undefined): Target | null {
  return useSyncExternalStore(
    subscribe,
    () => (chatId ? targets.get(chatId) ?? null : null),
    () => null,
  );
}

/** Attaches the pending reply when the user sends in that chat, and clears it once the turn is accepted. */
export function withWebReply(chatId: string | null | undefined, options: WebChatSubmitOptions | undefined): WebChatSubmitOptions | undefined {
  const target = chatId ? targets.get(chatId) : undefined;
  if (!target || options?.retrySubmission) return options;
  // Cleared only once the turn is accepted: a failed send keeps the target, so Send again still replies.
  return { ...options, replyToMessageId: target.messageId, onAccepted: (...args: Parameters<NonNullable<WebChatSubmitOptions["onAccepted"]>>) => {
    if (targets.get(chatId!)?.messageId === target.messageId) setWebReplyTarget(chatId!, null);
    return options?.onAccepted?.(...args);
  } };
}

/**
 * Sends with the pending reply and clears it once the send succeeds by any path (accepted, queued, or a prepared
 * retry), so the next message never replies to the same message again. A failed send keeps it.
 */
export async function sendWithWebReply(chatId: string | null | undefined, options: WebChatSubmitOptions | undefined,
  send: (options: WebChatSubmitOptions | undefined) => Promise<boolean> | void): Promise<boolean> {
  const target = chatId ? targets.get(chatId) : undefined;
  const sent = (await send(withWebReply(chatId, options))) === true;
  if (sent && chatId && target && targets.get(chatId)?.messageId === target.messageId) setWebReplyTarget(chatId, null);
  return sent;
}
