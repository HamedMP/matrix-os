import { useCallback, useMemo, useState } from "react";
import type { Ws5ChatClient } from "./ws5-chat-client.js";
import type { SideChatClient } from "./SideChatPanel.js";

/** `/btw <question>` (R5): the composer text after the command. Null when the text is not a /btw command. */
export function parseBtwCommand(text: string): string | null {
  const match = /^\/btw(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  return (match[1] ?? "").trim();
}

export const BTW_FAILED = "The side chat couldn't answer. Try again.";

/**
 * Opens the `/btw` side chat. Everything runs from the user's action (no effects): re-seed the side thread
 * (optionally forked at a message), send the question, then show the thread. The main chat run is never touched.
 */
export function useBtwSideChat(client: Pick<Ws5ChatClient, "sideChat"> | null, chatId: string | null) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  /** The question that failed, kept so the owner can retry it instead of retyping it. */
  const [failed, setFailed] = useState<{ chatId: string; question: string; forkedFromMessageId?: string } | null>(null);
  const ask = useCallback(async (question: string, forkedFromMessageId?: string) => {
    if (!client || !chatId) return;
    setOpen(true);
    setError(null);
    setFailed(null);
    setAsking(true);
    try {
      // `/btw` reads the whole chat (null); "Ask on the side" anchors at a turn. Each anchor keeps its own thread.
      await client.sideChat.create(chatId, { forkedFromMessageId: forkedFromMessageId ?? null });
      if (question) {
        await client.sideChat.ask(chatId, { clientRequestId: `req_btw_${globalThis.crypto.randomUUID().replaceAll("-", "")}`, text: question.slice(0, 8_000) });
      }
    } catch (cause: unknown) {
      console.warn("[chat] /btw failed:", cause instanceof Error ? cause.name : "UnknownError");
      setError(BTW_FAILED);
      setFailed({ chatId, question, ...(forkedFromMessageId ? { forkedFromMessageId } : {}) });
    } finally {
      setAsking(false);
      setRevision((value) => value + 1);
    }
  }, [chatId, client]);
  // Stable across renders: the panel treats a new client as a new session and would drop a pending answer.
  const panelClient = useMemo<SideChatClient | null>(() => client ? {
    getSideChat: (id) => client.sideChat.get(id),
    createSideChat: (id) => client.sideChat.create(id),
    askSideChat: (id, input) => client.sideChat.ask(id, input),
  } : null, [client]);
  const retryable = failed && failed.chatId === chatId ? failed : null;
  const retry = retryable ? () => { void ask(retryable.question, retryable.forkedFromMessageId); } : null;
  return { open, asking, error, revision, ask, retry, close: () => setOpen(false), panelClient };
}
