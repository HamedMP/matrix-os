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
/** Terminals kept at once, however little text each holds. */
export const SEARCH_INDEX_MAX_TERMINALS = 1_024;
/** What a row costs beyond its characters: the string's header and its slot in the list. */
export const SEARCH_ROW_OVERHEAD_BYTES = 24;
/** What a terminal costs beyond its rows: its key, its record and its place in the map. */
export const SEARCH_TERMINAL_OVERHEAD_BYTES = 256;
const FRESH_MS = 5_000;
const CAPTURE_TIMEOUT_MS = 1_000;
/**
 * The whole refresh, inside the browser's 2 s per computer and the gateway's
 * 2.5 s: terminals not read by then count as failed and the search returns
 * what it has, marked partial. Their captures are cancelled and what they
 * return late is discarded.
 */
export const SEARCH_REFRESH_DEADLINE_MS = 1_200;
/** Captures running at once on this computer, across every search in flight. */
export const SEARCH_CAPTURE_CONCURRENCY = 4;
const CONTEXT_LINES = 3;
const MAX_HITS_SCANNED = 1_000;

interface IndexedTerminal {
  lines: string[];
  bytes: number;
  at: number;
  outputObservedAt: number;
}

/** One read of a terminal's text, from its start until the engine answers. */
interface RunningCapture {
  /** Aborted at the capture's timeout, its search's deadline, or when its terminal is purged. */
  controller: AbortController;
  /** True once the text is stored; false when cancelled, failed or unreadable. Never rejects. */
  outcome: Promise<boolean>;
}

export interface TerminalSearchIndexOptions {
  /**
   * The terminal's text, oldest line first; null when it could not be read.
   * `signal` aborts when the result is no longer wanted.
   */
  capture(entry: TerminalDirectoryEntry, signal: AbortSignal): Promise<string[] | null>;
  /**
   * The tab's incarnation. Text is kept per incarnation, so a replacement tab
   * with the same ids never reads its predecessor's. Must answer the same for
   * the same entry object every time. Without it, a ref has one incarnation.
   */
  incarnation?(entry: TerminalDirectoryEntry): string;
  maxBytes?: number;
  maxTerminals?: number;
  now?: () => number;
  refreshDeadlineMs?: number;
}

/** Ends remembered for searches still in flight; a search older than the oldest one trusts no terminal. */
export const SEARCH_ENDS_REMEMBERED = 1_024;

export function searchIndexKey(terminal: { ref: { workspaceId: string; tabId: string } }, incarnation = ""): string {
  return `${terminal.ref.workspaceId}:${terminal.ref.tabId}:${incarnation}`;
}

/** The outcome, or false as soon as `signal` aborts. */
function outcomeUnless(outcome: Promise<boolean>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
    void outcome.then((stored) => {
      signal.removeEventListener("abort", onAbort);
      resolve(stored);
    });
  });
}

export class TerminalSearchIndex {
  /**
   * Insertion order is recency: the first entry is the least recently used.
   * Capped by bytes and by count; `put` evicts.
   */
  private readonly terminals = new Map<string, IndexedTerminal>();
  /**
   * Captures the engine has not answered yet, by terminal. Never more than
   * SEARCH_CAPTURE_CONCURRENCY: a cancelled capture keeps its place until the
   * engine answers, because the engine is still doing the work.
   */
  private readonly capturing = new Map<string, RunningCapture>();
  /** Refresh workers waiting for a capture slot: at most four per search in flight, gone at its deadline. */
  private readonly slotWaiters = new Set<() => void>();
  /**
   * The generation each recent end happened at, by terminal, oldest first. A
   * search that began before a terminal's end must not read it afterwards.
   * Capped at SEARCH_ENDS_REMEMBERED; `endsForgottenThrough` says what was dropped.
   */
  private readonly ends = new Map<string, number>();
  private endGeneration = 0;
  private endsForgottenThrough = 0;
  private bytes = 0;
  private closed = false;
  private readonly maxBytes: number;
  private readonly maxTerminals: number;
  private readonly now: () => number;
  private readonly refreshDeadlineMs: number;

  constructor(private readonly options: TerminalSearchIndexOptions) {
    this.maxBytes = options.maxBytes ?? SEARCH_INDEX_MAX_BYTES;
    this.maxTerminals = options.maxTerminals ?? SEARCH_INDEX_MAX_TERMINALS;
    this.now = options.now ?? Date.now;
    this.refreshDeadlineMs = options.refreshDeadlineMs ?? SEARCH_REFRESH_DEADLINE_MS;
  }

