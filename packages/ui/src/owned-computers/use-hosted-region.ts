"use client";
import { useEffect, useState } from "react";

export type HostedRegion = "eu-central" | "us-east" | "us-west";
type RegionList = (
  input: { includeHostedRegion: true },
  options: { signal: AbortSignal },
) => Promise<{ items: ReadonlyArray<{ runtimeSlot: string; hostedRegion?: HostedRegion }> }>;

/**
 * The Main computer's verified network zone (WS-15 0d103c13bd: computers.list with includeHostedRegion). Only the
 * primary slot counts; absent, unknown or failed reads show no region. The UI never infers one.
 */
export function useHostedRegion(list: RegionList): HostedRegion | null {
  const [region, setRegion] = useState<HostedRegion | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    list({ includeHostedRegion: true }, { signal: controller.signal }).then(
      (page) => { if (!controller.signal.aborted) setRegion(page.items.find((item) => item.runtimeSlot === "primary")?.hostedRegion ?? null); },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[computers] hosted region unavailable", error instanceof Error ? error.name : typeof error);
        setRegion(null);
      },
    );
    return () => controller.abort();
  }, [list]);
  return region;
}
