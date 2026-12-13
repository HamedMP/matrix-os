import { useEffect, useState } from "react";
import { isStoreListingReady, type StoreCategoryId, type StoreConnection, type StoreSearchPage } from "@matrix-os/contracts/store";
import { StoreRequestError, type StoreClient } from "./store-port.js";

export interface StoreSearchFilters { category: StoreCategoryId | null; worksWith: string[]; readyFirst: boolean }

export type SearchState =
  | { status: "loading" }
  | { status: "error"; code: string }
  | { status: "ready"; page: StoreSearchPage };

/** Results, then Close matches (any term), then Build it with Matrix: never a blank list (R-BR-9). */
/** `refresh` re-runs the search (after an install) without a manual retry. */
export function useStoreSearch(client: StoreClient, q: string, filters: StoreSearchFilters, refresh = 0): [SearchState, () => void] {
  const [state, setState] = useState<SearchState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const worksWithKey = filters.worksWith.join(",");
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    const base = { q, ...(filters.category ? { category: filters.category } : {}), ...(worksWithKey ? { worksWith: worksWithKey.split(",") } : {}) };
    // 80 ms debounce: typing never fires a request per keystroke.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          let page = await client.search({ ...base, match: "all" }, controller.signal);
          if (page.items.length === 0 && q.trim()) {
            const close = await client.search({ ...base, match: "any" }, controller.signal);
            // An unfinished exact search stays unfinished, whatever the close matches say.
            page = page.incomplete ? { ...close, incomplete: true } : close;
          }
          if (!controller.signal.aborted) setState({ status: "ready", page });
        } catch (error) {
          if (controller.signal.aborted) return;
          setState({ status: "error", code: error instanceof StoreRequestError ? error.code : "unknown" });
        }
      })();
    }, 80);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [client, q, filters.category, worksWithKey, attempt, refresh]);
  return [state, () => setAttempt(n => n + 1)];
}

export function orderResults(items: StoreSearchPage["items"], readyFirst: boolean, inventory: readonly StoreConnection[] | null | undefined): StoreSearchPage["items"] {
  if (!readyFirst || !inventory) return items;
  const ready = new Set(items.filter(i => isStoreListingReady(i.listing, inventory)));
  return [...ready, ...items.filter(i => !ready.has(i))];
}
