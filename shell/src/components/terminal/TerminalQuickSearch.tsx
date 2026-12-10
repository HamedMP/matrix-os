// ⌘P "Find terminal" and ⌘⇧F "Search all terminal output" in the Web Desktop /
// Web Canvas Terminal (spec 2772 C2, C3).
// Opens only while focus is inside the Terminal app and only when the gateway
// answers `/api/terminal/engine` (studio_v2_terminals on). Picking a result
// asks the Terminal app to open it through the address-open path.
import { useCallback, useEffect, useMemo, useState, type ReactElement, type RefObject } from "react";
import { TerminalSearchResultSchema } from "@matrix-os/contracts/terminal-search";
import { createFanoutCache, QuickTerminalSearch, SearchAllPanel, type SearchComputer } from "@matrix-os/ui/terminal-search";
import { tabAgentStatus } from "@matrix-os/ui/terminal-agents";
import type { TerminalSearchHit } from "@matrix-os/contracts/terminal-search";
import { getGatewayUrl } from "@/lib/gateway";
import { useTerminalAgentEvents } from "@/stores/terminal-agent-events";
import { LOCAL_COMPUTER_SLUG, TERMINAL_ADDRESS_OPEN_EVENT, type TerminalAddressOpenDetail } from "./terminal-address-links";
import { terminalRefKey } from "./terminal-session-id";

const REQUEST_TIMEOUT_MS = 10_000;

/** swarm-stub: one computer until WS-3's computer store and WS-2's client.computer(slot) land. */
function localComputer(): SearchComputer {
  return {
    slug: LOCAL_COMPUTER_SLUG,
    label: "This computer",
    async search(query, signal, filters) {
      // `computer` lets the full address `main:<space>/<n>` match (spec 2772 API table).
      const params = new URLSearchParams({ q: query, limit: "50", computer: LOCAL_COMPUTER_SLUG });
      if (filters?.since) params.set("since", filters.since);
      if (filters?.agentsOnly) params.set("agentsOnly", "true");
      if (filters?.cursor) params.set("cursor", filters.cursor);
      const response = await fetch(`${getGatewayUrl()}/api/terminal/search?${params.toString()}`, {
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
  const [open, setOpen] = useState<"find" | "search-all" | null>(null);
  // Session-only: the last answer per computer, shown as "last seen" when one is offline (S5).
  const [cache] = useState(createFanoutCache);
  const [attempt, setAttempt] = useState(0);
  // A new computer list per attempt makes Retry search again.
  const computers = useMemo(() => (attempt >= 0 ? [localComputer()] : []), [attempt]);
  const liveTabs = useTerminalAgentEvents((state) => open === "find" && state.connected ? state.tabs : null);
  const liveStatusOf = useCallback((computer: string, ref: TerminalSearchHit["entry"]["ref"]) => {
    if (computer !== LOCAL_COMPUTER_SLUG) return null;
    const tab = liveTabs?.[terminalRefKey(ref)];
    return tab && (tab.agentFacts || tab.agentStatus) ? tabAgentStatus(tab, { nowMs: Date.now() }) : null;
  }, [liveTabs]);

  useEffect(() => {
    if (!available) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      const mode = key === "p" && !event.shiftKey ? "find" : key === "f" && event.shiftKey ? "search-all" : null;
      if (!mode) return;
      const container = containerRef.current;
      if (!container || !(event.target instanceof Node) || !container.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(mode);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [available, containerRef]);

  if (!open) return null;
  // ⌘Enter (split) and "open at line" travel with the request; only this Terminal app handles it.
  const onOpen = ({ hit, split, line }: { hit: TerminalSearchHit; split?: boolean; line?: number }) => {
    setOpen(null);
    const detail: TerminalAddressOpenDetail = {
      sessionId: terminalRefKey(hit.entry.ref),
      entry: hit.entry,
      ...(split ? { split: true } : {}),
      ...(line !== undefined && hit.line.trim() ? { revealLine: hit.line } : {}),
    };
    containerRef.current?.dispatchEvent(new CustomEvent<TerminalAddressOpenDetail>(TERMINAL_ADDRESS_OPEN_EVENT, { detail, bubbles: true }));
  };
  return (
    <div className="absolute inset-0 flex items-start justify-center pt-16" style={{ background: "rgba(0,0,0,0.35)", zIndex: 30 }}>
      {open === "find" ? (
        <QuickTerminalSearch
          computers={computers}
          liveStatusOf={liveStatusOf}
          onOpen={onOpen}
          onClose={() => setOpen(null)}
          onRetry={() => setAttempt((current) => current + 1)}
        />
      ) : (
        <SearchAllPanel
          computers={computers}
          cache={cache}
          onOpen={onOpen}
          onClose={() => setOpen(null)}
          onRetry={() => setAttempt((current) => current + 1)}
        />
      )}
    </div>
  );
}