  get size(): { terminals: number; bytes: number } {
    return { terminals: this.terminals.size, bytes: this.bytes };
  }

  /** Stores a terminal's text, trimmed to the caps, and evicts past the byte and terminal caps. */
  put(terminalKey: string, text: readonly string[]): void {
    if (this.closed) return;
    const previous = this.terminals.get(terminalKey);
    this.forget(terminalKey);
    const lines = text.slice(-SEARCH_LINES_PER_TERMINAL).map((line) => line.slice(0, SEARCH_LINE_CHARS));
    const bytes = lines.reduce((sum, line) => sum + SEARCH_ROW_OVERHEAD_BYTES + line.length * 2, SEARCH_TERMINAL_OVERHEAD_BYTES);
    const at = this.now();
    const unchanged = previous && previous.lines.length === lines.length && lines.every((line, i) => line === previous.lines[i]);
    // The core supplies text without timestamps. The first nonempty screen is
    // newly observed. Later reads advance activity only when that screen changes.
    let outputObservedAt = previous?.outputObservedAt ?? 0;
    if (!unchanged && (previous || lines.some(Boolean))) outputObservedAt = at;
    this.terminals.set(terminalKey, { lines, bytes, at, outputObservedAt });
    this.bytes += bytes;
    while ((this.bytes > this.maxBytes || this.terminals.size > this.maxTerminals) && this.terminals.size > 1) {
      const oldest = this.terminals.keys().next().value;
      if (oldest === undefined || oldest === terminalKey) break;
      this.forget(oldest);
    }
  }

  /** The key this terminal's text is kept under: its ids and its incarnation. */
  keyOf(entry: TerminalDirectoryEntry): string {
    return searchIndexKey(entry, this.options.incarnation?.(entry));
  }

  /** Whether the terminal's text is in the index (read and not evicted). */
  holds(entry: TerminalDirectoryEntry): boolean {
    return this.terminals.has(this.keyOf(entry));
  }

  outputObservedAt(entry: TerminalDirectoryEntry): number {
    return this.terminals.get(this.keyOf(entry))?.outputObservedAt ?? 0;
  }

  /** Forgets a terminal's text and cancels a capture of it still running. */
  drop(terminalKey: string): void {
    this.capturing.get(terminalKey)?.controller.abort();
    this.forget(terminalKey);
  }

  /** Counts the ends so far. A search notes it before it lists terminals and passes it to `refresh`. */
  get generation(): number {
    return this.endGeneration;
  }

  /**
   * The terminal exited or was deleted: its text is forgotten, a capture of it
   * is cancelled, and searches already in flight do not read it again.
   */
  end(terminalKey: string): void {
    this.endGeneration += 1;
    this.ends.delete(terminalKey);
    this.ends.set(terminalKey, this.endGeneration);
    while (this.ends.size > SEARCH_ENDS_REMEMBERED) {
      const [oldest, generation] = this.ends.entries().next().value!;
      this.ends.delete(oldest);
      this.endsForgottenThrough = generation;
    }
    this.drop(terminalKey);
  }

  /** Whether the terminal ended after `generation`. True when that is too long ago to know. */
  endedSince(terminalKey: string, generation: number): boolean {
    return !this.knowsEndsSince(generation) || (this.ends.get(terminalKey) ?? 0) > generation;
  }

  /** Whether every end after `generation` is still remembered. */
  knowsEndsSince(generation: number): boolean {
    return generation >= this.endsForgottenThrough;
  }

  /** Forgets every terminal not in `live` (ended terminals are purged), and cancels their captures. */
  retain(live: ReadonlySet<string>): void {
    for (const terminalKey of [...this.terminals.keys()]) if (!live.has(terminalKey)) this.forget(terminalKey);
    for (const [terminalKey, capture] of this.capturing) if (!live.has(terminalKey)) capture.controller.abort();
  }

  /** Forgets everything, cancels every capture, and stores nothing from then on. */
  close(): void {
    this.closed = true;
    this.retain(new Set());
    this.ends.clear();
    this.wakeSlotWaiters();
  }

