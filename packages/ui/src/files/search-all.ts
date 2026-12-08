import type { FilesSearchResult } from "@matrix-os/contracts";
import { FilesProviderError, type FilesComputer } from "./files-provider";

/** F-7: each computer gets this long before it reports "timed out". */
export const SEARCH_ALL_TIMEOUT_MS = 3_000;

export type ComputerSearchOutcome =
  | { status: "searching" }
  | { status: "searched"; result: FilesSearchResult }
  | { status: "timed_out" }
  | { status: "offline" }
  | { status: "no_access" }
  | { status: "unavailable" };

export class SearchTimeoutError extends Error {
  constructor() {
    super("Search timed out");
    this.name = "SearchTimeoutError";
  }
}

/**
 * Searches every computer at once (spec 2787 B4). Each computer reports on its
 * own as soon as it answers, times out, or fails, so one slow computer never
 * holds back the others. Resolves when every computer has reported.
 */
// swarm-stub: `client.files.searchAll` (packages/client/src/files/search-all.ts) once WS-2 lands.
export async function searchAllComputers(
  computers: readonly FilesComputer[],
  query: string,
  options: { content: boolean; signal: AbortSignal; timeoutMs?: number; onOutcome: (computerId: string, outcome: ComputerSearchOutcome) => void },
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? SEARCH_ALL_TIMEOUT_MS;
  await Promise.all(computers.map(async (computer) => {
    if (computer.status === "offline") { options.onOutcome(computer.id, { status: "offline" }); return; }
    const search = computer.provider?.search;
    if (!search) { options.onOutcome(computer.id, { status: "unavailable" }); return; }
    options.onOutcome(computer.id, { status: "searching" });
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new SearchTimeoutError()), timeoutMs);
    try {
      const result = await Promise.race([
        search(query, { content: options.content, signal: AbortSignal.any([options.signal, timeout.signal]) }),
        new Promise<never>((_, reject) => timeout.signal.addEventListener("abort", () => reject(new SearchTimeoutError()), { once: true })),
      ]);
      if (!options.signal.aborted) options.onOutcome(computer.id, { status: "searched", result });
    } catch (error: unknown) {
      if (options.signal.aborted) return;
      if (error instanceof SearchTimeoutError || timeout.signal.aborted) options.onOutcome(computer.id, { status: "timed_out" });
      else if (error instanceof FilesProviderError && error.code === "offline") options.onOutcome(computer.id, { status: "offline" });
      else if (error instanceof FilesProviderError && error.code === "no_access") options.onOutcome(computer.id, { status: "no_access" });
      else {
        console.warn("[files] Search failed:", error instanceof Error ? error.name : "UnknownError");
        options.onOutcome(computer.id, { status: "unavailable" });
      }
    } finally {
      clearTimeout(timer);
    }
  }));
}
