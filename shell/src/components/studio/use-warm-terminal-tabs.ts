"use client";

import { useMemo, useState, useSyncExternalStore } from "react";

/**
 * 6.5 Terminal speed: the last WARM_TERMINAL_TABS active Studio Terminal tabs stay attached so switching back is instant;
 * older ones suspend (cached screen, re-attach on show). While the page is hidden only the active tab may stay.
 */
export const WARM_TERMINAL_TABS = 3;

/** Most recent first; only open terminal tabs, at most WARM_TERMINAL_TABS. */
export function nextWarmHistory(history: readonly string[], activeId: string | null, terminalIds: readonly string[]): string[] {
  const open = new Set(terminalIds);
  const kept = history.filter((id) => open.has(id) && id !== activeId);
  const next = activeId && open.has(activeId) ? [activeId, ...kept] : kept;
  return next.slice(0, WARM_TERMINAL_TABS);
}

export function warmTerminalTabs(history: readonly string[], activeId: string | null, hidden: boolean): Set<string> {
  if (hidden) return new Set(activeId && history.includes(activeId) ? [activeId] : []);
  return new Set(history);
}

function subscribeVisibility(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}
const pageHidden = () => document.visibilityState === "hidden";

/** The Studio Terminal tabs that stay attached (warm) for this active tab and open terminal tabs. */
export function useWarmTerminalTabs(activeId: string | null, terminalIds: readonly string[]): Set<string> {
  const [history, setHistory] = useState<string[]>(() => nextWarmHistory([], activeId, terminalIds));
  const [seen, setSeen] = useState({ activeId, key: terminalIds.join("\n") });
  const key = terminalIds.join("\n");
  if (seen.activeId !== activeId || seen.key !== key) {
    setSeen({ activeId, key });
    setHistory((current) => nextWarmHistory(current, activeId, terminalIds));
  }
  const hidden = useSyncExternalStore(subscribeVisibility, pageHidden, () => false);
  return useMemo(() => warmTerminalTabs(history, activeId, hidden), [history, activeId, hidden]);
}
