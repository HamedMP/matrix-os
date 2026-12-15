import { create } from "zustand";
import type { StudioCheckoutRef } from "@matrix-os/contracts/studio";
import type { StudioProjectCheckoutOccurrence } from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import { useTabs } from "../../stores/tabs";

interface ProjectReceipt {
  title: string;
  authorityKey: string;
  authorityCurrent(): boolean;
  lifetime: AbortController;
  occurrence: StudioProjectCheckoutOccurrence;
}

const MAX_CHECKOUT_RECEIPTS = 24;
export const useDesktopProjectOccurrences = create<ReadonlyMap<string, ProjectReceipt>>(() => new Map());
let stopWatching: (() => void) | null = null;

function prune(retire: (receipt: ProjectReceipt, id: string) => boolean) {
  const previous = useDesktopProjectOccurrences.getState();
  const receipts = new Map(previous);
  for (const [id, receipt] of previous) {
    if (!retire(receipt, id)) continue;
    receipt.lifetime.abort();
    receipts.delete(id);
  }
  if (receipts.size !== previous.size) useDesktopProjectOccurrences.setState(receipts, true);
  if (receipts.size === 0) {
    stopWatching?.();
    stopWatching = null;
  }
}

function watchAuthorityAndTabs() {
  if (stopWatching) return;
  const stopTabs = useTabs.subscribe((state) => prune((receipt, id) => {
    const ref = state.tabs.find((tab) => tab.id === id)?.studioRef;
    return ref?.kind !== "builtin" || ref.path !== "__project__" || ref.instance !== receipt.occurrence.checkout.projectId
      || ref.computerId !== receipt.occurrence.checkout.computerId;
  }));
  const stopConnection = useConnection.subscribe(() => prune((receipt) => !receipt.authorityCurrent()));
  stopWatching = () => { stopTabs(); stopConnection(); };
}

/** A verified physical target change retires receipts even if its old tuple returns later. */
export function retireHostedProjectReceipts(currentAuthorityKey: string | null) {
  prune((receipt) => receipt.occurrence.checkout.computerId !== "local" && receipt.authorityKey !== currentAuthorityKey);
}

/** A different installation retires its Local occurrences, even if its old key returns later. */
export function retireLocalProjectReceipts(currentAuthorityKey: string) {
  prune((receipt) => receipt.occurrence.checkout.computerId === "local" && receipt.authorityKey !== currentAuthorityKey);
}

export function rememberDesktopProjectCheckout(id: string, title: string, checkout: StudioCheckoutRef,
  authorityKey: string, authorityCurrent: () => boolean) {
  if (!authorityCurrent()) return;
  prune((_receipt, key) => key === id);
  const prior = useDesktopProjectOccurrences.getState();
  if (prior.size >= MAX_CHECKOUT_RECEIPTS) prune((_receipt, key) => key === prior.keys().next().value);
  const lifetime = new AbortController();
  const updated = new Map(useDesktopProjectOccurrences.getState());
  updated.set(id, { title, authorityKey, authorityCurrent, lifetime, occurrence: { checkout, signal: lifetime.signal } });
  useDesktopProjectOccurrences.setState(updated, true);
  watchAuthorityAndTabs();
}

if (import.meta.hot) import.meta.hot.dispose(() => prune(() => true));
