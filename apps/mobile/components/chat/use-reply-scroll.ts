import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { FlatList } from "react-native";

import type { TranscriptMessage } from "@/lib/canonical-chat-transcript";

type ScrollScope = {
  chatId: string | null | undefined;
  requestId: string | undefined;
};

type ReplyTurn = ScrollScope & {
  promptKey: string | undefined;
  startedAt: number | undefined;
  openingIndex: number | null;
};

function matchesChat(scope: ScrollScope, chatId: ScrollScope["chatId"], requestId: string | undefined) {
  return scope.chatId === chatId
    || (scope.chatId == null && chatId != null && requestId !== undefined && scope.requestId === requestId);
}

function reconcileTurn(
  turn: ReplyTurn | null,
  scope: ScrollScope,
  promptKey: string | undefined,
  shouldTrack: boolean,
  startedAt: number | undefined,
) {
  if (turn && turn.promptKey === promptKey && matchesChat(turn, scope.chatId, scope.requestId)) {
    return turn.chatId === scope.chatId ? turn : { ...turn, chatId: scope.chatId };
  }
  return shouldTrack ? { ...scope, promptKey, startedAt, openingIndex: null } : null;
}

function findOpeningIndex(
  messages: TranscriptMessage[],
  anchorIndex: number,
  turn: ReplyTurn | null,
  running: boolean,
) {
  if (turn?.openingIndex !== null) return -1;
  return messages.findLastIndex((message, index) =>
    index < anchorIndex && message.role === "assistant"
    && (message.text.length > 0 || Boolean(message.attachments?.length))
    && (running ? message.isRunning : turn.startedAt === undefined || message.createdAt >= turn.startedAt),
  );
}

function useReaderPosition(chatId: ScrollScope["chatId"], requestId: string | undefined, startingSend: boolean) {
  const [reader, setReader] = useState<ScrollScope | null>(null);
  const holding = reader !== null && matchesChat(reader, chatId, requestId) && !startingSend;
  if (reader && !holding) {
    setReader(null);
  } else if (reader && reader.chatId !== chatId) {
    setReader({ chatId, requestId });
  }
  const onScrollBeginDrag = useCallback(() => {
    if (!holding) setReader({ chatId, requestId });
  }, [chatId, holding, requestId]);
  return { holding, onScrollBeginDrag };
}

export function useReplyScroll(messages: TranscriptMessage[], chatId?: string | null) {
  const list = useRef<FlatList<TranscriptMessage>>(null);
  const [turn, setTurn] = useState<ReplyTurn | null>(null);

  const promptIndex = messages.findIndex((message) => message.role === "user" && message.delivery !== "failed");
  const anchorIndex = promptIndex === -1 ? messages.length : promptIndex;
  const prompt = messages[promptIndex];
  const requestId = prompt?.turnRequestId;
  const promptKey = requestId ?? prompt?.id;
  // A message steered from here is in the chat by now. While its run works, what follows it is a reply to it all the same.
  const sendingId = prompt?.delivery === "sending" || (prompt?.steeredHere && prompt.isRunning) ? promptKey : undefined;
  const runningReply = messages.findLast((message, index) =>
    index < anchorIndex && message.role === "assistant" && message.isRunning,
  );
  const currentTurn = reconcileTurn(turn, { chatId, requestId }, promptKey, Boolean(sendingId || runningReply), runningReply?.createdAt);
  if (currentTurn !== turn) setTurn(currentTurn);
  const startingSend = sendingId !== undefined && sendingId !== turn?.promptKey;
  const { holding, onScrollBeginDrag } = useReaderPosition(chatId, requestId, startingSend);

  // The first server snapshot after a local send can already contain the completed answer.
  const firstReplyIndex = findOpeningIndex(messages, anchorIndex, currentTurn, Boolean(runningReply));
  const onOpeningLayout = useCallback(() => {
    if (firstReplyIndex < 0) return;
    setTurn((current) => current === currentTurn && current?.openingIndex === null
      ? { ...current, openingIndex: firstReplyIndex }
      : current);
  }, [currentTurn, firstReplyIndex]);

  const scrollToLatest = useCallback(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  useLayoutEffect(() => {
    if (sendingId) scrollToLatest();
  }, [sendingId, scrollToLatest]);

  const openingIndex = currentTurn?.openingIndex;
  useLayoutEffect(() => {
    // Let the first reply content lay out before positioning it. In an inverted list
    // viewPosition=1 aligns the visual top of the row with the viewport top.
    if (openingIndex != null && !holding) {
      list.current?.scrollToIndex({ index: openingIndex, viewPosition: 1, animated: false });
    }
  }, [holding, openingIndex]);

  return {
    // Protect the native position before a pending reply can replace the
    // first visible content, even if the opening never needs a scroll command.
    anchorIndex: currentTurn && (holding || openingIndex != null) ? anchorIndex : undefined,
    firstReplyIndex,
    onOpeningLayout,
    scrollProps: { ref: list, onScrollBeginDrag, onScrollToIndexFailed: scrollToLatest },
  };
}
