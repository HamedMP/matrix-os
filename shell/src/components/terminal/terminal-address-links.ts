// Terminal addresses in Web Desktop / Web Canvas terminals (spec 2772 C1, S1–S3).
// Addresses in output become attach-only links to this computer's terminals.
// The directory route is gated by `studio_v2_terminals`; with the flag off it
// answers 503, the cache stays empty and no link is ever drawn.
import { useEffect, useRef } from "react";
import {
  parseTerminalAddress,
  TerminalDirectoryPageSchema,
  type TerminalDirectoryEntry,
} from "@matrix-os/contracts/terminal-search";
import { createTerminalAddressLinkProvider } from "@matrix-os/ui/terminal-search";
import { getGatewayUrl } from "@/lib/gateway";
import { terminalRefKey } from "./terminal-session-id";

/**
 * swarm-stub: ComputerDirectory slug for this computer from WS-3. Until the
 * Studio computer store lands, the computer serving this shell is `main`.
 */
export const LOCAL_COMPUTER_SLUG = "main";
export const TERMINAL_ADDRESS_OPEN_EVENT = "matrix:terminal-address-open";
const DIRECTORY_TTL_MS = 5_000;
const MAX_DIRECTORY_PAGES = 5;
const REQUEST_TIMEOUT_MS = 10_000;

export interface TerminalAddressOpenDetail {
  sessionId: string;
  entry: TerminalDirectoryEntry;
}

/** This computer's directory, keyed by `<space>/<n>`; refreshed at most every 5 s. */
export function createShellTerminalDirectory(request: (path: string) => Promise<Response> = (path) =>
  fetch(`${getGatewayUrl()}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })) {
  let entries = new Map<string, TerminalDirectoryEntry>();
  let loadedAt = 0;
  let loading: Promise<void> | null = null;

  async function load(): Promise<void> {
    const next = new Map<string, TerminalDirectoryEntry>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_DIRECTORY_PAGES; page += 1) {
      const response = await request(`/api/terminal/directory?limit=200${cursor ? `&cursor=${cursor}` : ""}`);
      // Flag off, owner-only or runtime down: no links, never an error in the terminal.
      if (!response.ok) { entries = new Map(); return; }
      const parsed = TerminalDirectoryPageSchema.safeParse(await response.json());
      if (!parsed.success) { entries = new Map(); return; }
      for (const entry of parsed.data.entries) next.set(entry.localAddress, entry);
      cursor = parsed.data.nextCursor;
      if (!cursor) break;
    }
    entries = next;
  }

  return {
    /** Synchronous lookup for the link provider; starts a refresh when stale. */
    resolve(address: string): TerminalDirectoryEntry | undefined {
      if (Date.now() - loadedAt > DIRECTORY_TTL_MS && !loading) {
        loadedAt = Date.now();
        loading = load().catch((error: unknown) => {
          console.warn("[terminal] address directory unavailable", error instanceof Error ? error.name : "unknown_error");
        }).finally(() => { loading = null; });
      }
      const parsed = parseTerminalAddress(address);
      if (!parsed || parsed.computer !== LOCAL_COMPUTER_SLUG) return undefined;
      return entries.get(`${parsed.space}/${parsed.number}`);
    },
    refresh(): Promise<void> {
      loadedAt = Date.now();
      return load();
    },
  };
}

const sharedDirectory = createShellTerminalDirectory();

/** Registers address links on one xterm. Activating a link only asks the Terminal app to open it. */
export function registerTerminalAddressLinks(xterm: {
  registerLinkProvider(provider: ReturnType<typeof createTerminalAddressLinkProvider<TerminalDirectoryEntry>>): { dispose(): void };
  buffer: { active: { getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined } };
}, directory = sharedDirectory): { dispose(): void } {
  return xterm.registerLinkProvider(createTerminalAddressLinkProvider<TerminalDirectoryEntry>(xterm, {
    resolve: (address) => directory.resolve(address),
    attach: (entry) => {
      const detail: TerminalAddressOpenDetail = { sessionId: terminalRefKey(entry.ref), entry };
      window.dispatchEvent(new CustomEvent<TerminalAddressOpenDetail>(TERMINAL_ADDRESS_OPEN_EVENT, { detail }));
    },
  }));
}

/** The Terminal app's side: focus the tab showing that terminal, or open one attached to it. */
export function useTerminalAddressOpen(open: (detail: TerminalAddressOpenDetail) => void): void {
  const latest = useRef(open);
  useEffect(() => { latest.current = open; });
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<TerminalAddressOpenDetail>).detail;
      if (detail && typeof detail.sessionId === "string") latest.current(detail);
    };
    window.addEventListener(TERMINAL_ADDRESS_OPEN_EVENT, listener);
    return () => window.removeEventListener(TERMINAL_ADDRESS_OPEN_EVENT, listener);
  }, []);
}
