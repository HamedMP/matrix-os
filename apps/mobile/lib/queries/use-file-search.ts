import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { keepPreviousWithin } from "@/lib/queries/keep-previous";
import { useActiveGateway } from "@/lib/queries/use-active-gateway";
import { mobileQueryKeys } from "@/lib/requests/query-keys";
import {
  FILE_SEARCH_LIMIT,
  FILE_SEARCH_MAX_LIMIT,
  FILE_SEARCH_QUERY_MAX,
  searchFiles,
  type FileMatch,
  type FileSearchResult,
} from "@/lib/requests/file-search";
import { showToast } from "@/lib/toast";

const SEARCH_DEBOUNCE_MS = 300;
const STALE_MS = 30_000;

/** What the open folder has first, then what the other folders have. The computer finds the open folder's too. */
function mergeMatches(
  query: string,
  entries: readonly { name: string; type: FileMatch["type"] }[],
  found: readonly FileMatch[],
): FileMatch[] {
  const wanted = query.toLowerCase();
  const matches = (item: { name: string }) => item.name.toLowerCase().includes(wanted);
  const here = entries.filter(matches).map(({ name, type }) => ({ name, type, path: name }));
  const known = new Set(here.map(({ path }) => path));
  return [...here, ...found.filter((match) => matches(match) && !known.has(match.path))];
}

/**
 * The answer to a search asked again. One that stopped early may have found
 * less than the last, whose matches are still there: a change made from the
 * phone is written to them at once.
 */
function withKnownMatches(answer: FileSearchResult, last: FileSearchResult | undefined, limit: number): FileSearchResult {
  if (answer.cutShort !== "time" || !last) return answer;
  const found = new Set(answer.matches.map(({ path }) => path));
  const known = last.matches.filter(({ path }) => !found.has(path));
  return { ...answer, matches: [...answer.matches, ...known].slice(0, limit) };
}

/** `text` once it has stayed the same for a moment. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}

/** How to ask the active computer for `query`, for a list of up to `limit`. */
function useSearchOptions(query: string) {
  const { userId, computerKey, session } = useActiveGateway();
  return (limit: number) => queryOptions({
    queryKey: mobileQueryKeys.fileSearch(userId, computerKey, query, limit),
    queryFn: async ({ signal, client, queryKey }) => {
      const gateway = await session();
      if (!gateway) throw new Error("Search unavailable.");
      const answer = await searchFiles(gateway.getToken ?? gateway.token, gateway.gatewayUrl, query, { limit, signal });
      return withKnownMatches(answer, client.getQueryData<FileSearchResult>(queryKey), limit);
    },
    staleTime: STALE_MS,
  });
}

/** Reads the longer list for `query` beside the one on screen, which stays until the longer one is there. */
function useLongerList(query: string, optionsFor: ReturnType<typeof useSearchOptions>) {
  const queryClient = useQueryClient();
  const [readFor, setReadFor] = useState<string | null>(null);
  const [readingFor, setReadingFor] = useState<string | null>(null);
  return {
    shown: readFor === query,
    isLoading: readingFor === query,
    show: async () => {
      setReadingFor(query);
      try {
        await queryClient.fetchQuery(optionsFor(FILE_SEARCH_MAX_LIMIT));
        setReadFor(query);
      } catch (error: unknown) {
        console.warn("[mobile] longer file search failed", error instanceof Error ? error.name : "unknown");
        showToast("More results could not be loaded.", "error");
      } finally {
        setReadingFor((current) => (current === query ? null : current));
      }
    },
  };
}

/**
 * Finds files and folders by name in the whole home. `entries` are those of the
 * open folder, which are matched at once. The computer is asked when typing
 * stops, and a search that newer text replaces is called off.
 */
export function useFileSearch(text: string, entries: readonly { name: string; type: FileMatch["type"] }[]) {
  const queryClient = useQueryClient();
  const { userId, computerKey, ready, isComputerError } = useActiveGateway();
  const query = text.trim().slice(0, FILE_SEARCH_QUERY_MAX).trim();
  const settled = useSettled(query);
  const active = query !== "";
  const optionsFor = useSearchOptions(settled);
  const longer = useLongerList(settled, optionsFor);
  const search = useQuery({
    ...optionsFor(longer.shown ? FILE_SEARCH_MAX_LIMIT : FILE_SEARCH_LIMIT),
    enabled: ready && active && settled !== "",
    // Narrowed to the new text, these still match while its own answer is on the way.
    placeholderData: keepPreviousWithin(mobileQueryKeys.fileSearches(userId, computerKey)),
  });

  const found = search.data?.matches;
  const results = useMemo(() => (active ? mergeMatches(query, entries, found ?? []) : []), [active, query, entries, found]);
  const asked = active && query === settled;
  const isError = asked && !search.isFetching && (isComputerError || search.isError);
  const answered = asked && search.isSuccess && !search.isPlaceholderData;
  const cutShort = answered ? search.data.cutShort : null;

  return {
    /** Whether there is something to search for. */
    active,
    query,
    results,
    isSearching: active && !isError && !answered,
    /** The other folders could not be searched. */
    isError,
    cutShort,
    canShowMore: cutShort === "limit" && !longer.shown,
    isLoadingMore: longer.isLoading,
    showMore: longer.show,
    refresh: async () => {
      if (isComputerError) await queryClient.refetchQueries({ queryKey: mobileQueryKeys.activeComputer(userId) });
      else if (active) await search.refetch();
    },
  };
}
