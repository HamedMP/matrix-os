import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { FlatList } from "react-native";

import type { TranscriptMessage } from "@/lib/canonical-chat-transcript";

type AnchoredTurn = {
  chatId: string | null | undefined;
  promptId: string | undefined;
  replyIndex: number;
};

export function useReplyScroll(messages: TranscriptMessage[], chatId?: string | null) {
  const list = useRef<FlatList<TranscriptMessage>>(null);
  const dragged = useRef(false);
  const [turn, setTurn] = useState<AnchoredTurn | null>(null);

  const promptIndex = messages.findIndex((message) => message.role === "user");
  const anchorIndex = promptIndex === -1 ? messages.length : promptIndex;
  const promptId = messages[anchorIndex]?.id;
  const sameTurn = turn !== null && turn.chatId === chatId && turn.promptId === promptId;
  if (turn !== null && !sameTurn) setTurn(null);

  const firstReplyIndex = sameTurn ? -1 : messages.findLastIndex((message, index) =>
    index < anchorIndex && message.role === "assistant" && message.isRunning && message.text.length > 0,
  );
  const onOpeningLayout = useCallback(() => {
    setTurn((current) => current ?? { chatId, promptId, replyIndex: firstReplyIndex });
  }, [chatId, promptId, firstReplyIndex]);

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
    if (turn && !dragged.current) {
      list.current?.scrollToIndex({ index: turn.replyIndex, viewPosition: 1, animated: false });
    }
  }, [turn]);

  const onScrollBeginDrag = useCallback(() => { dragged.current = true; }, []);
  return {
    anchorIndex: sameTurn ? anchorIndex : undefined,
    firstReplyIndex,
    onOpeningLayout,
    scrollProps: { ref: list, onScrollBeginDrag, onScrollToIndexFailed: scrollToLatest },
  };
}
