// Search over terminal text on this computer (spec 2772 S2, C2). The index
// lives in memory only and is bounded: the last 2,000 lines per terminal, 512
// characters per line, 64 MiB in all, least recently used terminal first out.
// Text is read lazily from each terminal's screen and kept 5 s. Queries are
// literal, case-insensitive substrings: there is no pattern language.
import {
  TerminalSearchHitSchema,
  type TerminalDirectoryEntry,
  type TerminalSearchHit,
} from "@matrix-os/contracts/terminal-search";

export const SEARCH_LINES_PER_TERMINAL = 2_000;
export const SEARCH_LINE_CHARS = 512;
export const SEARCH_INDEX_MAX_BYTES = 64 * 1024 * 1024;
const FRESH_MS = 5_000;
const CAPTURE_TIMEOUT_MS = 1_000;
/**
 * The whole refresh, inside the browser's 2 s per computer and the gateway's
 * 2.5 s: terminals not read by then count as failed and the search returns
 * what it has, marked partial. Their captures still land in the index later.
 */
export const SEARCH_REFRESH_DEADLINE_MS = 1_200;
const CAPTURE_CONCURRENCY = 4;
const CONTEXT_LINES = 3;
const MAX_HITS_SCANNED = 1_000;

interface IndexedTerminal {
  lines: string[];
  bytes: number;
  at: number;
}

export interface TerminalSearchIndexOptions {
  /** The terminal's text, oldest line first; null when it could not be read. */
  capture(entry: TerminalDirectoryEntry): Promise<string[] | null>;
  maxBytes?: number;
  now?: () => number;
  refreshDeadlineMs?: number;
}

