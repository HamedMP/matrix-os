import { createContext, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { StudioCheckoutRef } from "@matrix-os/contracts/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import type { StudioFolderBrowserComputer, StudioProjectCheckoutOccurrence } from "@matrix-os/ui/studio";
import { useWindowManager, type AppWindow } from "@/hooks/useWindowManager";
import type { WebHostedComputerBindingFactory } from "@/components/settings/sections/explicit-web-computer-binding";

export interface WebProjectCheckoutOccurrence extends StudioProjectCheckoutOccurrence {
  readonly target: ComputerBinding["target"];
  readonly path: string;
  retire(): void;
}

const MAX_PROJECT_OCCURRENCES = 64;
const EMPTY_OCCURRENCES = new Map<string, WebProjectCheckoutOccurrence>();
export const WebHostedProjectComputersContext = createContext<readonly StudioFolderBrowserComputer[]>([]);
export const WebProjectCheckoutContext = createContext<ReadonlyMap<string, WebProjectCheckoutOccurrence>>(EMPTY_OCCURRENCES);

/** These receipts belong to the live Project windows, outside the folder picker's shorter request scope. */
export function useWebProjectCheckoutOccurrences(authority: string, factory: WebHostedComputerBindingFactory | null) {
  const [occurrences, setOccurrences] = useState<ReadonlyMap<string, WebProjectCheckoutOccurrence>>(EMPTY_OCCURRENCES);
  const scope = useRef<Map<string, WebProjectCheckoutOccurrence> | null>(null);
  useLayoutEffect(() => {
    const entries = new Map<string, WebProjectCheckoutOccurrence>();
    scope.current = entries;
    const unsubscribe = useWindowManager.subscribe((state, previous) => {
      if (state.windows === previous.windows) return;
      for (const [id, entry] of entries) {
        if (!state.windows.some((window) => window.id === id && window.path === entry.path)) entry.retire();
      }
    });
    return () => {
      scope.current = null;
      unsubscribe();
      for (const entry of entries.values()) entry.retire();
    };
  }, [authority, factory]);

  const remember = useCallback((window: AppWindow, checkout: StudioCheckoutRef, target: ComputerBinding["target"]) => {
    const entries = scope.current;
    if (!entries) return false;
    const previous = entries.get(window.id);
    if (previous && !previous.signal.aborted && previous.path === window.path
      && previous.checkout.projectId === checkout.projectId && previous.checkout.checkoutId === checkout.checkoutId
      && previous.checkout.computerId === checkout.computerId && previous.target.ownerId === target.ownerId
      && previous.target.machineId === target.machineId && previous.target.runtimeSlot === target.runtimeSlot) return true;
    const lifetime = new AbortController();
    const entry: WebProjectCheckoutOccurrence = {
      checkout, target, path: window.path, signal: lifetime.signal,
      retire() {
        lifetime.abort();
        if (scope.current !== entries || entries.get(window.id) !== entry) return;
        entries.delete(window.id);
        setOccurrences(new Map(entries));
      },
    };
    entries.delete(window.id);
    entries.set(window.id, entry);
    previous?.retire();
    if (entries.size > MAX_PROJECT_OCCURRENCES) entries.values().next().value?.retire();
    setOccurrences(new Map(entries));
    return true;
  }, []);

  return { occurrences, remember };
}
