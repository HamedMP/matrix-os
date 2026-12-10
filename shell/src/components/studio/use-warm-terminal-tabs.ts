"use client";

import { useMemo, useState, useSyncExternalStore } from "react";

import { nextWarmHistory, warmTerminalTabs } from "@matrix-os/ui/terminal-warm-history";

export { WARM_TERMINAL_TABS, nextWarmHistory, warmTerminalTabs } from "@matrix-os/ui/terminal-warm-history";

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
