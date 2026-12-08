import { useEffect, useState } from "react";
import type { DiscoveryCounts, DiscoveryView } from "@matrix-os/contracts/discovery";
import type { DiscoveryClient } from "./client/discovery-client.js";
import { DiscoverySidebarGroup } from "./sidebar/DiscoverySidebarGroup.js";

export const SIDEBAR_COUNTS_POLL_MS = 30_000;

/** Live Discovery counts for a sidebar group, polled while mounted; null until the first read (or without a client). */
export function useDiscoveryCounts(client: DiscoveryClient | null | undefined): DiscoveryCounts | null {
  const [counts, setCounts] = useState<DiscoveryCounts | null>(null);
  useEffect(() => {
    if (!client) return;
    const controller = new AbortController();
    const load = () => client.status(controller.signal).then((status) => setCounts(status.counts)).catch((error: unknown) => {
      if (!controller.signal.aborted) console.warn("[discover] counts unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    void load();
    const timer = setInterval(() => void load(), SIDEBAR_COUNTS_POLL_MS);
    return () => { controller.abort(); clearInterval(timer); };
  }, [client]);
  return client ? counts : null;
}

/** The Team rail's Discovery group with live counts; selecting a view opens (or focuses) the Discover tab there. */
export function DiscoverySidebarPane({ client, onOpen }: { client: DiscoveryClient; onOpen: (view: DiscoveryView) => void }) {
  const counts = useDiscoveryCounts(client);
  const [active, setActive] = useState<DiscoveryView>("programmes");
  return <DiscoverySidebarGroup title="Discovery" counts={counts} active={active} onSelect={(view) => { setActive(view); onOpen(view); }} />;
}
