"use client";

import { useCallback } from "react";
import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";
import { ChatApp } from "@/components/ChatApp";
import type { ChatState } from "@/hooks/useChatState";
import { useWindowManager } from "@/hooks/useWindowManager";
import { sharedAppWindowPath, sharedAppWindowTitle } from "@/lib/shared-app-target";
import { WebBoundChatConversation } from "./WebBoundChatConversation";

// swarm-stub: ChatTabSurface from WS-5 replaces this host-side mapping (same props as DesktopWindow's chat).
/** The chat surface in a Web Studio tab: today's ChatApp, without window chrome. */
export function WebChatSurface({ chat, active, visible, windowId }: { chat: ChatState; active: boolean; visible: boolean; windowId: string }) {
  const onSharedAppOpen = useCallback((target: CollaborativeAppDirectoryItem) => {
    useWindowManager.getState().openWindow(sharedAppWindowTitle(target), sharedAppWindowPath(target), 0, { sharedAppTarget: target });
  }, []);
  if (chat.boundConversation && chat.refreshBoundConversation && chat.closeBoundConversation) {
    return <WebBoundChatConversation conversation={chat.boundConversation} refresh={chat.refreshBoundConversation}
      close={chat.closeBoundConversation} active={active && visible} />;
  }
  return (
    <div className="h-full overflow-hidden">
      <ChatApp
        agentCreationWindowId={windowId}
        collaborationView={chat.collaborationView}
        onOpenSharedChat={chat.openSharedChat}
        onOpenSharedProject={chat.openSharedProject}
        onOpenSharedHome={chat.openSharedHome}
        onOpenSharedApp={onSharedAppOpen}
        filterUnreadOnly={chat.unreadOnly}
        onUnreadFilterChange={chat.setUnreadOnly}
        active={active}
        visible={visible}
        readState={chat.readState}
        displayedThroughSeq={chat.displayedThroughSeq}
        onUpdateReadState={chat.updateReadState}
        messages={chat.messages}
        sessionId={chat.sessionId}
        loadedChatId={chat.loadedChatId}
        busy={chat.busy}
        activeRunId={chat.activeRunId}
        onAbortCurrent={chat.abortCurrent}
        connected={chat.connected}
        conversations={chat.conversations}
        onNewChat={chat.newChat}
        onSwitchConversation={chat.switchConversation}
        activeConversationTitle={chat.activeConversationTitle}
        onRenameConversation={chat.renameConversation}
        onDeleteConversation={chat.deleteConversation}
        loadNavigationPage={chat.navigationPage}
        searchConversations={chat.searchConversations}
        navigationUpdatedAt={chat.navigationUpdatedAt}
        onArchiveConversation={chat.archiveConversation}
        onRestoreConversation={chat.restoreConversation}
        onListArchivedConversations={chat.listArchivedConversations}
        onArchiveProjectChats={chat.archiveProjectChats}
        onRestoreArchivedChats={chat.restoreArchivedChats}
        sideChatClient={chat.sideChatClient}
        archiveClient={chat.archiveClient}
        chatRowActions={chat.chatRowActions}
        terminalSessionIds={chat.terminalSessionIds}
        onSubmit={chat.submitMessage}
      agentClient={chat.agentClient} agentSummaryClient={chat.agentSummaryClient} authorityKey={chat.authorityKey} gatewayUrl={chat.gatewayUrl} composerIdentity={chat.composerIdentity} isCurrentAuthority={chat.isCurrentAuthority} navigationFresh={chat.navigationFresh} navigationClassifications={chat.navigationClassifications} botEventRevision={chat.botEventRevision} routineOriginChat={chat.routineOriginChat} routineOriginEvents={chat.routineOriginEvents} queuedTurns={chat.queuedTurns} onCancelQueuedTurn={chat.cancelQueuedTurn} onSteerQueuedTurn={chat.steerQueuedTurn} canSteerQueuedTurns={chat.canSteerQueuedTurns} chatProjectId={chat.chatProjectId} chatFileScope={chat.chatFileScope} projectSkillRootAvailable={chat.projectSkillRootAvailable} onSetChatProject={chat.setChatProject} navigationTruncated={chat.navigationTruncated} chatChangeRevision={chat.chatChangeRevision} chatReadStateUpdates={chat.chatReadStateUpdates} chatRunStatusChange={chat.chatRunStatusChange}
        onSubmitApproval={chat.submitApproval}
        onRetryTurn={chat.retryTurn}
        browserPermissions={chat.browserPermissions}
        onSubmitInput={chat.submitInput}
        providerSelection={chat.providerSelection}
      executionControls={chat.executionControls}
        boundProviderInstanceId={chat.boundProviderInstanceId}
        composerDraftRequest={chat.composerDraftRequest}
        onComposerDraftConsumed={chat.consumeComposerDraft}
      />

    </div>
  );
}
