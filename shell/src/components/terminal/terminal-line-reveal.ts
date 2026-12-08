// "↵ open at line" for ⌘⇧F results (spec 2772 S4): after a result opens its
// terminal, scroll that terminal to the matching line once its text arrives.
// The search index numbers lines in its own capture, which differs from the
// browser's scrollback, so the line is found by its text, newest first.

const REVEAL_EVENT = "matrix:terminal-line-reveal";
const MAX_PENDING = 16;
const PENDING_TTL_MS = 15_000;
const ATTEMPT_INTERVAL_MS = 250;
const MAX_ROWS_SCANNED = 5_000;
/** A prefix, so a long line that wrapped is still found on its first row. */
const NEEDLE_CHARS = 40;

const pending = new Map<string, { needle: string; at: number }>();

export interface LineRevealTerminal {
  rows: number;
  buffer: { active: { length: number; getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined } };
  scrollToLine(line: number): void;
}

export interface WatchedLineRevealTerminal extends LineRevealTerminal {
  onWriteParsed(listener: () => void): { dispose(): void };
  loadAddon(addon: { activate(terminal: unknown): void; dispose(): void }): void;
}

/** Asks the terminal showing `sessionId` to scroll to the line with `text`. */
export function requestTerminalLineReveal(sessionId: string, text: string, now = Date.now()): void {
  const needle = text.trim().slice(0, NEEDLE_CHARS);
  if (!needle) return;
  pending.delete(sessionId);
  pending.set(sessionId, { needle, at: now });
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value!);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: { sessionId } }));
}

/** Scrolls to the newest row with the pending text; true when found (the request is then done). */
export function revealPendingTerminalLine(sessionId: string, terminal: LineRevealTerminal, now = Date.now()): boolean {
  const request = pending.get(sessionId);
  if (!request) return false;
  if (now - request.at > PENDING_TTL_MS) { pending.delete(sessionId); return false; }
  const buffer = terminal.buffer.active;
  const lowest = Math.max(0, buffer.length - MAX_ROWS_SCANNED);
  for (let row = buffer.length - 1; row >= lowest; row -= 1) {
    // react-doctor-disable-next-line react-doctor/js-set-map-lookups -- substring test on one row's text, not an array lookup.
    if (!buffer.getLine(row)?.translateToString(true).includes(request.needle)) continue;
    terminal.scrollToLine(Math.max(0, row - Math.floor(terminal.rows / 2)));
    pending.delete(sessionId);
    return true;
  }
  return false;
}

/** Tries a pending reveal on request and as text arrives, at most every 250 ms, for the xterm's life. */
export function watchTerminalLineReveal(terminal: WatchedLineRevealTerminal, getSessionId: () => string | null): void {
  let last = 0;
  const attempt = (force: boolean) => {
    const sessionId = getSessionId();
    if (!sessionId || !pending.has(sessionId)) return;
    const now = Date.now();
    if (!force && now - last < ATTEMPT_INTERVAL_MS) return;
    last = now;
    revealPendingTerminalLine(sessionId, terminal, now);
  };
  const writes = terminal.onWriteParsed(() => attempt(false));
  const onRequest = (event: Event) => {
    if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId === getSessionId()) attempt(true);
  };
  window.addEventListener(REVEAL_EVENT, onRequest);
  terminal.loadAddon({
    activate: () => undefined,
    dispose: () => {
      writes.dispose();
      window.removeEventListener(REVEAL_EVENT, onRequest);
    },
  });
}
