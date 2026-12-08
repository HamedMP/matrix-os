"use client";

import { useQuery } from "@tanstack/react-query";
import { freePlanSleepSentence } from "@matrix-os/contracts/free-plan-copy";
import { FREE_SLEEP_OFFERS_PATH } from "@matrix-os/contracts/lifecycle";
import { fetchBillingOffers } from "@matrix-os/ui/billing";

function loadSleepPolicy({ signal }: { signal: AbortSignal }) {
  return fetchBillingOffers((path, init) => fetch(path, {
    ...init,
    credentials: "include",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  }), FREE_SLEEP_OFFERS_PATH);
}

export function useFreePlanSleepCopy(): string {
  const { data } = useQuery({
    queryKey: ["billing", "free-sleep-policy"],
    queryFn: loadSleepPolicy,
    staleTime: 0,
  });
  return freePlanSleepSentence(data?.free.idleSleepMinutes);
}
