import { useQuery } from "@tanstack/react-query";
import type { AgentNode } from "@matrix-os/contracts/mobile";

import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";

// swarm-stub: WS-4 names the agent node behind a terminal tab; until then the tab ref is the node id.
export function nodeIdForSession(sessionId: string): string {
  return `terminal:${sessionId}`;
}

/** Live children of a session's agent (MB-V6), polled every 5 s; null when the computer has no agents API. */
export function useChildren(computerId: string, sessionId: string): { children: AgentNode[] | null; failed: boolean } {
  const client = useMobileClient();
  const query = useQuery({
    queryKey: ["agent-children", computerId, sessionId],
    queryFn: () => client.computer(computerId).agents.nodes.children(nodeIdForSession(sessionId)),
    refetchInterval: 5_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  if (query.error instanceof FeatureUnsupportedError) return { children: null, failed: false };
  return { children: query.data?.children ?? (query.isPending ? null : []), failed: query.isError };
}
