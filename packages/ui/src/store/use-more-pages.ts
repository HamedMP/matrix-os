import { useCallback, useMemo, useRef, useState } from "react";
import { StoreRequestError } from "./store-port.js";

export interface MorePages<T> {
  items: T[];
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  /** The last appended page was unfinished: the list is not complete, and `loadMore` continues it. */
  incomplete: boolean;
  loadMore(): void;
}

interface Appended<T> { first: unknown; items: T[]; cursor: string | null; error: string | null; incomplete: boolean }
interface Page<T> { items: T[]; nextCursor: string | null; incomplete?: boolean }

/**
 * An unfinished page is never the end of the list. With a cursor it is appended and the cursor
 * continues it; without one its items are dropped and the cursor that asked for it is kept, so the
 * same page is asked for again.
 */
function appendPage<T>(current: Appended<T>, page: Page<T>): Appended<T> {
  const incomplete = page.incomplete === true;
  if (incomplete && !page.nextCursor) return { ...current, error: null, incomplete };
  return { first: current.first, items: [...current.items, ...page.items], cursor: page.nextCursor, error: null, incomplete };
}

/**
 * Follows `nextCursor` after the first page: "Show more" appends the next page instead of hiding
 * results. A new first page (new query, refresh) starts over; answers for an older one are dropped.
 */
export function useMorePages<T>(first: Page<T> | null, fetchPage: (cursor: string, signal: AbortSignal) => Promise<Page<T>>): MorePages<T> {
  const [appended, setAppended] = useState<Appended<T> | null>(null);
  const [loadingFor, setLoadingFor] = useState<unknown>(null);
  const inFlight = useRef<{ first: unknown; controller: AbortController } | null>(null);
  const current = useMemo<Appended<T>>(() => appended && appended.first === first ? appended : { first, items: [], cursor: first?.nextCursor ?? null, error: null, incomplete: false }, [appended, first]);
  const loadMore = useCallback(() => {
    if (!current.cursor || (inFlight.current && inFlight.current.first === first)) return;
    inFlight.current?.controller.abort();
    const controller = new AbortController();
    inFlight.current = { first, controller };
    setLoadingFor(first);
    fetchPage(current.cursor, controller.signal).then(
      page => { if (!controller.signal.aborted) setAppended(appendPage(current, page)); },
      (failure: unknown) => { if (!controller.signal.aborted) setAppended({ ...current, error: failure instanceof StoreRequestError ? failure.code : "unknown" }); },
    ).finally(() => {
      if (inFlight.current?.controller === controller) inFlight.current = null;
      setLoadingFor((value: unknown) => (value === first ? null : value));
    });
  }, [current, fetchPage, first]);
  return { items: [...(first?.items ?? []), ...current.items], hasMore: current.cursor !== null, loading: loadingFor === first && first !== null, error: current.error, incomplete: current.incomplete, loadMore };
}
