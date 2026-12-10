import { parseBtwCommand } from "@matrix-os/ui";

/**
 * Routes a composer `/btw <question>` to the side chat of the same chat (WS-5 A5). Every open window of a chat keeps
 * its own listener, so closing one window never leaves another window without a side chat (its `/btw` would
 * otherwise fall through to the main agent). The newest open window answers. Bounded across chats and windows.
 */
type Listener = (question: string) => void;
const MAX_CHATS = 32;
const MAX_WINDOWS_PER_CHAT = 8;
const listeners = new Map<string, Listener[]>();

export function listenForBtw(chatId: string, listener: Listener): () => void {
  if (!listeners.has(chatId) && listeners.size >= MAX_CHATS) listeners.delete(listeners.keys().next().value!);
  const windows = [...(listeners.get(chatId) ?? []), listener].slice(-MAX_WINDOWS_PER_CHAT);
  listeners.set(chatId, windows);
  return () => {
    const remaining = (listeners.get(chatId) ?? []).filter((candidate) => candidate !== listener);
    if (remaining.length) listeners.set(chatId, remaining);
    else listeners.delete(chatId);
  };
}

/** True when the text was a `/btw` command for an open side-chat-capable chat; the composer then clears. */
export function routeBtw(chatId: string | null | undefined, text: string): boolean {
  if (!chatId) return false;
  const question = parseBtwCommand(text);
  const listener = listeners.get(chatId)?.at(-1);
  if (question === null || !listener) return false;
  listener(question);
  return true;
}
