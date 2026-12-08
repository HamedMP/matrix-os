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
const CAPTURE_TIMEOUT_MS = 2_000;
const CAPTURE_CONCURRENCY = 4;
const CONTEXT_LINES = 3;
const MAX_HITS_SCANNED = 1_000;

interface IndexedTerminal {
  lines: string[];
  bytes: number;
  at: number;
}

export interface TerminalSearchIndexOptions {
  /** The terminal's text, oldest line first; null when it has none to read. */
  capture(entry: TerminalDirectoryEntry): Promise<string[] | null>;
  maxBytes?: number;
  now?: () => number;
}

function key(entry: TerminalDirectoryEntry): string {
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

  constructor(private readonly options: TerminalSearchIndexOptions) {
    this.maxBytes = options.maxBytes ?? SEARCH_INDEX_MAX_BYTES;
    this.now = options.now ?? Date.now;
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

  /** Reads stale terminals' text. Returns how many could not be read in time. */
  async refresh(entries: readonly TerminalDirectoryEntry[]): Promise<{ failed: number }> {
    const stale = entries.filter((entry) => {
      const indexed = this.terminals.get(key(entry));
      return !indexed || this.now() - indexed.at > FRESH_MS;
    });
    let failed = 0;
    let next = 0;
    const worker = async () => {
      while (next < stale.length) {
        const entry = stale[next++]!;
        try {
          const lines = await withTimeout(this.options.capture(entry), CAPTURE_TIMEOUT_MS);
          if (lines) this.put(key(entry), lines);
        } catch (error: unknown) {
          failed += 1;
          console.warn("[terminal-runtime] search capture failed", error instanceof Error ? error.name : "unknown_error");
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CAPTURE_CONCURRENCY, stale.length) }, worker));
    return { failed };
  }

  /** Literal, case-insensitive matches, newest terminal activity first, one hit per line. */
  search(query: string, entries: readonly TerminalDirectoryEntry[]): TerminalSearchHit[] {
    const needle = query.toLowerCase();
    const hits: TerminalSearchHit[] = [];
    const ordered = [...entries].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    for (const entry of ordered) {
      const indexed = this.terminals.get(key(entry));
      if (!indexed) continue;
      // Touch: a terminal searched is recently used.
      this.terminals.delete(key(entry));
      this.terminals.set(key(entry), indexed);
      const matchedName = entry.name.toLowerCase().includes(needle) || entry.localAddress.includes(needle);
      let found = false;
      for (let index = indexed.lines.length - 1; index >= 0; index -= 1) {
        if (hits.length >= MAX_HITS_SCANNED) return hits;
        const line = indexed.lines[index]!;
        if (!line.toLowerCase().includes(needle)) continue;
        found = true;
        const hit = TerminalSearchHitSchema.safeParse({
          entry,
          lineNumber: index + 1,
          line,
          before: indexed.lines.slice(Math.max(0, index - CONTEXT_LINES), index),
          after: indexed.lines.slice(index + 1, index + 1 + CONTEXT_LINES),
        });
        if (hit.success) hits.push(hit.data);
      }
      // A terminal found by name or address with no text match still shows, at its last line.
      if (!found && matchedName && indexed.lines.length > 0) {
        const last = indexed.lines.length - 1;
        const hit = TerminalSearchHitSchema.safeParse({
          entry, lineNumber: last + 1, line: indexed.lines[last]!,
          before: indexed.lines.slice(Math.max(0, last - CONTEXT_LINES), last), after: [],
        });
        if (hit.success) hits.push(hit.data);
      }
    }
    return hits;
  }
}
