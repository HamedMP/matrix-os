import { useWindowManager } from "@/hooks/useWindowManager";

/**
 * 5.1 (Figma `3060:17209`, t1jb call): on a start with no Chat window open, Web shows the master chat as the first
 * tab: a Chat window is opened first in the strip, on the master conversation, and the active tab stays active.
 * Web hosts every chat in one window, so an open Chat window is never switched away from the owner's conversation.
 * Returns whether it opened one.
 */
export function openWebMasterChatFirst(masterChatId: string, switchConversation: (id: string) => void): boolean {
  const before = useWindowManager.getState();
  if (before.windows.some((win) => win.path === "__chat__")) return false;
  const previous = before.focusedWindowId;
  before.openWindow("Chat", "__chat__", 0);
  const after = useWindowManager.getState();
  const chat = after.windows.find((win) => win.path === "__chat__");
  if (!chat) return false;
  after.setWindows((windows) => [chat, ...windows.filter((win) => win.id !== chat.id)]);
  if (previous) useWindowManager.getState().restoreAndFocusWindow(previous);
  switchConversation(masterChatId);
  return true;
}
