import { useCallback, useRef, useState } from "react";
import type { CanonicalForkChatResponse } from "@matrix-os/contracts";
import type { Ws5ChatClient } from "./ws5-chat-client.js";

/** Allowlisted copy only: server and transport errors never reach the UI verbatim. */
export const FORK_FAILED = "Couldn't fork this chat. Try again.";
export const FORK_TOO_LARGE = "This chat is too long to fork here. Fork from an earlier reply.";

/** Web clients throw `{status}`, the Electron API client throws `{httpStatus}`. */
export function ws5HttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value = (error as { status?: unknown; httpStatus?: unknown }).status ?? (error as { httpStatus?: unknown }).httpStatus;
  return typeof value === "number" ? value : undefined;
}

function forkErrorCopy(error: unknown): string {
  return ws5HttpStatus(error) === 413 ? FORK_TOO_LARGE : FORK_FAILED;
}

/**
 * Fork from a reply. One `clientRequestId` per (chat, message) attempt, reused on retry, so a double click or
 * a retried request returns the same fork. The caller opens the new chat's tab from the returned result.
 */
export function useChatBranching(options: {
  client: Pick<Ws5ChatClient, "fork"> | null;
  chatId: string | null;
  onForked?(result: CanonicalForkChatResponse): void;
}) {
  const { client, chatId, onForked } = options;
  const [busyMessageId, setBusyMessageId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ messageId: string; text: string } | null>(null);
  const attempts = useRef(new Map<string, string>());
  const fork = useCallback(async (messageId: string): Promise<CanonicalForkChatResponse | null> => {
    if (!client || !chatId || busyMessageId) return null;
    const key = `${chatId}\0${messageId}`;
    let requestId = attempts.current.get(key);
    if (!requestId) {
      requestId = `req_fork_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
      if (attempts.current.size >= 50) attempts.current.delete(attempts.current.keys().next().value!);
      attempts.current.set(key, requestId);
    }
    setBusyMessageId(messageId);
    setFailure(null);
    try {
      const result = await client.fork(chatId, { clientRequestId: requestId, throughMessageId: messageId });
      attempts.current.delete(key);
      onForked?.(result);
      return result;
    } catch (cause: unknown) {
      console.warn("[chat] Fork failed:", cause instanceof Error ? cause.name : "UnknownError");
      setFailure({ messageId, text: forkErrorCopy(cause) });
      return null;
    } finally {
      setBusyMessageId(null);
    }
  }, [busyMessageId, chatId, client, onForked]);
  const errorFor = (messageId: string) => (failure?.messageId === messageId ? failure.text : null);
  return { fork, busyMessageId, errorFor, clearError: () => setFailure(null) };
}
