import { useSyncExternalStore } from "react";
import type { BrowserViewConnector } from "./use-live-frame.js";

let bound: BrowserViewConnector | undefined;
const listeners = new Set<() => void>();

/**
 * Hosts bind how to open the live-view socket (their gateway URL and query-token auth), alongside
 * `bindBrowserRunsClient`. Without one, tiles keep their placeholder. Returns the unbind.
 */
export function bindBrowserViewConnector(connector: BrowserViewConnector): () => void {
  bound = connector;
  for (const listener of [...listeners]) listener();
  return () => {
    if (bound !== connector) return;
    bound = undefined;
    for (const listener of [...listeners]) listener();
  };
}

export function useBrowserViewConnector(): BrowserViewConnector | undefined {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => bound, () => undefined);
}
