import { useEffect, useState } from "react";

/** Subscribes to "memory remembered" notices for one chat; the listener gets each memory id. */
export type ChatMemoryRememberedSubscribe = (chatId: string, listener: (memoryId: string) => void) => { dispose(): void };

const MAX_SEEN = 100;

/**
 * Counts memories newly remembered in the open chat (spec 2783 R15, `chat.memory.remembered`), once per memory id.
 * Hosts add it to the Remembered notices' refresh key, so a fact saved while the reply is still running shows its
 * card at once instead of after the next message. Resets when another chat opens.
 */
export function useChatMemoryRememberedTick(subscribe: ChatMemoryRememberedSubscribe | null, chatId: string | null): number {
  const [tick, setTick] = useState<{ chatId: string | null; count: number }>({ chatId, count: 0 });
  useEffect(() => {
    if (!subscribe || !chatId) return;
    const seen: string[] = [];
    const subscription = subscribe(chatId, (memoryId) => {
      if (seen.includes(memoryId)) return;
      seen.push(memoryId);
      if (seen.length > MAX_SEEN) seen.shift();
      setTick((current) => ({ chatId, count: current.chatId === chatId ? current.count + 1 : 1 }));
    });
    return () => subscription.dispose();
  }, [chatId, subscribe]);
  return tick.chatId === chatId ? tick.count : 0;
}
