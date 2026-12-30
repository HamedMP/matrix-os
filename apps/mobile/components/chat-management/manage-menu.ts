import type { CanonicalChatRecord } from "@matrix-os/contracts";
import { createContext, use } from "react";

import type { ChatManageMenu, ItemMenuAction } from "@/components/chat-menu-actions";
import { isChatUnread } from "@/lib/requests/canonical-chat";

export type ManageChoice = "pin" | "rename" | "read" | "archive" | "restore" | "delete";

type ActionLook = Pick<ItemMenuAction, "label" | "systemImage" | "destructive" | "disabled">;

/** What Desktop's chat menu says under its actions while they cannot be chosen. */
export const WORKING_NOTE = "Stop the chat first to archive or delete it.";

const DELETE: ActionLook = { label: "Delete", systemImage: "trash", destructive: true };

/**
 * What a person can do with a chat of theirs, in Desktop's order and words. A
 * chat that works can be neither archived nor deleted: the server refuses it.
 * While a change to the chat is on its way, no other one can be chosen.
 */
export function chatManageMenu(record: CanonicalChatRecord, changing: boolean, choose: (choice: ManageChoice) => void): ChatManageMenu {
  const working = record.activeRun !== undefined;
  const pinned = record.chat.userState?.pinned === true;
  const unread = isChatUnread(record);
  const looks: Partial<Record<ManageChoice, ActionLook>> = record.chat.lifecycle === "archived"
    ? { restore: { label: "Restore", systemImage: "arrow.uturn.backward" }, delete: DELETE }
    : {
      pin: pinned ? { label: "Unpin", systemImage: "pin.slash" } : { label: "Pin", systemImage: "pin" },
      rename: { label: "Rename", systemImage: "pencil" },
      read: unread
        ? { label: "Mark as read", systemImage: "envelope.open" }
        : { label: "Mark as unread", systemImage: "envelope.badge" },
      archive: { label: "Archive", systemImage: "archivebox", disabled: working },
      delete: { ...DELETE, disabled: working },
    };
  const actions = (Object.keys(looks) as ManageChoice[]).map((choice): ItemMenuAction => {
    const look = looks[choice]!;
    return { id: "item", key: choice, ...look, disabled: changing || look.disabled === true, onSelect: () => choose(choice) };
  });
  return { actions, ...(working && !changing ? { note: WORKING_NOTE } : {}) };
}

/** `where` a menu is: a change that a list shows by itself is confirmed in words in the open chat. */
export type ManageMenuPlace = "list" | "chat";
export type ManageMenuFor = (record: CanonicalChatRecord, place?: ManageMenuPlace) => ChatManageMenu | undefined;

/** Outside the signed-in shell, as in a design preview, a chat has no actions of its own. */
export const ManageChatsContext = createContext<ManageMenuFor>(() => undefined);

/** Gives the menu of a chat the signed-in person owns. */
export function useManageChatMenu(): ManageMenuFor {
  return use(ManageChatsContext);
}

/** The open chat's menu. None until it has been read, or for an agent's chat, which the Agents tab manages. */
export function useOpenChatMenu(record: CanonicalChatRecord | undefined, chatId: string | null, ownChat: boolean): ChatManageMenu | undefined {
  const menuFor = useManageChatMenu();
  return ownChat && record && record.chat.id === chatId ? menuFor(record, "chat") : undefined;
}
