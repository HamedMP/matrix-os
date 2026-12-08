/**
 * Web relay for `chat.memory.remembered` (spec 2783 R15): the canonical chat state publishes each notice from the
 * owner chat stream, and every open window of that chat hears it, so its Remembered card appears without waiting
 * for the next message. Bounded across chats and windows.
 */
type Listener = (memoryId: string) => void;
const MAX_CHATS = 32;
const MAX_WINDOWS_PER_CHAT = 8;
const listeners = new Map<string, Listener[]>();

export function listenForWebMemoryRemembered(chatId: string, listener: Listener): { dispose(): void } {
  if (!listeners.has(chatId) && listeners.size >= MAX_CHATS) listeners.delete(listeners.keys().next().value!);
  listeners.set(chatId, [...(listeners.get(chatId) ?? []), listener].slice(-MAX_WINDOWS_PER_CHAT));
  return {
    dispose: () => {
      const remaining = (listeners.get(chatId) ?? []).filter((candidate) => candidate !== listener);
      if (remaining.length) listeners.set(chatId, remaining);
      else listeners.delete(chatId);
    },
  };
}

export function publishWebMemoryRemembered(chatId: string, memoryId: string): void {
  for (const listener of listeners.get(chatId) ?? []) {
    try { listener(memoryId); } catch (error: unknown) {
      console.warn("[memory] Remembered notice listener failed:", error instanceof Error ? error.name : "UnknownError");
    }
  }
}
