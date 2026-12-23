import type { CanonicalChatDetailResponse, CanonicalChatListResponse, CanonicalChatRecord } from "@matrix-os/contracts";
import { useMutation, useMutationState, useQueryClient, type InfiniteData, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useCallback } from "react";

import { answeredChat, applyChatChange, type ChatChange, type ChatListPlace } from "@/lib/chat-changes";
import { makeChatChange } from "@/lib/make-chat-change";
import { useActiveGateway, type GatewaySession } from "@/lib/queries/use-active-gateway";
import { ChatChangeError, mobileQueryKeys } from "@/lib/requests";

/** The account and computer a change was made for. */
interface ChatScope {
  userId: string;
  computerKey: string;
}

interface ChatChangeRequest {
  change: ChatChange;
  scope: ChatScope;
  session: () => Promise<GatewaySession | null>;
}

export type ChatChangeResult =
  | { ok: true; record: CanonicalChatRecord | undefined }
  | { ok: false; error: ChatChangeError };

// What one page of the list holds, and what a saved page is checked against at launch.
const CHAT_PAGE_MAX = 100;

const chatChangeKey = ({ userId, computerKey }: ChatScope) => ["mobile", "chat-change", userId, computerKey] as const;

function changePage(page: CanonicalChatListResponse, change: ChatChange, place: Omit<ChatListPlace, "insert">, answer?: CanonicalChatRecord) {
  const items = applyChatChange(page.items, change, { ...place, insert: page.nextCursor ? "between" : "anywhere" }, answer);
  return items === page.items ? page : { ...page, items: items.slice(0, CHAT_PAGE_MAX) };
}

/**
 * Writes a change the server has answered to every list that has been read, and
 * to the chat itself. The lists keep the time they were read at: this is not a
 * read, and older pages follow that time.
 */
function writeChatChange(queryClient: QueryClient, { userId, computerKey }: ChatScope, change: ChatChange, answer?: CanonicalChatRecord) {
  const write = <T,>(queryKey: QueryKey, update: (data: T) => T) => {
    queryClient.setQueryData<T>(queryKey, (data) => data && update(data), {
      updatedAt: queryClient.getQueryState(queryKey)?.dataUpdatedAt,
    });
  };
  const cache = queryClient.getQueryCache();
  const chatsKey = mobileQueryKeys.canonicalChats(userId, computerKey);
  for (const { queryKey } of cache.findAll({ queryKey: chatsKey })) {
    const [kind, id] = queryKey.slice(chatsKey.length);
    const place = { archived: kind === "archived", ...(kind === "project" ? { projectId: String(id) } : {}) };
    if (kind === undefined) write<CanonicalChatListResponse>(queryKey, (page) => changePage(page, change, place, answer));
    else {
      write<InfiniteData<CanonicalChatListResponse>>(queryKey, (data) => ({
        ...data, pages: data.pages.map((page) => changePage(page, change, place, answer)),
      }));
    }
  }
  for (const { queryKey } of cache.findAll({ queryKey: mobileQueryKeys.chatSearches(userId, computerKey) })) {
    write<readonly CanonicalChatRecord[]>(queryKey, (chats) => applyChatChange(chats, change, { archived: false, insert: "never" }, answer));
  }
  const detailKey = mobileQueryKeys.canonicalChatDetail(userId, computerKey, change.record.chat.id);
  if (!answer) {
    queryClient.removeQueries({ queryKey: detailKey, type: "inactive" });
    return;
  }
  write<CanonicalChatDetailResponse>(detailKey, (detail) => {
    const record = answeredChat(detail.record, answer);
    // The next message is sent at this revision, so it may only take the one
    // step this change made. Anything further also brought messages not read yet.
    const { revision } = detail.record.chat;
    const read = answer.chat.revision === revision + 1 ? answer.chat.revision : revision;
    return { ...detail, record: { ...record, chat: { ...record.chat, revision: read } } };
  });
}

/** Reads everything again that shows the chat; what was on its way is out of date. */
function refreshChat(queryClient: QueryClient, { userId, computerKey }: ChatScope, chatId: string | null) {
  void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.canonicalChats(userId, computerKey) });
  void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.chatSearches(userId, computerKey) });
  if (chatId) void queryClient.invalidateQueries({ queryKey: mobileQueryKeys.canonicalChatDetail(userId, computerKey, chatId) });
}

function changeError(error: unknown): ChatChangeError {
  return error instanceof ChatChangeError ? error : new ChatChangeError("unavailable");
}

/**
 * Changes chats on the active computer: pin, rename, read marks, archive,
 * restore and delete. A change shows in the lists while it is on its way (see
 * `usePendingChatChanges`) and is written to them once the server has answered,
 * so a refusal leaves them as they were. Nothing waits for a lost connection.
 */
export function useChatChanges() {
  const queryClient = useQueryClient();
  const { userId, computerKey, session } = useActiveGateway();
  const { mutateAsync } = useMutation({
    mutationKey: chatChangeKey({ userId, computerKey }),
    mutationFn: async ({ change, session: open }: ChatChangeRequest) => {
      const gateway = await open().catch((error: unknown) => {
        console.warn("[chat] No session for a chat change:", error instanceof Error ? error.name : "UnknownError");
        return null;
      });
      // A signed-in person without a token has no connection to renew it.
      if (!gateway) throw new ChatChangeError("offline");
      return makeChatChange(gateway.getToken ?? gateway.token, gateway.gatewayUrl, change);
    },
    networkMode: "always",
    retry: false,
    gcTime: 0,
    onSuccess: async (answer, { change, scope }) => {
      // Pages still being read were asked for before this change.
      await queryClient.cancelQueries({ queryKey: mobileQueryKeys.canonicalChats(scope.userId, scope.computerKey) });
      writeChatChange(queryClient, scope, change, answer);
      refreshChat(queryClient, scope, answer ? change.record.chat.id : null);
    },
    onError: (error, { change, scope }) => {
      const { record } = change;
      const gone = changeError(error).reason === "not_found";
      if (gone) writeChatChange(queryClient, scope, { type: "delete", record, requestId: "" });
      // Either way the lists were out of date, or whether it was done is not known.
      refreshChat(queryClient, scope, gone ? null : record.chat.id);
    },
  });

  /** Whether a change to this chat is still on its way. */
  const isChanging = useCallback((chatId: string) => queryClient.isMutating({
    mutationKey: chatChangeKey({ userId, computerKey }),
    predicate: ({ state }) => (state.variables as ChatChangeRequest | undefined)?.change.record.chat.id === chatId,
  }) > 0, [queryClient, userId, computerKey]);

  /** Makes the change. Never rejects; null when another change to the chat is on its way, as after a double tap. */
  const changeChat = useCallback(async (change: ChatChange): Promise<ChatChangeResult | null> => {
    if (isChanging(change.record.chat.id)) return null;
    try {
      return { ok: true, record: await mutateAsync({ change, scope: { userId, computerKey }, session }) };
    } catch (error: unknown) {
      return { ok: false, error: changeError(error) };
    }
  }, [isChanging, mutateAsync, session, userId, computerKey]);

  return { changeChat };
}

/** The changes still on their way for this account and computer, oldest first. */
export function usePendingChatChanges(userId: string, computerKey: string): ChatChange[] {
  return useMutationState({
    filters: { mutationKey: chatChangeKey({ userId, computerKey }), status: "pending" },
    select: ({ state }) => (state.variables as ChatChangeRequest).change,
  });
}
