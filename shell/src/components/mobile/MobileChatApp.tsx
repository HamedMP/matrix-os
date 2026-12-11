"use client";

import type { CollaborativeAppDirectoryItem } from "@matrix-os/contracts";

import { ChatApp } from "@/components/ChatApp";
import { useChatContext } from "@/stores/chat-context";

/**
 * Chat on Web Mobile: the shared `ChatApp` in its mobile form, wired to the
 * shell's chat state. The classic launcher and the Studio v2 Web Mobile shell
 * both draw Chat through this, so the two stay the same chat.
 */
export function MobileChatApp({ visible, onOpenSharedApp }: {
  visible: boolean;
  onOpenSharedApp: (target: CollaborativeAppDirectoryItem) => void;
}) {
  const chat = useChatContext();
  if (!chat) {
    return (
      <div className="flex h-full items-center justify-center text-sm opacity-70">
        Chat unavailable
      </div>
    );
  }
  return (
    <ChatApp
      active={visible}
      visible={visible}
      collaborationView={chat.collaborationView}
      onOpenSharedChat={chat.openSharedChat}
      onOpenSharedProject={chat.openSharedProject}
      onOpenSharedHome={chat.openSharedHome}
      onOpenSharedApp={onOpenSharedApp}
      filterUnreadOnly={chat.unreadOnly}
      onUnreadFilterChange={chat.setUnreadOnly}
      readState={chat.readState}
      displayedThroughSeq={chat.displayedThroughSeq}
      onUpdateReadState={chat.updateReadState}
      mobile
      messages={chat.messages}
      sessionId={chat.sessionId}
      loadedChatId={chat.loadedChatId}
      botSetupReview={chat.botSetupReview}
      busy={chat.busy}
      activeRunId={chat.activeRunId}
      onAbortCurrent={chat.abortCurrent}
      connected={chat.connected}
      conversations={chat.conversations}
      onNewChat={(projectId) => void chat.newChat(projectId)}
      onSwitchConversation={chat.switchConversation}
      activeConversationTitle={chat.activeConversationTitle}
      onRenameConversation={chat.renameConversation}
      onSubmit={chat.submitMessage}
      agentClient={chat.agentClient}
      agentSummaryClient={chat.agentSummaryClient}
      authorityKey={chat.authorityKey}
      gatewayUrl={chat.gatewayUrl}
      composerIdentity={chat.composerIdentity}
      isCurrentAuthority={chat.isCurrentAuthority}
      navigationFresh={chat.navigationFresh}
      navigationClassifications={chat.navigationClassifications}
      botEventRevision={chat.botEventRevision}
      routineOriginChat={chat.routineOriginChat}
      routineOriginEvents={chat.routineOriginEvents}
      queuedTurns={chat.queuedTurns}
      onCancelQueuedTurn={chat.cancelQueuedTurn}
      onSteerQueuedTurn={chat.steerQueuedTurn}
      canSteerQueuedTurns={chat.canSteerQueuedTurns}
      chatProjectId={chat.chatProjectId}
      chatFileScope={chat.chatFileScope}
      onSetChatProject={chat.setChatProject}
      navigationTruncated={chat.navigationTruncated}
      chatChangeRevision={chat.chatChangeRevision}
      chatReadStateUpdates={chat.chatReadStateUpdates}
      chatRunStatusChange={chat.chatRunStatusChange}
      planAwaitingApproval={chat.planAwaitingApproval}
      loadNavigationPage={chat.navigationPage}
      searchConversations={chat.searchConversations}
      navigationUpdatedAt={chat.navigationUpdatedAt}
      onSubmitApproval={chat.submitApproval}
      onRetryTurn={chat.retryTurn}
      browserRetry={chat.browserRetry}
      browserPermissions={chat.browserPermissions}
      onSubmitInput={chat.submitInput}
      providerSelection={chat.providerSelection}
      executionControls={chat.executionControls}
      boundProviderInstanceId={chat.boundProviderInstanceId}
      composerDraftRequest={chat.composerDraftRequest}
      onComposerDraftConsumed={chat.consumeComposerDraft}
    />
  );
}
