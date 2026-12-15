"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import type { BoundCanonicalShellChatReader } from "@/lib/canonical-chat-bound-reader";

interface BoundConversation {
  key: symbol;
  detail: CanonicalChatDetailResponse | null;
  canRefresh: boolean;
}

function unavailable(key: symbol): BoundConversation {
  return { key, detail: null, canRefresh: false };
}

interface Selection {
  key: symbol;
  reader: BoundCanonicalShellChatReader;
  chatId: string;
  lifetime: AbortController;
  refreshing: boolean;
}

export function useBoundCanonicalChatConversation(identity: string, isCurrent: () => boolean) {
  const [view, setView] = useState<{ identity: string; conversation: BoundConversation } | null>(null);
  const selected = useRef<Selection | null>(null);
  const pending = useRef<AbortController | null>(null);

  const retire = useCallback(() => {
    const previous = selected.current;
    selected.current = null;
    previous?.lifetime.abort();
  }, []);
  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    retire();
  }, [retire]);
  useLayoutEffect(() => {
    setView(current => current && current.identity !== identity
      ? { identity, conversation: unavailable(current.conversation.key) } : current);
    return cancel;
  }, [identity, cancel]);

  const closeBoundConversation = useCallback((key?: symbol) => {
    // Unmounting the previous conversation must not cancel a newer Open in flight.
    if (key === undefined) cancel();
    else if (selected.current?.key === key) retire();
    setView(current => key === undefined || current?.conversation.key === key ? null : current);
  }, [cancel, retire]);

  const openBoundConversation = useCallback(async (reader: BoundCanonicalShellChatReader, chatId: string,
    options: { signal?: AbortSignal } = {}) => {
    if (!isCurrent() || options.signal?.aborted || reader.signal.aborted) return false;
    pending.current?.abort();
    const request = new AbortController();
    pending.current = request;
    const signal = AbortSignal.any(options.signal ? [options.signal, request.signal] : [request.signal]);
    try {
      const detail = await reader.detail(chatId, { signal });
      if (!isCurrent() || signal.aborted || reader.signal.aborted) return false;
      retire();
      const session = { key: Symbol(chatId), reader, chatId, lifetime: new AbortController(), refreshing: false };
      selected.current = session;
      reader.signal.addEventListener("abort", () => {
        if (selected.current !== session) return;
        setView({ identity, conversation: unavailable(session.key) });
      }, { once: true, signal: session.lifetime.signal });
      setView({ identity, conversation: { key: session.key, detail, canRefresh: true } });
      return true;
    } catch (error: unknown) {
      if (!signal.aborted && !reader.signal.aborted) {
        console.warn("[canonical-chat] Bound Open unavailable:", error instanceof Error ? error.name : "UnknownError");
      }
      return false;
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }, [identity, isCurrent, retire]);

  const refreshBoundConversation = useCallback(async () => {
    const session = selected.current;
    if (!session || session.refreshing || session.reader.signal.aborted || !isCurrent()) return;
    session.refreshing = true;
    try {
      const detail = await session.reader.detail(session.chatId, { signal: session.lifetime.signal });
      if (session === selected.current && isCurrent() && !session.reader.signal.aborted) {
        setView({ identity, conversation: { key: session.key, detail, canRefresh: true } });
      }
    } catch (error: unknown) {
      if (session === selected.current && isCurrent() && !session.reader.signal.aborted) {
        console.warn("[canonical-chat] Bound detail unavailable:", error instanceof Error ? error.name : "UnknownError");
        setView({ identity, conversation: { key: session.key, detail: null, canRefresh: true } });
      }
    } finally {
      session.refreshing = false;
    }
  }, [identity, isCurrent]);

  return {
    boundConversation: view && (view.identity === identity ? view.conversation : unavailable(view.conversation.key)),
    openBoundConversation, refreshBoundConversation, closeBoundConversation,
  };
}

export type BoundCanonicalChatConversationState = ReturnType<typeof useBoundCanonicalChatConversation>;
