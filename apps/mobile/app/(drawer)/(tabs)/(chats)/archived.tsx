import { useEffect, useState } from "react";

import { ArchivedChatsScreen } from "@/components/chat-management/ArchivedChatsScreen";
import { useBackOr } from "@/components/projects/use-back-or";
import { useArchivedChats } from "@/lib/queries/use-archived-chats";
import { CHAT_SCREEN_HREF } from "@/lib/shell-routes";

// The pause after typing before the server searches, as in the side panel.
const SEARCH_DELAY_MS = 300;

export default function ArchivedChatsRoute() {
  const goBack = useBackOr(CHAT_SCREEN_HREF);
  const [searchText, setSearchText] = useState("");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const archived = useArchivedChats(query);

  useEffect(() => {
    const text = searchText.trim();
    // An emptied field lists every chat at once.
    const timer = setTimeout(() => setQuery(text), text ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [searchText]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      // A failure does not reject: it shows as the list's own state.
      await archived.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <ArchivedChatsScreen
      state={archived.isPending ? "loading" : archived.isError ? "error" : "ready"}
      chats={archived.chats}
      searchText={searchText}
      onChangeSearchText={setSearchText}
      query={query}
      hasMore={archived.hasMore}
      loadingMore={archived.isLoadingMore}
      loadMoreFailed={archived.isLoadMoreError}
      refreshing={refreshing}
      onRefresh={() => void refresh()}
      onRetry={() => void archived.refetch()}
      onLoadMore={() => void archived.loadMore()}
      onBack={goBack}
    />
  );
}
