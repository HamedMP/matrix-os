import type { ReactElement } from "react";
import { Platform, type PressableProps } from "react-native";

import { useMessageBranchActions } from "./chat/message-branch-actions";

import { chatMenuOpenHaptic, useChatMenuActions, type ChatMenuFit } from "./chat-menu-actions";
import { ChatMenuTrigger } from "./ChatMenuTrigger";

export type { ChatMenuFit } from "./chat-menu-actions";

export interface ChatContextMenuProps {
  /** The chat the menu acts on. None for a chat that does not exist yet. */
  chatId?: string | null;
  /** The message's id: the chat may add Fork from here and Rewind to here for it (M5.7). */
  messageId?: string | null;
  /** The message a long press was on, for Copy text and Share. None for a chat as a whole. */
  messageText?: string | null;
  /** How what it opens on sits in its row. Across the row when omitted. */
  fit?: ChatMenuFit;
  /** The corners of what it opens on, so it keeps its shape as iOS lifts it. */
  cornerRadius?: number;
  /** Room around content without a shape of its own, inside what iOS lifts. It does not move the content. */
  inset?: number;
  /**
   * Fills what iOS lifts, for content without a background of its own: the
   * screen's colour, so it shows only as the content lifts, over its shadow.
   */
  backgroundColor?: string;
  children: ReactElement<PressableProps>;
}

/** Native Mobile's long-press equivalent of the shared Chat context menu. */
export function ChatContextMenu({
  chatId,
  messageId,
  messageText,
  fit = "fill",
  cornerRadius = 0,
  inset = 0,
  backgroundColor,
  children,
}: ChatContextMenuProps) {
  const text = messageText?.trim() || null;
  const base = useChatMenuActions(chatId || null, text);
  const branch = useMessageBranchActions(text ? messageId : null);
  // Android's alert holds three buttons, so there a message keeps Copy text beside its branch actions.
  const actions = branch.length === 0 ? base
    : Platform.OS === "android" ? [...base.filter((action) => action.id === "copy-text"), ...branch]
      : [...base, ...branch];
  if (actions.length === 0) return children;
  return (
    <ChatMenuTrigger
      title={text ? "Message" : "Chat"}
      actions={actions}
      onOpen={chatMenuOpenHaptic}
      fit={fit}
      cornerRadius={cornerRadius}
      inset={inset}
      backgroundColor={backgroundColor}
    >
      {children}
    </ChatMenuTrigger>
  );
}
