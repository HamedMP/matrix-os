import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Ws5ChatClient } from "./ws5-chat-client.js";

export const MEMORY_OFF_SENTENCE = "Matrix won't remember anything from this chat. It can still use what it already knows.";
export const MEMORY_SWITCH_FAILED = "Couldn't change memory for this chat. Try again.";

/** One chat's write state: the switch revision the next write is based on and the chain that sends writes in order. */
interface SwitchSession { chatId: string; revision: number | null; pending: number; queue: Promise<void> }

function sessionFor(ref: RefObject<SwitchSession | null>, chatId: string): SwitchSession {
  if (ref.current?.chatId !== chatId) ref.current = { chatId, revision: null, pending: 0, queue: Promise.resolve() };
  return ref.current;
}

/**
 * The per-chat "Remember this chat" switch (R16, L12.3). Optimistic: the switch moves at once. Writes go out one at a
 * time, each on the revision the server last returned, so quick toggles land in order and a toggle from a window
 * that is behind is refused; after any failed write the switch shows the server's value with an allowlisted sentence.
 */
export function useChatMemoryLearning(client: Pick<Ws5ChatClient, "memoryLearning" | "setMemoryLearning"> | null, chatId: string | null) {
  const [learning, setLearning] = useState<"on" | "off" | null>(null);
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The open chat and the latest write: a late reply for another chat or an older toggle never changes the switch. */
  const openChat = useRef(chatId);
  openChat.current = chatId;
  const latestWrite = useRef(0);
  const session = useRef<SwitchSession | null>(null);
  useEffect(() => {
    setLearning(null);
    setError(null);
    if (!client || !chatId) return;
    let current = true;
    const state = sessionFor(session, chatId);
    client.memoryLearning(chatId).then((value) => {
      // A write in flight owns the revision; its reply is newer than this read.
      if (state.pending === 0) state.revision = value.revision;
      if (!current) return;
      setLearning(value.learning);
      setShared(value.shared);
    }).catch((cause: unknown) => {
      console.warn("[chat] Memory switch unavailable:", cause instanceof Error ? cause.name : "UnknownError");
    });
    return () => { current = false; };
  }, [chatId, client]);
  const set = useCallback((next: "on" | "off"): Promise<void> => {
    if (!client || !chatId) return Promise.resolve();
    const state = sessionFor(session, chatId);
    const previous = learning;
    const write = ++latestWrite.current;
    const current = () => openChat.current === chatId && latestWrite.current === write;
    setLearning(next);
    setError(null);
    state.pending += 1;
    // The write is sent even if another chat opens meanwhile: the owner asked for it. Only the display is guarded.
    state.queue = state.queue.then(async () => {
      try {
        if (state.revision === null) state.revision = (await client.memoryLearning(chatId)).revision;
        const saved = await client.setMemoryLearning(chatId, next, state.revision);
        state.revision = saved.revision;
        if (current()) setLearning(saved.learning);
      } catch (cause: unknown) {
        console.warn("[chat] Memory switch failed:", cause instanceof Error ? cause.name : "UnknownError");
        // Refused (changed elsewhere) or failed: catch up with the server before the next write.
        state.revision = null;
        let server: Awaited<ReturnType<typeof client.memoryLearning>> | null = null;
        try {
          server = await client.memoryLearning(chatId);
          state.revision = server.revision;
        } catch (refresh: unknown) {
          console.warn("[chat] Memory switch refresh failed:", refresh instanceof Error ? refresh.name : "UnknownError");
        }
        if (!current()) return;
        setLearning(server ? server.learning : previous);
        if (server) setShared(server.shared);
        setError(MEMORY_SWITCH_FAILED);
      } finally {
        state.pending -= 1;
      }
    });
    return state.queue;
  }, [chatId, client, learning]);
  return { learning, shared, error, set };
}
