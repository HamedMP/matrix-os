// Terminal addresses in Web Desktop / Web Canvas terminals (spec 2772 C1, S1–S3).
// Addresses in output become attach-only links to this computer's terminals.
// The directory route is gated by `studio_v2_terminals`; with the flag off it
// answers 503, the cache stays empty and no link is ever drawn.
import { useEffect, useRef, type RefObject } from "react";
import {
  parseTerminalAddress,
  TERMINAL_DIRECTORY_MAX_ENTRIES,
  TERMINAL_DIRECTORY_PAGE_MAX,
  TerminalDirectoryPageSchema,
  type TerminalDirectoryEntry,
} from "@matrix-os/contracts/terminal-search";
import { createTerminalAddressLinkProvider, type AddressLinkBuffer } from "@matrix-os/ui/terminal-search";
import { getGatewayUrl } from "@/lib/gateway";
import { terminalRefKey } from "./terminal-session-id";

/**
 * swarm-stub: ComputerDirectory slug for this computer from WS-3. Until the
 * Studio computer store lands, the computer serving this shell is `main`.
 */
export const LOCAL_COMPUTER_SLUG = "main";
/**
 * Address events bubble from the clicked or hovered terminal, so only the
 * Terminal app whose window holds that terminal handles them.
 */
export const TERMINAL_ADDRESS_OPEN_EVENT = "matrix:terminal-address-open";
export const TERMINAL_ADDRESS_HOVER_EVENT = "matrix:terminal-address-hover";
export const TERMINAL_ADDRESS_LEAVE_EVENT = "matrix:terminal-address-leave";
const DIRECTORY_TTL_MS = 5_000;
/** Enough pages for the runtime's whole directory. */
const MAX_DIRECTORY_PAGES = Math.ceil(TERMINAL_DIRECTORY_MAX_ENTRIES / TERMINAL_DIRECTORY_PAGE_MAX);
const REQUEST_TIMEOUT_MS = 10_000;

export interface TerminalAddressOpenDetail {
  sessionId: string;
  entry: TerminalDirectoryEntry;
  /** ⌘Enter in ⌘P: open beside the focused pane instead of in a new tab. */
  split?: boolean;
  /** ⌘⇧F: scroll the terminal to the line with this text once it shows. */
  revealLine?: string;
}

export interface TerminalAddressHoverDetail {
  address: string;
  entry: TerminalDirectoryEntry;
  clientX: number;
  clientY: number;
}

/**
 * This computer's directory, keyed by `<space>/<n>`. Refreshed at most every
 * 5 s per page it took, so a large directory stays inside the route's rate limit.
 */
export function createShellTerminalDirectory(request: (path: string) => Promise<Response> = (path) =>
  fetch(`${getGatewayUrl()}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })) {
  let entries = new Map<string, TerminalDirectoryEntry>();
  let loadedAt = 0;
  let ttl = DIRECTORY_TTL_MS;
  let loading: Promise<void> | null = null;

  async function load(): Promise<void> {
    const next = new Map<string, TerminalDirectoryEntry>();
    let cursor: string | null = null;
    for (let page = 0; page < MAX_DIRECTORY_PAGES; page += 1) {
      ttl = DIRECTORY_TTL_MS * (page + 1);
      const response = await request(`/api/terminal/directory?limit=${TERMINAL_DIRECTORY_PAGE_MAX}${cursor ? `&cursor=${cursor}` : ""}`);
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
      if (Date.now() - loadedAt > ttl && !loading) {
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

/** Dispatches from the element under the pointer (inside the terminal), else from the terminal itself. */
function dispatchFrom<T>(origin: EventTarget | null | undefined, fallback: Element | undefined, name: string, detail: T): void {
  const target = origin instanceof Node && origin.isConnected ? origin : fallback;
  target?.dispatchEvent(new CustomEvent<T>(name, { detail, bubbles: true }));
}

/** Registers address links on one xterm. Activating a link only asks the Terminal app to open it. */
export function registerTerminalAddressLinks(xterm: AddressLinkBuffer & {
  element?: HTMLElement;
  registerLinkProvider(provider: ReturnType<typeof createTerminalAddressLinkProvider<TerminalDirectoryEntry>>): { dispose(): void };
}, directory = sharedDirectory): { dispose(): void } {
  return xterm.registerLinkProvider(createTerminalAddressLinkProvider<TerminalDirectoryEntry>(xterm, {
    resolve: (address) => directory.resolve(address),
    attach: (entry, _address, event) => {
      const detail: TerminalAddressOpenDetail = { sessionId: terminalRefKey(entry.ref), entry };
      dispatchFrom(event.target, xterm.element, TERMINAL_ADDRESS_OPEN_EVENT, detail);
    },
    hover: (entry, address, event) => {
      const detail: TerminalAddressHoverDetail = { address, entry, clientX: event.clientX, clientY: event.clientY };
      dispatchFrom(event.target, xterm.element, TERMINAL_ADDRESS_HOVER_EVENT, detail);
    },
    leave: (entry, address, event) => {
      dispatchFrom(event.target, xterm.element, TERMINAL_ADDRESS_LEAVE_EVENT, { address, entry });
    },
  }));
}

/** Calls `listener` with each `name` event that bubbles up to `containerRef`'s element. */
export function useTerminalAddressEvent<T>(containerRef: RefObject<HTMLElement | null>, name: string, listener: (detail: T) => void): void {
  const latest = useRef(listener);
  useEffect(() => { latest.current = listener; });
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<T>).detail;
      if (!detail) return;
      // The innermost Terminal app owns the terminal; no outer one sees the event.
      event.stopPropagation();
      latest.current(detail);
    };
    container.addEventListener(name, handle);
    return () => container.removeEventListener(name, handle);
  }, [containerRef, name]);
}

/** The Terminal app's side: focus the pane showing that terminal, or open a tab attached to it. */
export function useTerminalAddressOpen(containerRef: RefObject<HTMLElement | null>, open: (detail: TerminalAddressOpenDetail) => void): void {
  useTerminalAddressEvent<TerminalAddressOpenDetail>(containerRef, TERMINAL_ADDRESS_OPEN_EVENT, (detail) => {
    if (typeof detail.sessionId === "string") open(detail);
  });
}
