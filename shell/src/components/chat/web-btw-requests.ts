import { parseBtwCommand } from "@matrix-os/ui";

/**
 * Routes a composer `/btw <question>` to the side chat of the same chat (WS-5 A5). One listener per open chat;
 * bounded so a long session with many chat windows cannot grow it without limit.
 */
type Listener = (question: string) => void;
const MAX_LISTENERS = 32;
const listeners = new Map<string, Listener>();

export function listenForBtw(chatId: string, listener: Listener): () => void {
  if (!listeners.has(chatId) && listeners.size >= MAX_LISTENERS) listeners.delete(listeners.keys().next().value!);
  listeners.set(chatId, listener);
  return () => { if (listeners.get(chatId) === listener) listeners.delete(chatId); };
}

/** True when the text was a `/btw` command for an open side-chat-capable chat; the composer then clears. */
export function routeBtw(chatId: string | null | undefined, text: string): boolean {
  if (!chatId) return false;
  const question = parseBtwCommand(text);
  const listener = listeners.get(chatId);
  if (question === null || !listener) return false;
  listener(question);
  return true;
}
