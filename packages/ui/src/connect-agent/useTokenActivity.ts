"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clientErrorMessage, isMatrixClientError } from "@matrix-os/client";
import type { ExternalAction } from "@matrix-os/contracts/public-api";

type Page = { items: ExternalAction[]; nextBefore: string | null };
type Query = { tokenId?: string; before?: string };

/** The two activity sources: this computer's `tokens.activity` and the platform's calls (proxy denials included). */
export interface TokenActivityClient {
  activity(input: Query): Promise<Page>;
  platformActivity(input: Query): Promise<Page>;
}

/** One source's loaded rows (newest first) and whether it has older pages. */
export interface ActivitySource { items: ExternalAction[]; more: boolean }

/** Bounded: a long Older session never grows past this many rows per source; paging stops there, visibly. */
export const MAX_ACTIVITY_ROWS_PER_SOURCE = 500;

/**
 * Newest first across sources. Sources page independently, so a row is shown
 * only if no source that still has older pages could hold a newer row not yet
 * loaded: nothing older than the oldest loaded row of such a source appears.
 */
export function mergeActivity(sources: readonly ActivitySource[]): ExternalAction[] {
  let floor = "";
  for (const source of sources) {
    const oldest = source.items.at(-1)?.at;
    if (source.more && oldest && oldest > floor) floor = oldest;
  }
  return sources.flatMap((source) => source.items)
    .filter((row) => row.at >= floor)
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id.localeCompare(b.id)));
}

const SOURCE_LABELS = ["This computer", "Matrix account"] as const;
const describe = (error: unknown) => clientErrorMessage(isMatrixClientError(error) ? error.code : "unknown");

/** `capped`: the row cap was reached; older rows exist but aren't fetched (and never silently skipped). */
interface SourceState { items: ExternalAction[]; cursor: string | null; error: string | null; capped: boolean }
const EMPTY: SourceState = { items: [], cursor: null, error: null, capped: false };

/**
 * Settings Activity on every surface (spec 2773 K5): this computer's and the
 * platform's token calls in one list, each source paged with its own cursor.
 * A failing source names itself; the rows that loaded still show.
 */
export function useTokenActivity(client: TokenActivityClient | null) {
  const [sources, setSources] = useState<[SourceState, SourceState] | null>(null);
  const [filter, setFilterState] = useState<string | null>(null);
  const generation = useRef(0);
  const current = useRef<[SourceState, SourceState] | null>(null);

  const load = useCallback(async (tokenId: string | null, older: boolean) => {
    if (!client) return;
    const run = older ? generation.current : ++generation.current;
    const before = older ? current.current : null;
    const fetchers = [client.activity.bind(client), client.platformActivity.bind(client)] as const;
    const next = await Promise.all(fetchers.map(async (fetchPage, index): Promise<SourceState> => {
      const previous = before?.[index] ?? EMPTY;
      // An exhausted or capped source isn't asked again for older rows.
      if (older && (previous.cursor === null || previous.capped)) return previous;
      try {
        const page = await fetchPage({ ...(tokenId ? { tokenId } : {}), ...(older && previous.cursor ? { before: previous.cursor } : {}) });
        const items = [...(older ? previous.items : []), ...page.items];
        // Past the cap the page is cut and paging stops: its cursor would skip the cut rows.
        if (items.length > MAX_ACTIVITY_ROWS_PER_SOURCE) {
          return { items: items.slice(0, MAX_ACTIVITY_ROWS_PER_SOURCE), cursor: previous.cursor, error: null, capped: true };
        }
        return { items, cursor: page.nextBefore, error: null, capped: items.length === MAX_ACTIVITY_ROWS_PER_SOURCE && page.nextBefore !== null };
      } catch (error: unknown) {
        return { ...previous, error: `${SOURCE_LABELS[index]}: ${describe(error)}` };
      }
    }));
    // A reply for an older filter is dropped.
    if (run !== generation.current) return;
    current.current = [next[0]!, next[1]!];
    setSources(current.current);
  }, [client]);

  useEffect(() => {
    current.current = null;
    setSources(null);
    void load(filter, false);
  }, [load, filter]);

  const setFilter = useCallback((tokenId: string | null) => { setFilterState(tokenId); }, []);
  const loadMore = useCallback(() => load(filter, true), [load, filter]);

  // A capped source still has older rows: it keeps the merge floor so other sources don't show past it.
  const merged = sources ? mergeActivity(sources.map((source) => ({ items: source.items, more: source.cursor !== null || source.capped }))) : null;
  const errors = sources?.map((source) => source.error).filter((error): error is string => error !== null) ?? [];
  return {
    items: merged,
    loading: sources === null,
    error: errors.length > 0 ? errors.join(" · ") : null,
    filter,
    setFilter,
    hasMore: sources?.some((source) => source.cursor !== null && !source.capped) ?? false,
    /** Some older rows aren't shown because a source reached the row cap (say so in the UI). */
    capped: sources?.some((source) => source.capped) ?? false,
    loadMore,
    reload: useCallback(() => load(filter, false), [load, filter]),
  };
}
