import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { StudioProjectCheckoutError, type StudioCheckout } from "@matrix-os/contracts/studio";
import type { StudioProjectCheckoutOccurrence } from "@matrix-os/ui/studio";

export interface AcceptedProjectCheckout {
  checkout: StudioCheckout;
  authority: AbortSignal;
  launchTerminal?(signal: AbortSignal, lifetime: AbortSignal, isActive: () => boolean): Promise<string>;
}

export interface DesktopProjectOpen {
  projectId: string;
  title: string;
  computerId?: string;
  accepted?: AcceptedProjectCheckout;
}

interface CheckoutOccurrence {
  lifetime: AbortController;
  value: StudioProjectCheckoutOccurrence;
}
const MAX_PROJECT_OCCURRENCES = 24;

// Occurrences live only on the current Studio mount and are never restored from tab history.
export function useDesktopProjectCheckoutOccurrences(visibleTabs: readonly { id: string }[], activeTabId: string | null) {
  const live = useRef(new Map<string, CheckoutOccurrence>());
  const activeView = useRef<{ id: string; signal: AbortSignal } | null>(null);
  const [snapshot, setSnapshot] = useState<ReadonlyMap<string, CheckoutOccurrence>>(() => new Map());

  useLayoutEffect(() => {
    if (!activeTabId) return;
    const lifetime = new AbortController();
    activeView.current = { id: activeTabId, signal: lifetime.signal };
    return () => { lifetime.abort(); activeView.current = null; };
  }, [activeTabId]);

  const retire = useCallback((tabId: string) => {
    const previous = live.current.get(tabId);
    if (!previous) return;
    previous.lifetime.abort();
    live.current.delete(tabId);
    setSnapshot(new Map(live.current));
  }, []);

  useLayoutEffect(() => {
    for (const id of live.current.keys()) {
      if (!visibleTabs.some((tab) => tab.id === id)) retire(id);
    }
  }, [visibleTabs, retire]);

  useLayoutEffect(() => {
    const occurrences = live.current;
    return () => {
      for (const { lifetime } of occurrences.values()) lifetime.abort();
      occurrences.clear();
    };
  }, []);

  const remember = useCallback((tabId: string, accepted: AcceptedProjectCheckout, isActive: () => boolean, openTerminal: (session: string) => void) => {
    if (accepted.authority.aborted) return;
    retire(tabId);
    if (live.current.size >= MAX_PROJECT_OCCURRENCES) {
      const oldest = live.current.keys().next().value;
      if (oldest !== undefined) retire(oldest);
    }
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, accepted.authority]);
    const { projectId, computerId, checkoutId, path, runtimeProjectId } = accepted.checkout;
    const { launchTerminal } = accepted;
    let pending = false;
    const value: StudioProjectCheckoutOccurrence = {
      checkout: { projectId, computerId, checkoutId }, signal,
      ...(launchTerminal ? { async startTerminal(checkout, observer) {
        const view = activeView.current;
        if (view?.id !== tabId) return;
        const action = AbortSignal.any([signal, observer, view.signal]);
        if (action.aborted || !isActive() || pending) return;
        if (checkout.projectId !== projectId || checkout.computerId !== computerId || checkout.checkoutId !== checkoutId
          || checkout.path !== path || checkout.runtimeProjectId !== runtimeProjectId) throw new StudioProjectCheckoutError("wrong_target");
        pending = true;
        try {
          const session = await launchTerminal(action, signal, isActive);
          if (!action.aborted && isActive()) openTerminal(session);
        } finally { pending = false; }
      } } : {}),
    };
    live.current.set(tabId, { lifetime, value });
    setSnapshot(new Map(live.current));
  }, [retire]);

  const checkoutForTab = useCallback((tabId: string) => snapshot.get(tabId)?.value ?? null, [snapshot]);
  return { checkoutForTab, remember, retire };
}
