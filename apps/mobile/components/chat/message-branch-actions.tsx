import { createContext, useContext } from "react";

import type { ItemMenuAction } from "@/components/chat-menu-actions";

/**
 * M5.7: what a long press on a message adds to Copy and Share, by the
 * message's id (Fork from here, Rewind to here). The screen that reads the
 * chat provides it around its message list, as it does the unsent actions.
 */
export type MessageBranchActions = (messageId: string) => ItemMenuAction[];

const MessageBranchActionsContext = createContext<MessageBranchActions | null>(null);

export const MessageBranchActionsProvider = MessageBranchActionsContext.Provider;

const NONE: ItemMenuAction[] = [];

/** The branch actions for one message; none outside a chat that offers them. */
export function useMessageBranchActions(messageId: string | null | undefined): ItemMenuAction[] {
  const actionsFor = useContext(MessageBranchActionsContext);
  return actionsFor && messageId ? actionsFor(messageId) : NONE;
}
