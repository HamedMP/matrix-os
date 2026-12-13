import { useCallback, useSyncExternalStore } from "react";
import { STUDIO_MAX_COMPUTERS, type StudioCheckoutRef } from "@matrix-os/contracts/studio";

interface LaunchClaims {
  changes: EventTarget;
  pending: Set<string>;
}

// Occurrences outlive temporary page unmounts. Only in-flight claims occupy the bounded set.
const claimsByOccurrence = new WeakMap<AbortSignal, LaunchClaims>();

function claimsFor(occurrence: AbortSignal) {
  let claims = claimsByOccurrence.get(occurrence);
  if (!claims) {
    claims = { changes: new EventTarget(), pending: new Set() };
    claimsByOccurrence.set(occurrence, claims);
  }
  return claims;
}

export function useProjectTerminalClaim(occurrence: AbortSignal, catalogKey: string, checkout: StudioCheckoutRef) {
  const key = JSON.stringify([catalogKey, checkout.projectId, checkout.computerId, checkout.checkoutId]);
  const subscribe = useCallback((changed: () => void) => {
    const { changes } = claimsFor(occurrence);
    changes.addEventListener("change", changed);
    return () => changes.removeEventListener("change", changed);
  }, [occurrence]);
  const pending = useSyncExternalStore(subscribe, () => claimsByOccurrence.get(occurrence)?.pending.has(key) ?? false, () => false);

  function claim() {
    if (occurrence.aborted) return null;
    const claims = claimsFor(occurrence);
    if (claims.pending.has(key) || claims.pending.size >= STUDIO_MAX_COMPUTERS) return null;
    claims.pending.add(key);
    claims.changes.dispatchEvent(new Event("change"));
    return () => {
      claims.pending.delete(key);
      claims.changes.dispatchEvent(new Event("change"));
    };
  }

  return { key, pending, claim };
}
