import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { FlatList } from "react-native";

import type { TranscriptMessage } from "@/lib/canonical-chat-transcript";

type ReplyTurn = {
  chatId: string | null | undefined;
  promptId: string | undefined;
  startedAt: number;
  openingIndex: number | null;
};

export function useReplyScroll(messages: TranscriptMessage[], chatId?: string | null) {
  const list = useRef<FlatList<TranscriptMessage>>(null);
  const dragged = useRef(false);
  const [turn, setTurn] = useState<ReplyTurn | null>(null);

  const promptIndex = messages.findIndex((message) => message.role === "user");
  const anchorIndex = promptIndex === -1 ? messages.length : promptIndex;
  const promptId = messages[anchorIndex]?.id;
  const currentTurn = turn?.chatId === chatId && turn?.promptId === promptId ? turn : null;
  const runningIndex = messages.findLastIndex((message, index) =>
    index < anchorIndex && message.role === "assistant" && message.isRunning,
  );
  const runningReply = messages[runningIndex];
  if (!currentTurn && (runningReply || turn)) {
    setTurn(runningReply ? { chatId, promptId, startedAt: runningReply.createdAt, openingIndex: null } : null);
  }

  // Sometimes the answer replaces a textless running placeholder only after
  // completion. Keep waiting for text from the observed turn in that case.
  const firstReplyIndex = currentTurn?.openingIndex === null
    ? messages.findLastIndex((message, index) =>
      index < anchorIndex && message.role === "assistant" && message.text.length > 0
      && (runningReply ? message.isRunning : message.createdAt >= currentTurn.startedAt),
    )
    : -1;
  const onOpeningLayout = useCallback(() => {
    if (firstReplyIndex < 0) return;
    setTurn((current) => current === currentTurn && current?.openingIndex === null
      ? { ...current, openingIndex: firstReplyIndex }
      : current);
  }, [currentTurn, firstReplyIndex]);

  const newestMessage = messages[0];
  const sendingId = newestMessage?.role === "user" && newestMessage.delivery === "sending"
    ? newestMessage.id
    : undefined;
  const scrollToLatest = useCallback(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  useLayoutEffect(() => { dragged.current = false; }, [chatId]);
  useLayoutEffect(() => {
    if (!sendingId) return;
    dragged.current = false;
    scrollToLatest();
  }, [sendingId, scrollToLatest]);
  useLayoutEffect(() => {
    // Let the first text lay out before positioning it. In an inverted list
    // viewPosition=1 aligns the visual top of the row with the viewport top.
    if (turn?.openingIndex != null && !dragged.current) {
      list.current?.scrollToIndex({ index: turn.openingIndex, viewPosition: 1, animated: false });
    }
  }, [turn]);

  const onScrollBeginDrag = useCallback(() => { dragged.current = true; }, []);
  return {
    anchorIndex: currentTurn?.openingIndex != null ? anchorIndex : undefined,
    firstReplyIndex,
    onOpeningLayout,
    scrollProps: { ref: list, onScrollBeginDrag, onScrollToIndexFailed: scrollToLatest },
  };
}
