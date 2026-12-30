import "@/lib/hermes-polyfills";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { TextInputInstance } from "react-native";

import { useOpenChatMenu } from "@/components/chat-management/manage-menu";
import { ModelPicker } from "@/components/ModelPicker";
import { useCanonicalChatSession } from "@/lib/canonical-chat-session-context";
import { useMarkChatRead } from "@/lib/queries/use-mark-chat-read";
import { useComposerSpeech } from "@/lib/speech/use-composer-speech";
import { useSessionTokenWarmup } from "@/lib/use-session-token-warmup";
import { useOpenSidePanel } from "@/lib/use-shell-navigation";

import { useActiveChat } from "./active-chat";
import { ChatScreenView } from "./ChatScreenView";
import { ComputerNotice } from "./ComputerNotice";
import { chatLoadState, chatScreenTitle, composerPlaceholder } from "./chat-screen-state";
import { chatQueueProps, composerInput } from "./chat-queue-props";
import { CHAT_SUGGESTIONS } from "./chat-suggestions";
import { composerAddProps } from "./composer-add";
import { ModelTrigger } from "./ModelTrigger";
import { NativeSourceChatRoutines } from "./NativeSourceChatRoutines";
import { useChatThread } from "./use-chat-thread";

export interface ActiveChatScreenProps {
  /**
   * Given, the top bar goes back with it in place of opening the side panel,
   * as on a chat opened from a project.
   */
  onBack?: () => void;
  /** Given, a new chat starts with it in place of a new chat on this screen. */
  onNewChat?: () => void;
}

/**
 * The chat open in the session, or a new one: the Chats tab's first screen, and
 * a chat opened from a project, above the project.
 */
export function ActiveChatScreen({ onBack, onNewChat }: ActiveChatScreenProps) {
  const warmSessionToken = useSessionTokenWarmup();
  const openSidePanel = useOpenSidePanel();
  const { startDraftChat, draftChatRequests } = useCanonicalChatSession();
  const {
    routineOriginEligible, ownChat,
    connected: isConnected, activeChatId, detail, refresh, chatReadFailed, reloadChat, chatUnread, chats, gatewayUrl,
    catalog, catalogUnread, recheckCatalog, directBot, providerCatalogChecking, selection, chooseSelection, permissionMode, choosePermissionMode,
    attachmentKinds, composer, queue,
  } = useActiveChat();
  const {
    draft, setDraft, attachments, addAttachments, removeAttachment, attachmentRoom, unreadableAttachments, attachmentNotice, matrixAttachmentScope,
    sentAttachments, isSending, optimisticMessages, retrySend, editUnsent,
  } = composer;
  const unsentActions = useMemo(() => ({ onRetry: retrySend, onEdit: editUnsent }), [retrySend, editUnsent]);
  // A chat read here stops showing as Completed in the chat lists, as on Desktop.
  useMarkChatRead(chatReadFailed ? null : detail, activeChatId);

  const { messages, running, onStop, renderRequest, renderResults, renderComputerPhoto, openFile } = useChatThread({
    chatId: activeChatId,
    detail,
    gatewayUrl,
    refresh,
    optimisticMessages,
    sentAttachments,
    steeredId: queue.steeredId,
  });
  const busy = isSending || running;
  const { queued, composer: sendProps } = chatQueueProps(queue, { enabled: isConnected });
  const chatState = chatLoadState({
    chatId: activeChatId,
    loaded: !chatUnread,
    failed: chatReadFailed,
    shownMessages: messages.length,
  });

  const inputRef = useRef<TextInputInstance>(null);
  // The composer takes the cursor, and with it the keyboard, only when the
  // person asks for a new chat. Opening the screen or a chat leaves the
  // keyboard closed, so the tabs stay in view. A screen that starts its new
  // chats elsewhere leaves the request to the screen that starts them.
  const answeredDraftRequest = useRef(draftChatRequests);
  const startsNewChats = !onNewChat;
  useEffect(() => {
    if (answeredDraftRequest.current === draftChatRequests) return;
    answeredDraftRequest.current = draftChatRequests;
    if (!startsNewChats) return;
    // A turn later: the side panel puts the keyboard away as it starts to
    // close, which would otherwise undo this.
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [draftChatRequests, startsNewChats]);

  const handleDraftChange = useCallback((text: string) => {
    setDraft(text);
    warmSessionToken();
  }, [setDraft, warmSessionToken]);

  const { draftKey, ...input } = composerInput(queue, { chatId: activeChatId, draft, onChangeDraft: handleDraftChange });
  const speech = useComposerSpeech({ draftKey, ...input, enabled: isConnected });

  // Web and desktop put a starter in the composer rather than sending it.
  const handleSuggestionPress = useCallback((suggestion: string) => {
    setDraft(suggestion);
    warmSessionToken();
    inputRef.current?.focus();
  }, [setDraft, warmSessionToken]);

  const handleNewChat = useCallback(() => {
    if (onNewChat) onNewChat();
    else startDraftChat();
  }, [onNewChat, startDraftChat]);

  const manage = useOpenChatMenu(detail?.record, activeChatId, ownChat);

  return (
    <ChatScreenView
      title={chatScreenTitle(activeChatId, detail, chats)}
      onOpenSidePanel={openSidePanel}
      onBack={onBack}
      onNewChat={activeChatId ? handleNewChat : undefined}
      manage={manage}
      showHome={activeChatId === null && messages.length === 0}
      suggestions={CHAT_SUGGESTIONS}
      onSuggestionPress={handleSuggestionPress}
      messages={messages}
      chatId={activeChatId}
      renderRequest={renderRequest}
      renderResults={renderResults}
      renderComputerPhoto={renderComputerPhoto}
      openFile={openFile}
      renderThread={gatewayUrl ? (renderMessageList) => (
        <NativeSourceChatRoutines
          gatewayUrl={gatewayUrl}
          chatId={activeChatId}
          eligible={Boolean(activeChatId && routineOriginEligible)}
          messages={messages}
        >
          {renderMessageList}
        </NativeSourceChatRoutines>
      ) : undefined}
      chatState={chatState}
      onReloadChat={reloadChat}
      unsentActions={unsentActions}
      queued={queued}
      composer={{
        inputRef,
        ...input,
        placeholder: composerPlaceholder({ connected: isConnected, chatOpen: activeChatId !== null }),
        editable: isConnected,
        onFocus: warmSessionToken,
        ...sendProps,
        running: busy,
        onStop,
        speech,
        notice: isConnected && !gatewayUrl ? <ComputerNotice /> : null,
        ...composerAddProps({
          catalog,
          selection,
          kinds: attachmentKinds,
          attachments,
          room: attachmentRoom,
          unreadable: unreadableAttachments,
          attachmentNotice,
          onAdd: addAttachments,
          onRemove: removeAttachment,
          draft,
          onChangeDraft: handleDraftChange,
          enabled: isConnected,
          matrix: gatewayUrl && !isSending && (activeChatId === null
            || (detail?.record.chat.ownerScope.type === "personal" && !detail.record.chat.collaboration && !chatReadFailed))
            ? { gatewayUrl, scope: matrixAttachmentScope } : undefined,
        }),
        modelControl: directBot ? <ModelTrigger label="Agent model" fixed /> : (
          <ModelPicker
            catalog={catalog}
            catalogLoading={providerCatalogChecking}
            catalogUnread={catalogUnread}
            onRecheck={recheckCatalog}
            selection={selection}
            onSelectionChange={chooseSelection}
            permissionMode={permissionMode}
            onPermissionModeChange={choosePermissionMode}
          />
        ),
      }}
    />
  );
}
