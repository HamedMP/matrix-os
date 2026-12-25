import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";

import { withPendingChanges } from "@/lib/chat-changes";
import { MAX_OLDER_CHAT_PAGES, mergeChatPages } from "@/lib/chat-pages";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { usePendingChatChanges } from "@/lib/queries/use-chat-changes";
import { fetchArchivedChats, mobileQueryKeys } from "@/lib/requests";

const NO_CHATS: CanonicalChatRecord[] = [];
const MAX_ARCHIVED_PAGES = MAX_OLDER_CHAT_PAGES + 1;

/**
 * The archived chats, latest archived first, a page at a time; with a `query`,
 * the ones the server finds for it. The hook does not wait for typing to stop.
 * Its key extends the chat list's, so whatever refreshes that refreshes this.
 */
export function useArchivedChats(query: string) {
  const gateway = useActiveGateway();
  const text = query.trim();
  const archived = useInfiniteQuery({
    queryKey: mobileQueryKeys.archivedChats(gateway.userId, gateway.computerKey, text),
    enabled: gateway.ready,
    // Chats are archived in other places than this screen.
    staleTime: 0,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const session = await gateway.session();
      if (!session) throw new Error("Archived chats unavailable.");
      return fetchArchivedChats(session.getToken ?? session.token, session.gatewayUrl, { query: text, cursor: pageParam });
    },
    // An empty page that still has a cursor is not the end of the list.
    getNextPageParam: (last) => last.nextCursor,
  });
  const pending = usePendingChatChanges(gateway.userId, gateway.computerKey);
  const pages = archived.data?.pages;
  const chats = useMemo(() => withPendingChanges(
    pages ? mergeChatPages(pages.map((page) => page.items)) : NO_CHATS,
    pending,
    { archived: true, insert: "never" },
  ), [pages, pending]);
  const hasMore = archived.hasNextPage && (pages?.length ?? 0) < MAX_ARCHIVED_PAGES;
  const { fetchNextPage } = archived;
  // An empty answer kept from an earlier visit may miss what was archived since,
  // so it does not count until this visit's own read is done.
  const isUnconfirmed = chats.length === 0 && archived.isFetching && !archived.isFetchedAfterMount;

  return {
    chats,
    hasMore,
    isPending: gateway.isComputerPending || (gateway.ready && (archived.isPending || isUnconfirmed)),
    /** The first page could not be loaded; a failed further page is `isLoadMoreError`. */
    isError: gateway.isComputerError || archived.isLoadingError,
    /** Fetches the next page, if there is one. Never rejects; a failure shows as `isLoadMoreError`. */
    loadMore: async () => {
      if (hasMore && !archived.isFetchingNextPage) await fetchNextPage();
    },
    isLoadingMore: archived.isFetchingNextPage,
    isLoadMoreError: archived.isFetchNextPageError,
    refetch: () => archived.refetch(),
  };
}