export function searchIndexKey(entry: TerminalDirectoryEntry): string {
  return `${entry.ref.workspaceId}:${entry.ref.tabId}`;
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("capture timed out")), ms); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export class TerminalSearchIndex {
  /** Insertion order is recency: the first entry is the least recently used. */
  private readonly terminals = new Map<string, IndexedTerminal>();
  private bytes = 0;
  private readonly maxBytes: number;
  private readonly now: () => number;
  private readonly refreshDeadlineMs: number;

  constructor(private readonly options: TerminalSearchIndexOptions) {
    this.maxBytes = options.maxBytes ?? SEARCH_INDEX_MAX_BYTES;
    this.now = options.now ?? Date.now;
    this.refreshDeadlineMs = options.refreshDeadlineMs ?? SEARCH_REFRESH_DEADLINE_MS;
  }

  get size(): { terminals: number; bytes: number } {
    return { terminals: this.terminals.size, bytes: this.bytes };
  }

  /** Stores a terminal's text, trimmed to the caps, and evicts past the byte cap. */
  put(terminalKey: string, text: readonly string[]): void {
    this.drop(terminalKey);
    const lines = text.slice(-SEARCH_LINES_PER_TERMINAL).map((line) => line.slice(0, SEARCH_LINE_CHARS));
    const bytes = lines.reduce((sum, line) => sum + line.length * 2, 0);
    this.terminals.set(terminalKey, { lines, bytes, at: this.now() });
    this.bytes += bytes;
    while (this.bytes > this.maxBytes && this.terminals.size > 1) {
      const oldest = this.terminals.keys().next().value;
      if (oldest === undefined || oldest === terminalKey) break;
      this.drop(oldest);
    }
  }

  /** Whether the terminal's text is in the index (read and not evicted). */
  holds(entry: TerminalDirectoryEntry): boolean {
    return this.terminals.has(searchIndexKey(entry));
  }

  drop(terminalKey: string): void {
    const existing = this.terminals.get(terminalKey);
    if (!existing) return;
    this.bytes -= existing.bytes;
    this.terminals.delete(terminalKey);
  }

  /** Forgets every terminal not in `live` (ended terminals are purged). */
  retain(live: ReadonlySet<string>): void {
    for (const terminalKey of [...this.terminals.keys()]) if (!live.has(terminalKey)) this.drop(terminalKey);
  }

  /**
   * Reads stale terminals' text until the refresh deadline. Returns how many
   * could not be read, and which: failed, unreadable (null) or not reached in time.
   */
  async refresh(entries: readonly TerminalDirectoryEntry[]): Promise<{ failed: number; failedKeys: ReadonlySet<string> }> {
    const stale = entries.filter((entry) => {
      const indexed = this.terminals.get(searchIndexKey(entry));
      return !indexed || this.now() - indexed.at > FRESH_MS;
    });
    if (stale.length === 0) return { failed: 0, failedKeys: new Set() };
    const readKeys = new Set<string>();
    let next = 0;
    let expired = false;
    const worker = async () => {
      while (next < stale.length && !expired) {
        const entry = stale[next++]!;
        try {
          const lines = await withTimeout(this.options.capture(entry), CAPTURE_TIMEOUT_MS);
          if (lines) {
            this.put(searchIndexKey(entry), lines);
            if (!expired) readKeys.add(searchIndexKey(entry));
          }
        } catch (error: unknown) {
          console.warn("[terminal-runtime] search capture failed", error instanceof Error ? error.name : "unknown_error");
        }
      }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => { timer = setTimeout(resolve, this.refreshDeadlineMs); });
    await Promise.race([Promise.all(Array.from({ length: Math.min(CAPTURE_CONCURRENCY, stale.length) }, worker)), deadline]);
    clearTimeout(timer);
    expired = true;
    const failedKeys = new Set(stale.map(searchIndexKey).filter((terminalKey) => !readKeys.has(terminalKey)));
    return { failed: failedKeys.size, failedKeys };
  }

  /**
   * Literal, case-insensitive matches, newest terminal activity first, one hit
   * per line. A terminal whose name, space or address matches shows even with
   * no text (empty, unreadable or evicted). `computer` is this computer's
   * slug, so a full address `<computer>:<space>/<n>` matches too.
   */
  search(query: string, entries: readonly TerminalDirectoryEntry[], computer?: string): TerminalSearchHit[] {
    const needle = query.toLowerCase();
    const hits: TerminalSearchHit[] = [];
    const ordered = [...entries].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    for (const entry of ordered) {
      const indexed = this.terminals.get(searchIndexKey(entry));
      if (indexed) {
        // Touch: a terminal searched is recently used.
        this.terminals.delete(searchIndexKey(entry));
        this.terminals.set(searchIndexKey(entry), indexed);
      }
      const lines = indexed?.lines ?? [];
      const matchedName = entry.name.toLowerCase().includes(needle)
        || entry.localAddress.includes(needle)
        || (computer !== undefined && `${computer}:${entry.localAddress}`.includes(needle));
      let found = false;
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        if (hits.length >= MAX_HITS_SCANNED) return hits;
        const line = lines[index]!;
        if (!line.toLowerCase().includes(needle)) continue;
        found = true;
        const hit = TerminalSearchHitSchema.safeParse({
          entry,
          lineNumber: index + 1,
          line,
          before: lines.slice(Math.max(0, index - CONTEXT_LINES), index),
          after: lines.slice(index + 1, index + 1 + CONTEXT_LINES),
        });
        if (hit.success) hits.push(hit.data);
      }
      // A terminal found by name or address with no text match still shows, at its last line.
      if (!found && matchedName) {
        if (hits.length >= MAX_HITS_SCANNED) return hits;
        const last = Math.max(0, lines.length - 1);
        const hit = TerminalSearchHitSchema.safeParse({
          entry, lineNumber: last + 1, line: lines[last] ?? "",
          before: lines.slice(Math.max(0, last - CONTEXT_LINES), last), after: [],
        });
        if (hit.success) hits.push(hit.data);
      }
    }
    return hits;
  }
}
