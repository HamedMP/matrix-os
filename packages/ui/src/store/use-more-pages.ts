import { useCallback, useMemo, useRef, useState } from "react";
import { StoreRequestError } from "./store-port.js";

export interface MorePages<T> {
  items: T[];
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  loadMore(): void;
}

interface Appended<T> { first: unknown; items: T[]; cursor: string | null; error: string | null }

/**
 * Follows `nextCursor` after the first page: "Show more" appends the next page instead of hiding
 * results. A new first page (new query, refresh) starts over; answers for an older one are dropped.
 */
export function useMorePages<T>(first: { items: T[]; nextCursor: string | null } | null, fetchPage: (cursor: string, signal: AbortSignal) => Promise<{ items: T[]; nextCursor: string | null }>): MorePages<T> {
  const [appended, setAppended] = useState<Appended<T> | null>(null);
  const [loadingFor, setLoadingFor] = useState<unknown>(null);
  const inFlight = useRef<{ first: unknown; controller: AbortController } | null>(null);
  const current = useMemo<Appended<T>>(() => appended && appended.first === first ? appended : { first, items: [], cursor: first?.nextCursor ?? null, error: null }, [appended, first]);
  const loadMore = useCallback(() => {
    if (!current.cursor || (inFlight.current && inFlight.current.first === first)) return;
    inFlight.current?.controller.abort();
    const controller = new AbortController();
    inFlight.current = { first, controller };
    setLoadingFor(first);
    fetchPage(current.cursor, controller.signal).then(
      page => { if (!controller.signal.aborted) setAppended({ first, items: [...current.items, ...page.items], cursor: page.nextCursor, error: null }); },
      (failure: unknown) => { if (!controller.signal.aborted) setAppended({ ...current, error: failure instanceof StoreRequestError ? failure.code : "unknown" }); },
    ).finally(() => {
      if (inFlight.current?.controller === controller) inFlight.current = null;
      setLoadingFor((value: unknown) => (value === first ? null : value));
    });
  }, [current, fetchPage, first]);
  return { items: [...(first?.items ?? []), ...current.items], hasMore: current.cursor !== null, loading: loadingFor === first && first !== null, error: current.error, loadMore };
}