  /**
   * Reads stale terminals' text until the refresh deadline. Returns how many
   * could not be read, and which: failed, unreadable (null), not reached in
   * time, or ended since `began` (the `generation` when `entries` were listed).
   */
  async refresh(entries: readonly TerminalDirectoryEntry[], began = this.endGeneration): Promise<{ failed: number; failedKeys: ReadonlySet<string> }> {
    const stale = entries.filter((entry) => this.endedSince(this.keyOf(entry), began) || !this.fresh(this.keyOf(entry)));
    if (stale.length === 0) return { failed: 0, failedKeys: new Set() };
    const readKeys = new Set<string>();
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.refreshDeadlineMs);
    let next = 0;
    const worker = async () => {
      while (next < stale.length && !deadline.signal.aborted) {
        const entry = stale[next++]!;
        if (await this.read(entry, deadline.signal, began)) readKeys.add(this.keyOf(entry));
      }
    };
    try {
      // Every wait inside a worker ends at the deadline, so this does too.
      await Promise.all(Array.from({ length: Math.min(SEARCH_CAPTURE_CONCURRENCY, stale.length) }, worker));
    } finally {
      clearTimeout(timer);
      // Cancels this search's captures still running, and its workers' waits.
      deadline.abort();
    }
    const failedKeys = new Set(stale.map((entry) => this.keyOf(entry)).filter((terminalKey) => !readKeys.has(terminalKey)));
    return { failed: failedKeys.size, failedKeys };
  }

  private fresh(terminalKey: string): boolean {
    const indexed = this.terminals.get(terminalKey);
    return indexed !== undefined && this.now() - indexed.at <= FRESH_MS;
  }

  private forget(terminalKey: string): void {
    const existing = this.terminals.get(terminalKey);
    if (!existing) return;
    this.bytes -= existing.bytes;
    this.terminals.delete(terminalKey);
  }

  /** Whether the terminal's text is in the index when `wanted` aborts or the read ends. */
  private async read(entry: TerminalDirectoryEntry, wanted: AbortSignal, began: number): Promise<boolean> {
    const terminalKey = this.keyOf(entry);
    for (;;) {
      if (wanted.aborted || this.closed) return false;
      // It ended after this search listed it: whatever is there now is not this search's to read.
      if (this.endedSince(terminalKey, began)) return false;
      // Another search read it while this one waited for a slot.
      if (this.fresh(terminalKey)) return true;
      const running = this.capturing.get(terminalKey);
      // A cancelled capture the engine has not answered: no second read on top of it.
      if (running) return running.controller.signal.aborted ? false : outcomeUnless(running.outcome, wanted);
      if (this.capturing.size < SEARCH_CAPTURE_CONCURRENCY) return outcomeUnless(this.startCapture(entry, wanted).outcome, wanted);
      await this.slotFreed(wanted);
    }
  }

  private startCapture(entry: TerminalDirectoryEntry, wanted: AbortSignal): RunningCapture {
    const terminalKey = this.keyOf(entry);
    const started = this.endGeneration;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, CAPTURE_TIMEOUT_MS);
    wanted.addEventListener("abort", cancel, { once: true });
    const work = (async () => this.options.capture(entry, controller.signal))();
    const outcome = new Promise<boolean>((resolve) => {
      controller.signal.addEventListener("abort", () => resolve(false), { once: true });
      work.then((lines) => {
        // Late for its deadline, or its terminal ended meanwhile: the text is not kept.
        if (!lines || controller.signal.aborted || this.closed || this.endedSince(terminalKey, started)) return resolve(false);
        this.put(terminalKey, lines);
        resolve(true);
      }, (error: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("[terminal-runtime] search capture failed", error instanceof Error ? error.name : "unknown_error");
        }
        resolve(false);
      });
    });
    const capture: RunningCapture = { controller, outcome };
    this.capturing.set(terminalKey, capture);
    // The slot is free when the engine has answered, not when the search stopped waiting.
    const release = () => {
      clearTimeout(timer);
      wanted.removeEventListener("abort", cancel);
      if (this.capturing.get(terminalKey) === capture) this.capturing.delete(terminalKey);
      this.wakeSlotWaiters();
    };
    work.then(release, release);
    return capture;
  }

  /** Resolves when a capture slot may be free, or when `wanted` aborts. */
  private slotFreed(wanted: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const wake = () => {
        this.slotWaiters.delete(wake);
        wanted.removeEventListener("abort", wake);
        resolve();
      };
      this.slotWaiters.add(wake);
      wanted.addEventListener("abort", wake, { once: true });
    });
  }

  private wakeSlotWaiters(): void {
    for (const wake of [...this.slotWaiters]) wake();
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
      const terminalKey = this.keyOf(entry);
      const indexed = this.terminals.get(terminalKey);
      if (indexed) {
        // Touch: a terminal searched is recently used.
        this.terminals.delete(terminalKey);
        this.terminals.set(terminalKey, indexed);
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
