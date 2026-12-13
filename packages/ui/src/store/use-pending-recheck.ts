import { useEffect, useState } from "react";
import { STORE_PENDING_RECHECK_DELAYS_MS } from "@matrix-os/contracts/store";
import type { Loadable } from "./use-store-data.js";

/**
 * Re-reads a list while what it last read has something unsettled, named by `pendingKey` (empty
 * when nothing is). Checks wait STORE_PENDING_RECHECK_DELAYS_MS in turn, then stop: `stalled` until
 * the owner asks again with `checkAgain`. A different set of unsettled items starts over.
 */
export function usePendingRecheck<T>(state: Loadable<T>, pendingKey: (value: T) => string, reload: () => void): { stalled: boolean; checkAgain(): void } {
  const read = state.status === "ready" ? pendingKey(state.value) : null;
  const [tries, setTries] = useState({ key: "", count: 0 });
  // Seen settled: a later unsettled period starts its checks over (Codex r12 P3-1).
  if (read === "" && tries.key !== "") setTries({ key: "", count: 0 });
  // A failed read is no answer: the last unsettled set keeps its checks going (Codex r12 P2-2).
  const key = read ?? (state.status === "error" ? tries.key : "");
  const count = tries.key === key ? tries.count : 0;
  const delay = key ? STORE_PENDING_RECHECK_DELAYS_MS[count] : undefined;
  useEffect(() => {
    if (delay === undefined) return;
    const timer = setTimeout(() => { setTries({ key, count: count + 1 }); reload(); }, delay);
    return () => clearTimeout(timer);
  }, [key, count, delay, reload]);
  return {
    stalled: key !== "" && delay === undefined,
    checkAgain: () => { setTries({ key, count: 0 }); reload(); },
  };
}

/** The slugs of the unsettled items, as one key (empty when none). */
export function pendingSlugs<I extends { slug: string }>(items: readonly I[], isPending: (item: I) => boolean): string {
  return items.filter(isPending).map(item => item.slug).join(",");
}
