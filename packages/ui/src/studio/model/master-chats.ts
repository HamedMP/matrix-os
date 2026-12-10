import type { TreeChat } from "./session-tree.js";

/** The fields of WS-5's `MasterChatRow` (`useMasterChats`) the sidebar shows. */
export interface MasterChatLike {
  chatId: string;
  title: string;
}

/**
 * 5.1 (Figma `3060:17209`): the owner's master chats as the sidebar's Pinned rows, above Chats, in the hook's
 * order (global first). Each opens its own chat like any chat row; WS-5 publishes its scope switch into the chrome.
 */
export function masterChatTreeRows(rows: readonly MasterChatLike[]): TreeChat[] {
  return rows.map((row) => ({ id: row.chatId, title: row.title, status: "idle" }));
}
