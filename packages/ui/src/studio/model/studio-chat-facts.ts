import type { ChatNavigationRecord } from "../../chat-navigation/projection.js";

export function studioChatFacts(record: ChatNavigationRecord) {
  const agent = record.providerBinding?.driverKind ?? record.importSource?.harness;
  return {
    ...(agent ? { agent } : {}),
    ...(record.projectId ? { projectId: record.projectId } : {}),
  };
}
