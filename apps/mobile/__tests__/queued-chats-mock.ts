/**
 * Stands in for `@/lib/queries/use-queued-chats` where a test replaces the
 * data hooks one by one. Nothing can be queued through it.
 */
export function queuedChatsModule() {
  const unavailable = () => { throw new Error("Not available in this test."); };
  return { useQueuedChats: () => ({ scope: null, queuedChat: unavailable, putAttachments: unavailable }) };
}
