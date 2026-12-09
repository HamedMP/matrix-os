"use client";
import { useEffect, useState } from "react";

export type HostedRegion = "eu-central" | "us-east" | "us-west";
type InventoryList = (
  input: { includeHostedRegion: true },
  options: { signal: AbortSignal },
) => Promise<{ items: ReadonlyArray<{ runtimeSlot: string; gatewayPath?: string; hostedRegion?: HostedRegion }> }>;

export type PrimaryComputer =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; gatewayPath: string; region: HostedRegion | null };

/**
 * The owner's Main computer from the authorized inventory (computers.list with includeHostedRegion): its gateway
 * path and verified network zone (WS-15 0d103c13bd). Only the primary slot counts, never the shell's current /vm path
 * (a preview or second computer); a missing primary or a failed read is unavailable. Nothing is inferred.
 */
export function usePrimaryComputer(list: InventoryList): PrimaryComputer {
  const [primary, setPrimary] = useState<PrimaryComputer>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    list({ includeHostedRegion: true }, { signal: controller.signal }).then(
      (page) => {
        if (controller.signal.aborted) return;
        const item = page.items.find((entry) => entry.runtimeSlot === "primary");
        setPrimary(item?.gatewayPath ? { status: "ready", gatewayPath: item.gatewayPath, region: item.hostedRegion ?? null } : { status: "unavailable" });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        console.warn("[computers] primary computer unavailable", error instanceof Error ? error.name : typeof error);
        setPrimary({ status: "unavailable" });
      },
    );
    return () => controller.abort();
  }, [list]);
  return primary;
}

/** The Main computer's verified region only (absent, unknown or failed reads show none). */
export function useHostedRegion(list: InventoryList): HostedRegion | null {
  const primary = usePrimaryComputer(list);
  return primary.status === "ready" ? primary.region : null;
}
