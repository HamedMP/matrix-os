import { useCallback, useEffect, useState } from "react";
import type { Ws5ChatClient } from "./ws5-chat-client.js";

export const MEMORY_OFF_SENTENCE = "Matrix won't remember anything from this chat. It can still use what it already knows.";
export const MEMORY_SWITCH_FAILED = "Couldn't change memory for this chat. Try again.";

/**
 * The per-chat "Remember this chat" switch (R16, L12.3). Optimistic: the switch moves at once and returns to the
 * server's value only if the write fails, with an allowlisted sentence.
 */
export function useChatMemoryLearning(client: Pick<Ws5ChatClient, "memoryLearning" | "setMemoryLearning"> | null, chatId: string | null) {
  const [learning, setLearning] = useState<"on" | "off" | null>(null);
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setLearning(null);
    setError(null);
    if (!client || !chatId) return;
    let current = true;
    client.memoryLearning(chatId).then((value) => {
      if (!current) return;
      setLearning(value.learning);
      setShared(value.shared);
    }).catch((cause: unknown) => {
      console.warn("[chat] Memory switch unavailable:", cause instanceof Error ? cause.name : "UnknownError");
    });
    return () => { current = false; };
  }, [chatId, client]);
  const set = useCallback(async (next: "on" | "off") => {
    if (!client || !chatId) return;
    const previous = learning;
    setLearning(next);
    setError(null);
    try {
      setLearning(await client.setMemoryLearning(chatId, next));
    } catch (cause: unknown) {
      console.warn("[chat] Memory switch failed:", cause instanceof Error ? cause.name : "UnknownError");
      setLearning(previous);
      setError(MEMORY_SWITCH_FAILED);
    }
  }, [chatId, client, learning]);
  return { learning, shared, error, set };
}
