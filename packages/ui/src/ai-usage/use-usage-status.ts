import { useEffect, useState } from "react";
import { UsageStatusSummarySchema, type UsageStatusSummary } from "@matrix-os/contracts/ai-usage";

/** The status bar polls once a minute; each read has a 10 s deadline. */
export const USAGE_SEGMENT_POLL_MS = 60_000;

export type UsageSummaryLoader = (signal: AbortSignal) => Promise<unknown>;

export function useUsageStatus(load: UsageSummaryLoader, pollMs = USAGE_SEGMENT_POLL_MS): UsageStatusSummary | null {
  const [summary, setSummary] = useState<UsageStatusSummary | null>(null);
  useEffect(() => {
    let controller = new AbortController();
    const read = () => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      load(AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
        .then((value) => {
          const parsed = UsageStatusSummarySchema.safeParse(value);
          if (!signal.aborted && parsed.success) setSummary(parsed.data);
        })
        .catch((error: unknown) => {
          // Keep the last value; it turns stale on its own after 10 minutes.
          if (!signal.aborted) console.warn("[ai-usage] status summary unavailable", error instanceof Error ? error.name : typeof error);
        });
    };
    read();
    const timer = setInterval(read, pollMs);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [load, pollMs]);
  return summary;
}

