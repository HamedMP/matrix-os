import type { AgentThreadEvent } from "@matrix-os/contracts";
import type { StoredThreadState } from "./thread-store.js";

export interface ThreadNotificationHistory {
  threadId: string;
  requestId?: string;
  initialStartedAt?: number;
  turnStarts: number[];
  events: AgentThreadEvent[];
}

/** Owner-scoped internal projection from committed events, including those beyond the public tail page. */
export function selectThreadNotificationHistory(state: StoredThreadState, ownerId: string,
  query: { threadId: string } | { attentionAfter: number },
): ThreadNotificationHistory[] {
  const records = state.threads.filter(thread => thread.ownerId === ownerId && thread.status !== "archived"
    && ("threadId" in query ? thread.id === query.threadId
      : (thread.attention === "approval_required" || thread.attention === "input_required")
        && Date.parse(thread.updatedAt) >= query.attentionAfter));
  // At most one entry per retained thread (the store caps threads at 200).
  const history = new Map<string, ThreadNotificationHistory>();
  for (const thread of records) {
    const turns = state.turns.filter(turn => turn.ownerId === ownerId && turn.threadId === thread.id);
    const requestId = thread.latestTurnClientRequestId ?? turns.at(-1)?.clientRequestId;
    history.set(thread.id, { threadId: thread.id, requestId,
      initialStartedAt: !requestId || requestId === thread.clientRequestId ? Date.parse(thread.createdAt) : undefined,
      turnStarts: turns.map(turn => Date.parse(turn.acceptedAt)).sort((a, b) => a - b),
      events: [] });
  }
  for (const event of state.events) history.get(event.threadId)?.events.push(event);
  return [...history.values()];
}
