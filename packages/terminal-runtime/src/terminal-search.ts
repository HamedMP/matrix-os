// One computer's terminal search (spec 2772 C2): the directory says which
// terminals exist, the index holds their recent text.
import { TerminalComputerSlugSchema, TerminalSearchResultSchema, type TerminalSearchResult } from "@matrix-os/contracts/terminal-search";
import { z } from "zod/v4";
import { SEARCH_LINES_PER_TERMINAL, TerminalSearchIndex } from "./search-index.js";
import type { TerminalDirectory } from "./terminal-directory.js";

export const TerminalSearchRequestSchema = z.object({
  q: z.string().min(1).max(128),
  limit: z.number().int().min(1).max(50),
  cursor: z.string().regex(/^[0-9]{1,6}$/).optional(),
  since: z.string().datetime().optional(),
  agentsOnly: z.boolean().optional(),
  /** The slug the client calls this computer, so full addresses match. */
  computer: TerminalComputerSlugSchema.optional(),
}).strict();
export type TerminalSearchRequest = z.infer<typeof TerminalSearchRequestSchema>;

const AGENT_STATUSES = new Set(["working", "blocked", "done", "error"]);

export function createTerminalSearch(options: {
  directory: TerminalDirectory;
  /** The terminal's screen and history, oldest line first; null when unreadable. */
  capture(ref: { workspaceId: string; tabId: string }, lines: number): Promise<string[] | null>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const index = new TerminalSearchIndex({ capture: (entry) => options.capture(entry.ref, SEARCH_LINES_PER_TERMINAL), now });
  return {
    index,
    async search(input: TerminalSearchRequest): Promise<TerminalSearchResult> {
      const request = TerminalSearchRequestSchema.parse(input);
      const all = await options.directory.list();
      const live = all.filter((entry) => entry.status !== "exited");
      index.retain(new Set(live.map((entry) => `${entry.ref.workspaceId}:${entry.ref.tabId}`)));
      const since = request.since ? Date.parse(request.since) : undefined;
      const scope = live.filter((entry) => (since === undefined || Date.parse(entry.updatedAt) >= since)
        && (!request.agentsOnly || entry.agent !== undefined || AGENT_STATUSES.has(entry.status)));
      const { failed } = await index.refresh(scope);
      const hits = index.search(request.q, scope, request.computer);
      const offset = Number(request.cursor ?? "0");
      const page = hits.slice(offset, offset + request.limit);
      const next = offset + page.length;
      return TerminalSearchResultSchema.parse({
        hits: page,
        nextCursor: next < hits.length ? String(next) : null,
        searchedTerminals: scope.length - failed,
        partial: failed > 0,
        observedAt: new Date(now()).toISOString(),
      });
    },
    close(): void { index.retain(new Set()); },
  };
}
export type TerminalSearch = ReturnType<typeof createTerminalSearch>;
