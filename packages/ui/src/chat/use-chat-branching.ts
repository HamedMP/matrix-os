import { useCallback, useEffect, useRef, useState } from "react";
import type { CanonicalChatRewind, CanonicalForkChatResponse } from "@matrix-os/contracts";
import { ws5BusyRunId, type Ws5ChatClient } from "./ws5-chat-client.js";

/** Allowlisted copy only: server and transport errors never reach the UI verbatim. */
export const FORK_FAILED = "Couldn't fork this chat. Try again.";
export const FORK_TOO_LARGE = "This chat is too long to fork here. Fork from an earlier reply.";
export const REWIND_FAILED = "Couldn't rewind this chat. Try again.";
export const REWIND_BUSY = "Stop the current run, then rewind.";
export const REWIND_CHANGED = "The chat changed. Try again.";
export const UNDO_EXPIRED = "This rewind can't be undone after a new message.";

/** Web clients throw `{status}`, the Electron API client throws `{httpStatus}`. */
export function ws5HttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const value = (error as { status?: unknown; httpStatus?: unknown }).status ?? (error as { httpStatus?: unknown }).httpStatus;
  return typeof value === "number" ? value : undefined;
}

/**
 * A short server error code from any transport shape: Web `code`, Electron `AppError.detail`, or a JSON
 * `body.error.code`.
 */
export function ws5ErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, detail } = error as { code?: unknown; detail?: unknown };
  const direct = code ?? detail;
  if (typeof direct === "string") return direct;
  const nested = (error as { body?: { error?: { code?: unknown } } }).body?.error?.code;
  return typeof nested === "string" ? nested : undefined;
}

/** Allowlisted copy for a failed fork (row menu or message action). */
export function forkErrorCopy(error: unknown): string {
  return ws5HttpStatus(error) === 413 ? FORK_TOO_LARGE : FORK_FAILED;
}

type RewindConfirmation = { chatId: string; messageId: string; runId: string; baseRevision: number; clientRequestId: string };

/**
 * Fork from a reply. One `clientRequestId` per (chat, message) attempt, reused on retry, so a double click or
 * a retried request returns the same fork. The caller opens the new chat's tab from the returned result.
 */
