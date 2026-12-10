import { useEffect, useEffectEvent } from "react";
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

let ensured = false;

/**
 * 5.1 on Web, once per start: after the saved layout has loaded (`startupSettled`) AND the Chat list has loaded
 * under the settled owner scope (`navigationFresh`), a start with no Chat window opens the master chat first. An
 * earlier switch was undone when the scope settled: the Chat state reset its selection to the latest Chat, so the tab
 * read "Chat" with an ordinary conversation (receipt ws3-which-receipt-78d7d1c4ae-click).
 */
export function useWebMasterChatFirst({ startupSettled, masterChatId, chat }: {
  startupSettled: boolean;
  masterChatId: string | null;
  chat: { switchConversation: (id: string) => void; navigationFresh?: boolean } | undefined;
}): void {
  const ready = startupSettled && masterChatId !== null && chat?.navigationFresh === true;
  const open = useEffectEvent(() => {
    if (!masterChatId || !chat) return;
    openWebMasterChatFirst(masterChatId, chat.switchConversation);
  });
  useEffect(() => {
    if (!ready || ensured) return;
    ensured = true;
    open();
  }, [ready]);
}
