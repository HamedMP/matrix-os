import { useQuery } from "@tanstack/react-query";
import type { AgentNode } from "@matrix-os/contracts/mobile";

import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";

/**
 * This session's agent node and its live children (MB-V6, WS-4 nodes), polled
 * every 5 s. `nodeId` is null for a plain shell; `children` is null when the
 * computer has no agents API (older bundle), which hides the agent actions.
 */
export function useChildren(computerId: string, sessionId: string, labelOf: (computerId: string | null) => string): { nodeId: string | null; children: AgentNode[] | null } {
  const client = useMobileClient();
  const query = useQuery({
    queryKey: ["agent-nodes", computerId, sessionId],
    queryFn: () => client.computer(computerId).agents.nodes.forSession(sessionId, labelOf),
    refetchInterval: 5_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  if (query.error instanceof FeatureUnsupportedError || !query.data) return { nodeId: null, children: null };
  return query.data;
}
