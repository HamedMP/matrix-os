"use client";

import { useEffect, useMemo } from "react";
import { toast } from "sonner";
import { chatReadAction, forkErrorCopy, isChatUnread, registerStudioChatRowMenu, requestChatAction, setStudioChatRowHost, type ChatMenuHandlers } from "@matrix-os/ui";
import type { ChatState } from "@/hooks/useChatState";
import { getGatewayUrl } from "@/lib/gateway";
import { useWebProjects } from "@/components/chat/web-projects";
import { useWebStudioV2Chat } from "@/components/chat/use-web-studio-v2-chat";
import { forkWebChat } from "@/components/chat/use-web-row-fork";
import { DeleteChatDialog, useDeleteChatDialog } from "@/components/chat/DeleteChatDialog";

/**
 * Figma L10.1 on Web Studio: the sidebar's chat rows get the Web chat actions (ChatApp's rail handlers) for this
 * computer. Rename and Share… open the chat and hand the action to its header; Delete keeps its confirmation.
 * Returns the Delete confirmation, which the Studio root renders.
 */
export function useWebStudioChatRowMenu({ chat, computerId, openChat }: { chat?: ChatState; computerId: string; openChat: (chatId: string) => void }) {
  const gatewayUrl = chat?.gatewayUrl ?? getGatewayUrl();
  const projects = useWebProjects(gatewayUrl, chat?.authorityKey ?? gatewayUrl).projects;
  const forkEnabled = useWebStudioV2Chat() === true;
  const deleteChat = useDeleteChatDialog(chat?.deleteConversation);
  const openDelete = deleteChat.open;
  const host = useMemo(() => ({
    computerId,
    handlers(chatId: string): ChatMenuHandlers | null {
      const conversation = chat?.conversations.find((candidate) => candidate.id === chatId);
      const record = conversation?.canonicalRecord;
      if (!chat || !conversation || !record) return null;
      const projectId = record.projectId;
      const rowActions = chat.chatRowActions;
      const { archiveConversation, renameConversation, updateReadState } = chat;
      const handoff = (kind: "rename" | "share") => () => { openChat(chatId); requestChatAction(chatId, kind); };
      return {
        pinned: record.chat.userState?.pinned === true,
        busy: Boolean(record.activeRun),
        ...(renameConversation ? { onRename: handoff("rename") } : {}),
        ...(rowActions ? {
          onPin: () => { void rowActions.pin(chatId, record.chat.userState?.pinned !== true); },
          moveItems: [
            ...projects.map((project) => ({ label: project.name, disabled: projectId === project.id || projectId === project.slug,
              onSelect: () => { void rowActions.move(chatId, project.id); } })),
            ...(projectId ? [{ label: "Remove from project", onSelect: () => { void rowActions.move(chatId, null); } }] : []),
          ],
        } : {}),
        ...(updateReadState ? { readLabel: isChatUnread(record) ? "Mark as read" as const : "Mark as unread" as const,
          onToggleRead: () => { void updateReadState(chatId, chatReadAction(record)); } } : {}),
        ...(forkEnabled && chatId.startsWith("chat_") ? { onFork: () => {
          void forkWebChat(chatId).then(openChat).catch((cause: unknown) => {
            console.warn("[chat] Row fork failed:", cause instanceof Error ? cause.name : "UnknownError");
            toast.error(forkErrorCopy(cause));
          });
        } } : {}),
        onShare: handoff("share"),
        ...(archiveConversation ? { onArchive: () => { void archiveConversation(chatId); } } : {}),
        ...(openDelete ? { onDelete: () => openDelete({ id: chatId, title: record.chat.title || conversation.preview || "New chat" }) } : {}),
      };
    },
  }), [chat, computerId, openChat, projects, forkEnabled, openDelete]);
  // Handed over before the sidebar renders: its row menus are built while it renders (as the terminal rows do).
  useMemo(() => setStudioChatRowHost(host), [host]);
  useEffect(() => () => { setStudioChatRowHost(null); }, []);
  return <DeleteChatDialog {...deleteChat.dialog} />;
}

// Registered when Web Studio loads this module, so the first right-click already has its items.
registerStudioChatRowMenu();
