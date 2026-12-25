import type { CanonicalChatRecord } from "@matrix-os/contracts";

import { chatNeedsUser } from "@/lib/chat-status";

export { chatNeedsUser };

type Chats = readonly CanonicalChatRecord[];

export interface SidePanelChatGroups {
  pinned: CanonicalChatRecord[];
  needsYou: CanonicalChatRecord[];
  recent: CanonicalChatRecord[];
}

/**
 * The side panel's groups. Each keeps the order of `chats`, which the server
 * sorts by activity. As on Desktop, a pinned chat stays under Pinned alone; its
 * row says when it waits on the person.
 */
export function groupSidePanelChats(chats: Chats): SidePanelChatGroups {
  const groups: SidePanelChatGroups = { pinned: [], needsYou: [], recent: [] };
  for (const record of chats) {
    if (record.chat.userState?.pinned) groups.pinned.push(record);
    else (chatNeedsUser(record) ? groups.needsYou : groups.recent).push(record);
  }
  return groups;
}

/** The chat of every agent whose status read has found one. Empty until the statuses are known. */
export function agentChatIds(statuses: Readonly<Record<string, { chatId: string | null }>>): string[] {
  const chatIds: string[] = [];
  for (const status of Object.values(statuses)) {
    if (status.chatId) chatIds.push(status.chatId);
  }
  return chatIds;
}

/** `chats` without the agents' own conversations, which belong to the Agents tab. */
export function withoutAgentChats(chats: Chats, agentChats: readonly string[]): Chats {
  if (agentChats.length === 0) return chats;
  const hidden: Record<string, true> = Object.create(null);
  for (const chatId of agentChats) hidden[chatId] = true;
  return chats.filter((record) => !hidden[record.chat.id]);
}

/**
 * What a search shows: the loaded chats whose title contains the query, then
 * the server's results (chats with a message that matches) not already listed.
 */
export function searchSidePanelChats(chats: Chats, query: string, results: Chats): CanonicalChatRecord[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  const listed: Record<string, true> = Object.create(null);
  const rows: CanonicalChatRecord[] = [];
  const add = (record: CanonicalChatRecord) => {
    if (listed[record.chat.id]) return;
    listed[record.chat.id] = true;
    rows.push(record);
  };
  for (const record of chats) {
    if (record.chat.title.toLowerCase().includes(text)) add(record);
  }
  for (const record of results) add(record);
  return rows;
}
