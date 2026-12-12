"use client";

import { useCallback, type ComponentProps } from "react";
import { supervisedToolHarnessName, type CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { ChatApp } from "@/components/ChatApp";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager } from "@/hooks/useWindowManager";
import { sharedAppWindowPath, sharedAppWindowTitle } from "@/lib/shared-app-target";
import { useWebStudioV2Chat } from "./use-web-studio-v2-chat";

type ChatAppProps = ComponentProps<typeof ChatApp>;

/** The Web Chat state a Chat surface renders, mapped onto ChatApp's props. */
function chatAppProps(chat: ChatState): Omit<ChatAppProps, "active" | "visible" | "onOpenSharedApp"> {
  return {
    collaborationView: chat.collaborationView, onOpenSharedChat: chat.openSharedChat, onOpenSharedProject: chat.openSharedProject,
    onOpenSharedHome: chat.openSharedHome, filterUnreadOnly: chat.unreadOnly, onUnreadFilterChange: chat.setUnreadOnly,
    readState: chat.readState, displayedThroughSeq: chat.displayedThroughSeq, onUpdateReadState: chat.updateReadState,
    messages: chat.messages, sessionId: chat.sessionId, loadedChatId: chat.loadedChatId, busy: chat.busy,
    activeRunId: chat.activeRunId, onAbortCurrent: chat.abortCurrent, connected: chat.connected,
    conversations: chat.conversations, onNewChat: chat.newChat, onSwitchConversation: chat.switchConversation,
    activeConversationTitle: chat.activeConversationTitle, onRenameConversation: chat.renameConversation,
    onDeleteConversation: chat.deleteConversation, loadNavigationPage: chat.navigationPage,
    searchConversations: chat.searchConversations, navigationUpdatedAt: chat.navigationUpdatedAt,
    onArchiveConversation: chat.archiveConversation, onRestoreConversation: chat.restoreConversation,
    onListArchivedConversations: chat.listArchivedConversations, onArchiveProjectChats: chat.archiveProjectChats,
    onRestoreArchivedChats: chat.restoreArchivedChats, sideChatClient: chat.sideChatClient, archiveClient: chat.archiveClient,
    chatRowActions: chat.chatRowActions, terminalSessionIds: chat.terminalSessionIds, onSubmit: chat.submitMessage,
    agentClient: chat.agentClient, agentSummaryClient: chat.agentSummaryClient, authorityKey: chat.authorityKey,
    gatewayUrl: chat.gatewayUrl, composerIdentity: chat.composerIdentity, isCurrentAuthority: chat.isCurrentAuthority,
    navigationFresh: chat.navigationFresh, navigationClassifications: chat.navigationClassifications,
    botEventRevision: chat.botEventRevision, routineOriginChat: chat.routineOriginChat, routineOriginEvents: chat.routineOriginEvents,
    queuedTurns: chat.queuedTurns, onCancelQueuedTurn: chat.cancelQueuedTurn, onSteerQueuedTurn: chat.steerQueuedTurn,
    canSteerQueuedTurns: chat.canSteerQueuedTurns, canEditQueuedTurns: chat.canEditQueuedTurns, chatProjectId: chat.chatProjectId, chatFileScope: chat.chatFileScope,
    projectSkillRootAvailable: chat.projectSkillRootAvailable, onSetChatProject: chat.setChatProject,
    navigationTruncated: chat.navigationTruncated, chatChangeRevision: chat.chatChangeRevision,
    chatReadStateUpdates: chat.chatReadStateUpdates, chatRunStatusChange: chat.chatRunStatusChange,
    planAwaitingApproval: chat.planAwaitingApproval, onSubmitApproval: chat.submitApproval, onRetryTurn: chat.retryTurn,
    browserRetry: chat.browserRetry,
    browserPermissions: chat.browserPermissions, onSubmitInput: chat.submitInput, providerSelection: chat.providerSelection,
    readApprovalDiff: chat.readApprovalDiff,
    executionControls: chat.executionControls, boundProviderInstanceId: chat.boundProviderInstanceId, replyRuns: chat.replyRuns,
    botSetupReview: chat.botSetupReview,
    composerDraftRequest: chat.composerDraftRequest, onComposerDraftConsumed: chat.consumeComposerDraft,
  };
}

/**
 * The Chat in a Web Studio tab (Figma 3b.2). Same props as WS-3's WebChatSurface. With
 * `studio_v2_chat` on, Studio's sidebar owns navigation, so the tab shows only the
 * conversation column and the Studio composer; off or still loading, it is today's Chat.
 */
export function WebChatTabSurface({ chat, active, visible, computerLabel, agentCreationWindowId }: {
  chat: ChatState;
  active: boolean;
  visible: boolean;
  /** The computer this tab runs on, for the composer's context row. */
  computerLabel?: string;
  agentCreationWindowId?: string;
}) {
  const studio = useWebStudioV2Chat() === true;
  const onSharedAppOpen = useCallback((target: CollaborativeAppDirectoryItem) => {
    useWindowManager.getState().openWindow(sharedAppWindowTitle(target), sharedAppWindowPath(target), 0, { sharedAppTarget: target });
  }, []);
  // One element in both modes, so a flag that settles after mount never remounts the Chat and its draft.
  return (
    <div className="h-full overflow-hidden" data-slot={studio ? "shared-chat-surface" : undefined}>
      <ChatApp {...chatAppProps(chat)} active={active} visible={visible} onOpenSharedApp={onSharedAppOpen} agentCreationWindowId={agentCreationWindowId}
        studioTab={studio ? { computerLabel, agent: supervisedToolHarnessName(chat.boundProviderDriverKind) } : undefined} />
    </div>
  );
}
