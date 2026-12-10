import { MESSAGE_BRANCH_LABEL, messageBranchActions, rewindMarkerText, type MobileChatRewind } from "@matrix-os/contracts/mobile";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import type { ItemMenuAction } from "@/components/chat-menu-actions";
import type { TranscriptMessage } from "@/lib/canonical-chat-transcript";
import { useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { warningHaptic } from "@/lib/haptics";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { canonicalChatRequestId, mobileQueryKeys } from "@/lib/requests";
import { forkChat, latestRewind, rewindChat, undoRewind } from "@/lib/requests/chat-branching";
import { showToast } from "@/lib/toast";

const UNAVAILABLE = "Chat unavailable. Try again.";

interface ChatBranchingInput {
  chatId: string | null;
  detail: CanonicalChatDetailResponse | null;
  /** A turn is being worked on: Rewind waits until it ends. */
  running: boolean;
}

/** The newest message the computer has saved and still shows. */
function newestSavedId(detail: CanonicalChatDetailResponse | null): string | null {
  if (!detail || detail.messages.length === 0) return null;
  return detail.messages.reduce((newest, message) => (message.seq > newest.seq ? message : newest)).id;
}

/**
 * M5.7 Fork from here / Rewind to here on a message, and the M5.8 marker a
 * rewind leaves, with Undo until the next message is sent. Fork opens the new
 * chat; Rewind and Undo read the chat again.
 */
export function useChatBranching({ chatId, detail, running }: ChatBranchingInput) {
  const queryClient = useQueryClient();
  const gateway = useActiveGateway();
  const { userId, computerKey } = gateway;
  const { selectChat } = useCanonicalChatSession();
  const revision = detail?.record.chat.revision;
  const newest = newestSavedId(detail);
  const saved = useMemo(() => new Set(detail?.messages.map((message) => message.id) ?? []), [detail]);

  const session = useCallback(async () => {
    const current = await gateway.session();
    if (!current || !chatId) throw new Error(UNAVAILABLE);
    return { token: current.getToken ?? current.token, gatewayUrl: current.gatewayUrl, chatId };
  }, [gateway, chatId]);

  const latestKey = useMemo(() => ["chat-rewind-latest", userId, computerKey, chatId, revision] as const, [userId, computerKey, chatId, revision]);
  const latest = useQuery({
    queryKey: latestKey,
    enabled: Boolean(chatId) && revision !== undefined,
    retry: false,
    queryFn: async () => {
      const { token, gatewayUrl, chatId: id } = await session();
      return latestRewind(token, gatewayUrl, id);
    },
  });

  const reread = useCallback(() => {
    if (!chatId) return;
    void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.canonicalChatDetail(userId, computerKey, chatId) });
    void queryClient.invalidateQueries({ queryKey: ["chat-rewind-latest", userId, computerKey, chatId] });
  }, [queryClient, userId, computerKey, chatId]);

  const failed = useCallback((error: Error) => {
    warningHaptic();
    showToast(error.message, "error");
  }, []);

  const fork = useMutation({
    mutationFn: async (throughMessageId: string) => {
      const { token, gatewayUrl, chatId: id } = await session();
      return forkChat(token, gatewayUrl, id, { clientRequestId: canonicalChatRequestId(), throughMessageId });
    },
    onSuccess: (forked) => {
      void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.canonicalChats(userId, computerKey) });
      selectChat(forked.record.chat.id);
    },
    onError: failed,
  });

  const rewind = useMutation({
    mutationFn: async (throughMessageId: string) => {
      const { token, gatewayUrl, chatId: id } = await session();
      if (revision === undefined) throw new Error(UNAVAILABLE);
      return rewindChat(token, gatewayUrl, id, { clientRequestId: canonicalChatRequestId(), baseRevision: revision, throughMessageId });
    },
    onSuccess: (answer) => queryClient.setQueryData(["chat-rewind-latest", userId, computerKey, chatId, answer.record.chat.revision], answer.rewind),
    onError: failed,
    onSettled: reread,
  });

  const undo = useMutation({
    mutationFn: async (target: MobileChatRewind) => {
      const { token, gatewayUrl, chatId: id } = await session();
      if (revision === undefined) throw new Error(UNAVAILABLE);
      return undoRewind(token, gatewayUrl, id, target, revision);
    },
    onError: failed,
    onSettled: reread,
  });

  // `mutate` keeps its identity across renders; the mutation objects do not.
  const { mutate: forkFrom } = fork;
  const { mutate: rewindTo } = rewind;
  const { mutate: undoRewindMutate, isPending: undoing } = undo;

  const actionsFor = useCallback((messageId: string): ItemMenuAction[] => (
    messageBranchActions({ saved: saved.has(messageId), latest: messageId === newest, running }).map((action) => ({
      id: "item",
      key: action,
      label: MESSAGE_BRANCH_LABEL[action],
      systemImage: action === "fork" ? "arrow.triangle.branch" : "clock.arrow.circlepath",
      onSelect: () => (action === "fork" ? forkFrom(messageId) : rewindTo(messageId)),
    }))
  ), [saved, newest, running, forkFrom, rewindTo]);

  // The marker sits after the message the chat went back to, while that is still the newest one.
  const shown = latest.data && latest.data.status === "applied" && latest.data.throughMessageId === newest ? latest.data : null;

  /** The transcript, newest first, with the marker on top while a rewind can be undone. */
  const withMarker = useCallback((messages: TranscriptMessage[]): TranscriptMessage[] => (
    shown ? [{
      id: `rewind:${shown.id}`, role: "system", text: rewindMarkerText(shown), toolCalls: [], activities: [],
      isRunning: false, createdAt: 0, rewind: shown,
    }, ...messages] : messages
  ), [shown]);

  return {
    actionsFor,
    withMarker,
    undo: undoRewindMutate,
    undoing,
  };
}
