// One computer's terminal search (spec 2772 C2): the directory says which
// terminals exist, the index holds their recent text. A search's first page
// fixes its result set; later pages read that set, so output arriving between
// pages cannot repeat or skip hits. A terminal that exits or is deleted leaves
// the index and every result set at once, so no page shows its output again.
import { randomBytes } from "node:crypto";
import {
  TerminalComputerSlugSchema,
  TerminalSearchCursorSchema,
  TerminalSearchResultSchema,
  type TerminalDirectoryEntry,
  type TerminalSearchHit,
  type TerminalSearchResult,
} from "@matrix-os/contracts/terminal-search";
import { z } from "zod/v4";
import { SEARCH_LINES_PER_TERMINAL, TerminalSearchIndex, searchIndexKey } from "./search-index.js";
import type { TerminalDirectory } from "./terminal-directory.js";
import type { EndedTerminalTab } from "./workspace-store.js";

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
  /**
   * Each hit with its terminal's index key. A hit whose terminal ended is
   * null: its place stays, so cursors into the list still point where they did.
   */
  rows: Array<{ hit: TerminalSearchHit; terminalKey: string } | null>;
  searchedTerminals: number;
  partial: boolean;
  bytes: number;
  expiresAt: number;
}

function fingerprint(request: TerminalSearchRequest): string {
  return JSON.stringify([request.q, request.since ?? null, request.agentsOnly ?? false, request.computer ?? null]);
}

function hitBytes(hit: TerminalSearchHit): number {
  let bytes = 1_024 + hit.entry.name.length * 2 + hit.entry.cwd.length * 2 + hit.line.length * 2;
  for (const line of hit.before) bytes += line.length * 2;
  for (const line of hit.after) bytes += line.length * 2;
  return bytes;
}

export function createTerminalSearch(options: {
  directory: Pick<TerminalDirectory, "listIncarnated">;
  /** Says when a tab exits or is deleted (the workspace store), so its text is purged then. */
  ends?: { onTabEnded(listener: (tab: EndedTerminalTab) => void): void };
  /** The terminal's screen and history, oldest line first; null when unreadable. */
  /** `signal` aborts when the text is no longer wanted: past the deadline, or the terminal ended. */
  capture(ref: { workspaceId: string; tabId: string }, lines: number, signal: AbortSignal): Promise<string[] | null>;
  now?: () => number;
  /** The index's byte cap; defaults to 64 MiB. */
  indexMaxBytes?: number;
}) {
  const now = options.now ?? Date.now;
  // Each listed entry's incarnation, for as long as a search holds the entry.
  const incarnations = new WeakMap<TerminalDirectoryEntry, string>();
  const index = new TerminalSearchIndex({
    capture: (entry, signal) => options.capture(entry.ref, SEARCH_LINES_PER_TERMINAL, signal),
    incarnation: (entry) => incarnations.get(entry) ?? "",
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
    const hits: TerminalSearchHit[] = [];
    let next = offset;
    // Ended terminals' places are passed over, so a page still fills to its limit.
    for (; next < snapshot.rows.length && hits.length < limit; next += 1) {
      const row = snapshot.rows[next];
      if (row) hits.push(row.hit);
    }
    const more = snapshot.rows.some((row, at) => at >= next && row !== null);
    if (!more && id) dropSnapshot(id);
    return TerminalSearchResultSchema.parse({
      hits,
      nextCursor: more && id ? `${id}.${next}` : null,
      searchedTerminals: snapshot.searchedTerminals,
      partial: snapshot.partial || (more && !id),
      observedAt: new Date(now()).toISOString(),
    });
  };
  /** A tab exited or was deleted: its text and its hits in every result set go now, not at the next search. */
  const tabEnded = (tab: EndedTerminalTab): void => {
    const terminalKey = searchIndexKey({ ref: tab }, tab.incarnation);
    index.end(terminalKey);
    for (const snapshot of snapshots.values()) {
      snapshot.rows.forEach((row, at) => {
        if (row?.terminalKey !== terminalKey) return;
        const bytes = hitBytes(row.hit);
        snapshot.bytes -= bytes;
        snapshotBytes -= bytes;
        snapshot.rows[at] = null;
      });
    }
  };
  options.ends?.onTabEnded(tabEnded);

  return {
    index,
    tabEnded,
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
      // A terminal that ends from here on is left out, even if the directory read it as running.
      const began = index.generation;
      const listed = await options.directory.listIncarnated();
      for (const { entry, incarnation } of listed) incarnations.set(entry, incarnation);
      const current = (entry: TerminalDirectoryEntry) => !index.endedSince(index.keyOf(entry), began);
      const live = listed.map(({ entry }) => entry).filter((entry) => entry.status !== "exited" && current(entry));
      // Also purges a replaced tab's text: its key carries the old incarnation.
      index.retain(new Set(live.map((entry) => index.keyOf(entry))));
      const since = request.since ? Date.parse(request.since) : undefined;
      const candidates = live.filter((entry) => !request.agentsOnly || entry.agent !== undefined || AGENT_STATUSES.has(entry.status));
      const { failedKeys } = await index.refresh(candidates, began);
      const refreshed = candidates.filter(current);
      const scope = refreshed.filter((entry) => since === undefined
        || Math.max(Date.parse(entry.updatedAt), Date.parse(entry.statusAt), index.outputObservedAt(entry)) >= since);
      // An unread terminal might have printed recently even if its metadata is old.
      const unread = (entry: TerminalDirectoryEntry) => failedKeys.has(index.keyOf(entry)) || !index.holds(entry);
      const unsearched = scope.filter(unread).length;
      const keys = new Map(scope.map((entry) => [searchIndexKey(entry), index.keyOf(entry)]));
      const rows = index.search(request.q, scope, request.computer)
        .map((hit) => ({ hit, terminalKey: keys.get(searchIndexKey(hit.entry))! }));
      const snapshot: SearchSnapshot = {
        fingerprint: fingerprint(request),
        rows,
        searchedTerminals: scope.length - unsearched,
        // More ends than the index remembers happened meanwhile: terminals were left out unread.
        partial: refreshed.some(unread) || !index.knowsEndsSince(began),
        bytes: rows.reduce((sum, row) => sum + hitBytes(row.hit), 0),
        expiresAt: now() + SEARCH_SNAPSHOT_TTL_MS,
      };
      const id = rows.length > request.limit ? keepSnapshot(snapshot) : null;
      return page(snapshot, id, 0, request.limit);
    },
    close(): void {
      index.close();
      for (const id of [...snapshots.keys()]) dropSnapshot(id);
    },
  };
}
export type TerminalSearch = ReturnType<typeof createTerminalSearch>;
