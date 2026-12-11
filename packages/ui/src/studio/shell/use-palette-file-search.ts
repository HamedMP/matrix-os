import { useEffect, useMemo, useState } from "react";
import type { FilesSearchResult } from "@matrix-os/contracts";
import type { FilesComputer, FilesProvider } from "../../files/files-provider.js";

const SEARCH_DELAY_MS = 150;
const SEARCH_TIMEOUT_MS = 10_000;
const MAX_QUERY_LENGTH = 500;
const MAX_FILES = 12;

type Hit = FilesSearchResult["results"][number];
type Search = NonNullable<FilesProvider["search"]>;
type Request = { search: Search; query: string; computerId: string; scopeKey?: string | number };
type Result = { request: Request; hits: readonly Hit[]; failed: boolean };

const NO_FILES: readonly Hit[] = [];

/** Search the bound computer. A reply is only visible under the same query and sign-in. */
export function usePaletteFileSearch(open: boolean, query: string, computer?: FilesComputer, scopeKey?: string | number) {
  const provider = computer?.status === "online" ? computer.provider : null;
  const computerId = computer?.id;
  const request = useMemo<Request | null>(() => {
    if (!open || !computerId || !provider?.search || !query || query.length > MAX_QUERY_LENGTH) return null;
    return { search: provider.search.bind(provider), query, computerId, scopeKey };
  }, [open, computerId, provider, query, scopeKey]);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
        const { results } = await request.search(request.query, { content: false, signal });
        if (controller.signal.aborted) return;
        const hits = results.filter((hit) => hit.type === "file").slice(0, MAX_FILES);
        setResult({ request, hits, failed: false });
      } catch (error: unknown) {
        if (controller.signal.aborted) return;
        console.warn("[studio] palette file search failed", error instanceof Error ? error.name : "unknown_error");
        setResult({ request, hits: NO_FILES, failed: true });
      }
    }, SEARCH_DELAY_MS);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [request]);

  const matching = result?.request === request ? result : null;
  return { hits: matching?.hits ?? NO_FILES, pending: request !== null && !matching, failed: matching?.failed ?? false };
}
