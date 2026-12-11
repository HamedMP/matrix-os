import type { CanonicalChatNavigationItem } from "@matrix-os/contracts";

/** Navigation inventory in sidebar order, with two distinct pending questions. */
export function waitingChats(now = Date.now()): CanonicalChatNavigationItem[] {
  return ["Review the rollout", "Confirm the test plan"].map((title, index) => {
    const updatedAt = new Date(now - index * 1000).toISOString();
    return {
      chat: {
        id: `chat_waiting_${index}`, title, titleVersion: 1, revision: 1, lifecycle: "active",
        attention: "input_required", messageCount: 0, createdAt: updatedAt, updatedAt,
      },
      classification: { kind: "ordinary" },
      persistence: "personal",
      readState: { unread: false, markedUnread: false, version: 0, readThroughSeq: 0, latestIncomingSeq: 0 },
    };
  });
}