export function useChatBranching(options: {
  client: Pick<Ws5ChatClient, "fork" | "revision" | "rewind" | "undoRewind" | "latestRewind"> | null;
  chatId: string | null;
  onForked?(result: CanonicalForkChatResponse): void;
  /** Called after a rewind or Undo commits, so the host reloads the transcript if its stream has not. */
  onTranscriptChanged?(): void;
  /** Changes when the transcript changes (e.g. its message count): the rewind is reread, so an expired Undo goes away. */
  transcriptKey?: string | number;
}) {
  const { client, chatId, onForked, onTranscriptChanged, transcriptKey } = options;
  /** The chat open now; a late response for another chat never changes this chat's state. */
  const openChat = useRef(chatId);
  openChat.current = chatId;
  const [rewind, setRewind] = useState<CanonicalChatRewind | null>(null);
  /** Bumped by every local rewind or Undo result, so a state read that started earlier never overwrites it. */
  const rewindVersion = useRef(0);
  const [rewindBusy, setRewindBusy] = useState<string | null>(null);
  /** A rewind that found a reply still running, waiting for "Stop and rewind" or "Keep running". Kept per chat. */
  const [pendingConfirm, setPendingConfirm] = useState<RewindConfirmation | null>(null);
  const confirmation = pendingConfirm?.chatId === chatId ? pendingConfirm : null;
  useEffect(() => {
    setRewind(null);
  }, [chatId, client]);
  useEffect(() => {
    if (!client || !chatId) return;
    let current = true;
    const version = rewindVersion.current;
    client.latestRewind(chatId).then((latest) => { if (current && version === rewindVersion.current) setRewind(latest); }).catch((cause: unknown) => {
      console.warn("[chat] Rewind state unavailable:", cause instanceof Error ? cause.name : "UnknownError");
    });
    return () => { current = false; };
  }, [chatId, client, transcriptKey]);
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
  const sendRewind = useCallback(async (messageId: string, confirmed?: RewindConfirmation): Promise<CanonicalChatRewind | null> => {
    if (!client || !chatId || rewindBusy) return null;
    setRewindBusy(messageId);
    setFailure(null);
    setPendingConfirm(null);
    // One request id per (chat, message) until it succeeds: if the rewind committed but the response was lost, the
    // retry gets that committed rewind back instead of a conflict.
    const key = `rewind\0${chatId}\0${messageId}`;
    let clientRequestId = confirmed?.clientRequestId ?? attempts.current.get(key);
    if (!clientRequestId) {
      clientRequestId = `req_rwd_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
      if (attempts.current.size >= 50) attempts.current.delete(attempts.current.keys().next().value!);
      attempts.current.set(key, clientRequestId);
    }
    let baseRevision = confirmed?.baseRevision;
    try {
      baseRevision ??= await client.revision(chatId);
      const result = await client.rewind(chatId, {
        clientRequestId, baseRevision, throughMessageId: messageId, ...(confirmed ? { cancelRunId: confirmed.runId } : {}),
      });
      attempts.current.delete(key);
      if (openChat.current !== chatId) return result.rewind;
      rewindVersion.current += 1;
      setRewind(result.rewind);
      onTranscriptChanged?.();
      return result.rewind;
    } catch (cause: unknown) {
      console.warn("[chat] Rewind failed:", cause instanceof Error ? cause.name : "UnknownError");
      const status = ws5HttpStatus(cause);
      const code = ws5ErrorCode(cause);
      if (openChat.current !== chatId) return null;
      // A reply is still running: ask before stopping it (R2). After a confirmed stop that did not work, say so.
      const runId = ws5BusyRunId(cause);
      if (status === 409 && code === "chat_busy" && !confirmed && runId && baseRevision !== undefined) {
        setPendingConfirm({ chatId, messageId, runId, baseRevision, clientRequestId });
      } else setFailure({ messageId, text: code === "chat_busy" ? REWIND_BUSY : status === 409 ? REWIND_CHANGED : REWIND_FAILED });
      return null;
    } finally {
      setRewindBusy(null);
    }
  }, [chatId, client, onTranscriptChanged, rewindBusy]);
  const rewindTo = useCallback((messageId: string) => sendRewind(messageId), [sendRewind]);
  /** "Stop and rewind": the same request (same `clientRequestId`), now allowed to cancel the running reply. */
  const confirmRewind = useCallback(async (): Promise<CanonicalChatRewind | null> => (
    confirmation ? sendRewind(confirmation.messageId, confirmation) : null
  ), [confirmation, sendRewind]);
  const cancelRewindConfirm = useCallback(() => setPendingConfirm(null), []);

  /** Undoes the shown rewind, or `exact` (a toast's own rewind, captured before the marker state caught up). */
  const undoRewind = useCallback(async (exact?: CanonicalChatRewind) => {
    const target = exact ?? rewind;
    if (!client || !chatId || !target) return;
    try {
      await client.undoRewind(chatId, target.id, target.revisionAfter);
      if (openChat.current !== chatId) return;
      rewindVersion.current += 1;
      setRewind(null);
      onTranscriptChanged?.();
    } catch (cause: unknown) {
      console.warn("[chat] Undo rewind failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (openChat.current !== chatId) return;
      // Only an expired Undo (409) removes the marker; a timeout or server error keeps it so Undo can be retried.
      const expired = ws5HttpStatus(cause) === 409;
      if (expired) { rewindVersion.current += 1; setRewind(null); }
      setFailure({ messageId: target.throughMessageId, text: expired ? UNDO_EXPIRED : REWIND_FAILED });
    }
  }, [chatId, client, onTranscriptChanged, rewind]);

  const errorFor = (messageId: string) => (failure?.messageId === messageId ? failure.text : null);
  return {
    fork, busyMessageId, errorFor, clearError: () => setFailure(null), rewind, rewindTo, rewindBusy, undoRewind,
    pendingRewindConfirm: confirmation ? { messageId: confirmation.messageId } : null, confirmRewind, cancelRewindConfirm,
  };
}
