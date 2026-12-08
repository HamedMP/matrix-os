// One computer's terminal search (spec 2772 C2): the directory says which
// terminals exist, the index holds their recent text. A search's first page
// fixes its result set; later pages read that set, so output arriving between
// pages cannot repeat or skip hits.
import { randomBytes } from "node:crypto";
import {
  TerminalComputerSlugSchema,
  TerminalSearchCursorSchema,
  TerminalSearchResultSchema,
  type TerminalSearchHit,
  type TerminalSearchResult,
} from "@matrix-os/contracts/terminal-search";
import { z } from "zod/v4";
import { SEARCH_LINES_PER_TERMINAL, TerminalSearchIndex, searchIndexKey } from "./search-index.js";
import type { TerminalDirectory } from "./terminal-directory.js";

export const TerminalSearchRequestSchema = z.object({
  q: z.string().min(1).max(128),
  limit: z.number().int().min(1).max(50),
  cursor: TerminalSearchCursorSchema.optional(),
  since: z.string().datetime().optional(),
  agentsOnly: z.boolean().optional(),
  /** The slug the client calls this computer, so full addresses match. */
  computer: TerminalComputerSlugSchema.optional(),
}).strict();
export type TerminalSearchRequest = z.infer<typeof TerminalSearchRequestSchema>;

const AGENT_STATUSES = new Set(["working", "blocked", "done", "error"]);
/** How long a search's later pages stay readable after its first page. */
export const SEARCH_SNAPSHOT_TTL_MS = 30_000;
const MAX_SNAPSHOTS = 16;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

interface SearchSnapshot {
  /** The request a cursor must repeat (everything but `limit` and `cursor`). */
  fingerprint: string;
  hits: TerminalSearchHit[];
  searchedTerminals: number;
  partial: boolean;
  bytes: number;
  expiresAt: number;
}

function fingerprint(request: TerminalSearchRequest): string {
  return JSON.stringify([request.q, request.since ?? null, request.agentsOnly ?? false, request.computer ?? null]);
}

function hitBytes(hits: readonly TerminalSearchHit[]): number {
  let bytes = 0;
  for (const hit of hits) {
    bytes += 1_024 + hit.entry.name.length * 2 + hit.entry.cwd.length * 2 + hit.line.length * 2;
    for (const line of hit.before) bytes += line.length * 2;
    for (const line of hit.after) bytes += line.length * 2;
  }
  return bytes;
}

export function createTerminalSearch(options: {
  directory: Pick<TerminalDirectory, "list">;
  /** The terminal's screen and history, oldest line first; null when unreadable. */
  /** `signal` aborts when the text is no longer wanted: past the deadline, or the terminal ended. */
  capture(ref: { workspaceId: string; tabId: string }, lines: number, signal: AbortSignal): Promise<string[] | null>;
  now?: () => number;
  /** The index's byte cap; defaults to 64 MiB. */
  indexMaxBytes?: number;
}) {
  const now = options.now ?? Date.now;
  const index = new TerminalSearchIndex({
    capture: (entry, signal) => options.capture(entry.ref, SEARCH_LINES_PER_TERMINAL, signal),
    now,
    ...(options.indexMaxBytes !== undefined ? { maxBytes: options.indexMaxBytes } : {}),
  });
  // Insertion order is age: the first snapshot is the oldest.
  const snapshots = new Map<string, SearchSnapshot>();
  let snapshotBytes = 0;
  const dropSnapshot = (id: string) => {
    const snapshot = snapshots.get(id);
    if (!snapshot) return;
    snapshotBytes -= snapshot.bytes;
    snapshots.delete(id);
  };
  const sweepSnapshots = () => {
    const at = now();
    for (const [id, snapshot] of [...snapshots]) if (snapshot.expiresAt <= at) dropSnapshot(id);
  };
  const keepSnapshot = (snapshot: SearchSnapshot): string | null => {
    // A result set too large to hold is not paged: the first page says it is partial.
    if (snapshot.bytes > MAX_SNAPSHOT_BYTES) return null;
    while (snapshots.size > 0 && (snapshots.size >= MAX_SNAPSHOTS || snapshotBytes + snapshot.bytes > MAX_SNAPSHOT_BYTES)) {
      dropSnapshot(snapshots.keys().next().value!);
    }
    const id = randomBytes(8).toString("hex");
    snapshots.set(id, snapshot);
    snapshotBytes += snapshot.bytes;
    return id;
  };
  const page = (snapshot: SearchSnapshot, id: string | null, offset: number, limit: number): TerminalSearchResult => {
    const hits = snapshot.hits.slice(offset, offset + limit);
    const next = offset + hits.length;
    const more = next < snapshot.hits.length;
    if (!more && id) dropSnapshot(id);
    return TerminalSearchResultSchema.parse({
      hits,
      nextCursor: more && id ? `${id}.${next}` : null,
      searchedTerminals: snapshot.searchedTerminals,
      partial: snapshot.partial || (more && !id),
      observedAt: new Date(now()).toISOString(),
    });
  };

  return {
    index,
    async search(input: TerminalSearchRequest): Promise<TerminalSearchResult> {
      const request = TerminalSearchRequestSchema.parse(input);
      sweepSnapshots();
      if (request.cursor) {
        const [id, offset] = request.cursor.split(".") as [string, string];
        const snapshot = snapshots.get(id);
        // An expired or foreign cursor ends the search, marked incomplete.
        if (!snapshot || snapshot.fingerprint !== fingerprint(request)) {
          return TerminalSearchResultSchema.parse({
            hits: [], nextCursor: null, searchedTerminals: 0, partial: true, observedAt: new Date(now()).toISOString(),
          });
        }
        return page(snapshot, id, Number(offset), request.limit);
      }
      const all = await options.directory.list();
      const live = all.filter((entry) => entry.status !== "exited");
      index.retain(new Set(live.map(searchIndexKey)));
      const since = request.since ? Date.parse(request.since) : undefined;
      const scope = live.filter((entry) => (since === undefined || Date.parse(entry.updatedAt) >= since)
        && (!request.agentsOnly || entry.agent !== undefined || AGENT_STATUSES.has(entry.status)));
      const { failedKeys } = await index.refresh(scope);
      // Not searched: not read in time, or read and then evicted past the byte cap.
      const unsearched = scope.filter((entry) => failedKeys.has(searchIndexKey(entry)) || !index.holds(entry)).length;
      const hits = index.search(request.q, scope, request.computer);
      const snapshot: SearchSnapshot = {
        fingerprint: fingerprint(request),
        hits,
        searchedTerminals: scope.length - unsearched,
        partial: unsearched > 0,
        bytes: hitBytes(hits),
        expiresAt: now() + SEARCH_SNAPSHOT_TTL_MS,
      };
      const id = hits.length > request.limit ? keepSnapshot(snapshot) : null;
      return page(snapshot, id, 0, request.limit);
    },
    close(): void {
      index.close();
      for (const id of [...snapshots.keys()]) dropSnapshot(id);
    },
  };
}
export type TerminalSearch = ReturnType<typeof createTerminalSearch>;
