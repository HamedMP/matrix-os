// ⌘P "Find terminal" in the Web Desktop / Web Canvas Terminal (spec 2772 C2).
// Opens only while focus is inside the Terminal app and only when the gateway
// answers `/api/terminal/engine` (studio_v2_terminals on). Picking a result
// asks the Terminal app to open it through the address-open path.
import { useEffect, useMemo, useState, type ReactElement, type RefObject } from "react";
import { TerminalSearchResultSchema } from "@matrix-os/contracts/terminal-search";
import { QuickTerminalSearch, type QuickTerminalSearchOpen, type SearchComputer } from "@matrix-os/ui/terminal-search";
import { getGatewayUrl } from "@/lib/gateway";
import { LOCAL_COMPUTER_SLUG, TERMINAL_ADDRESS_OPEN_EVENT, type TerminalAddressOpenDetail } from "./terminal-address-links";
import { terminalRefKey } from "./terminal-session-id";

const REQUEST_TIMEOUT_MS = 10_000;

/** swarm-stub: one computer until WS-3's computer store and WS-2's client.computer(slot) land. */
function localComputer(): SearchComputer {
  return {
    slug: LOCAL_COMPUTER_SLUG,
    label: "This computer",
    async search(query, signal) {
      const response = await fetch(`${getGatewayUrl()}/api/terminal/search?q=${encodeURIComponent(query)}&limit=50`, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      if (!response.ok) throw new Error("terminal search unavailable");
      return TerminalSearchResultSchema.parse(await response.json());
    },
  };
}

function useSearchAvailable(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${getGatewayUrl()}/api/terminal/engine`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) })
      .then((response) => { if (!controller.signal.aborted) setAvailable(response.ok); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) console.warn("[terminal] quick search unavailable", error instanceof Error ? error.name : "unknown_error");
      });
    return () => controller.abort();
  }, []);
  return available;
}

export function TerminalQuickSearch({ containerRef }: { containerRef: RefObject<HTMLElement | null> }): ReactElement | null {
  const available = useSearchAvailable();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // A new computer list per attempt makes Retry search again.
  const computers = useMemo(() => (attempt >= 0 ? [localComputer()] : []), [attempt]);

  useEffect(() => {
    if (!available) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== "p") return;
      const container = containerRef.current;
      if (!container || !(event.target instanceof Node) || !container.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [available, containerRef]);

  if (!open) return null;
  const onOpen = ({ hit }: QuickTerminalSearchOpen) => {
    setOpen(false);
    const detail: TerminalAddressOpenDetail = { sessionId: terminalRefKey(hit.entry.ref), entry: hit.entry };
    window.dispatchEvent(new CustomEvent<TerminalAddressOpenDetail>(TERMINAL_ADDRESS_OPEN_EVENT, { detail }));
  };
  return (
    <div className="absolute inset-0 flex items-start justify-center pt-16" style={{ background: "rgba(0,0,0,0.35)", zIndex: 30 }}>
      <QuickTerminalSearch
        computers={computers}
        onOpen={onOpen}
        onClose={() => setOpen(false)}
        onRetry={() => setAttempt((current) => current + 1)}
      />
    </div>
  );
}
