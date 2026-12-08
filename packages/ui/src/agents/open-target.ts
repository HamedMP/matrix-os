import type { InboxTarget } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsInboxStore } from "./inbox-store.js";

/**
 * Where "Open" goes. Hosts open terminal tabs; a node target (a handoff card, a spawned
 * agent) becomes its tab here, so every surface handles it the same way.
 */
export function resolveOpenTarget(store: AgentsInboxStore, computerId: string, target: InboxTarget): InboxTarget {
  if (target.kind !== "node") return target;
  const node = store.getSnapshot().find((computer) => computer.computerId === computerId)?.nodes[target.nodeId];
  return node ? { kind: "terminal", workspaceId: node.workspaceId, tabId: node.tabId } : target;
}
