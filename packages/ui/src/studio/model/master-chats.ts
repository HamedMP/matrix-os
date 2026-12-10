import { Globe, type LucideIcon } from "lucide-react";

/** The fields of WS-5's `MasterChatRow` (`useMasterChats`) the hosts use. */
export interface MasterChatLike {
  chatId: string;
  title: string;
}

/**
 * 5.1 (Figma `3060:17209`, no Pinned section): the owner reaches a master chat as a tab, so it never lists under
 * Chats as well. Returns the input when there are no master chats.
 */
export function withoutMasterChats<Chat extends { id: string }>(chats: readonly Chat[], rows: readonly MasterChatLike[]): readonly Chat[] {
  if (rows.length === 0) return chats;
  const masterIds = new Set(rows.map((row) => row.chatId));
  return chats.filter((chat) => !masterIds.has(chat.id));
}

/**
 * 5.1 tab: a tab showing a master chat reads "Matrix · <scope>" with the globe glyph. `chatIdOf` names the chat a
 * tab shows (undefined for other tabs); other views are returned as they are.
 */
export function masterChatTabViews<View extends { id: string; title: string; icon?: LucideIcon | null }>(
  views: readonly View[],
  chatIdOf: (viewId: string) => string | undefined,
  rows: readonly MasterChatLike[],
): View[] {
  if (rows.length === 0) return [...views];
  const byChat = new Map(rows.map((row) => [row.chatId, row.title]));
  return views.map((view) => {
    const chatId = chatIdOf(view.id);
    const title = chatId ? byChat.get(chatId) : undefined;
    return title ? { ...view, title, icon: Globe } : view;
  });
}
