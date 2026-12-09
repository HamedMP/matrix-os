"use client";
import { useState, type ComponentProps } from "react";
import type { BrowserPermissionChoice, CanonicalChatApprovalDecision, CanonicalChatInputView, CanonicalSubmitChatInputRequest } from "@matrix-os/contracts";
import { ChatRunContextSchema, supervisedToolApproval, supervisedToolRetryDraft } from "@matrix-os/contracts";
import {
  BrowserPermissionReminder, CanonicalChatInputForm, ChatAttachments, ChatContextMenu, ChatContextReceipt, PROJECT_SETUP_COLUMN_CLASS,
  PROJECT_SETUP_COMPOSER_CLASS, RoutineMessageMeta, RoutineOriginApprovals, RoutineReceipt, ScheduledMessageMeta, SupervisedToolApprovalBar,
  BotModelFailureNotice, type BrowserPermissionClient, type ChatAgentDraftRequest, type routineApprovalPlacement, type useRoutineOrigin,
} from "@matrix-os/ui";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { SuggestionChips } from "@/components/ai-elements/suggestions";
import { getMessageSuggestions } from "@/components/ai-elements/suggestions-utils";
import { ToolCallGroup } from "@/components/ToolCallGroup";
import { BotScheduledInputText, BotTranscriptFallback, BotTranscriptMessages, BotTranscriptRunState, type botTranscriptPlacement } from "@/components/BotTranscriptState";
import type { ChatMessage, groupMessages } from "@/lib/chat";
import { canonicalFailureInput } from "@/lib/canonical-chat-terminal-notices";
import { openProviderSettings } from "@/lib/canonical-provider-setup";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import type { useChatProviderState } from "../chat-app-provider-setup";
import { AssistantBubble, type EmptyState } from "./ChatAppContentViews";
import { ChatBusyIndicator } from "./ChatBusyIndicator";
import { loadChatFile } from "./ChatFilePanel";
import { ChatInput } from "./ChatInput";
import { CanonicalApprovalMessage, canonicalApproval } from "./CanonicalApprovalMessage";
import { CanonicalChatFailureMessage } from "./CanonicalChatFailureMessage";
import type { useWebRecoveryFork } from "./use-web-row-fork";
import type { useWebProjectSetup } from "./useWebProjectSetup";
import { routeBtw } from "./web-btw-requests";
import { sendWithWebReply } from "./web-reply-target";
import { WebChatBranchingScope } from "./WebChatBranchingScope";
import { WebForkProvenance, WebMessageActions } from "./WebMessageActions";

function loadShellChatImage(src: string) {
  const path = new URL(src, "https://matrix.invalid").searchParams.get("path");
  if (!path) return Promise.reject(new Error("InvalidChatImage"));
  return loadChatFile(path);
}

/** The composer props a Chat's new-chat screen and its transcript share. */
export type WebChatComposerProps = ComponentProps<typeof EmptyState>["composerProps"];
type Submit = ComponentProps<typeof ChatInput>["onSubmit"];

export interface WebChatConversationColumnProps {
  sessionId?: string;
  messages: ChatMessage[];
  grouped: ReturnType<typeof groupMessages>;
  busy: boolean;
  visible: boolean;
  mobile: boolean;
  /** The gateway connection; the composer also waits for a provider or a setup answer. */
  connected: boolean;
  activeRunId?: string;
  onAbortCurrent?: () => void;
  composerProps: WebChatComposerProps;
  composerKey: string;
  draftRequest?: ChatAgentDraftRequest | null;
  onDraftConsumed: (id: number) => void;
  providerReady: boolean;
  providerLoading: boolean;
  catalog: ReturnType<typeof useChatProviderState>["catalog"];
  attachmentsEnabled: boolean;
  botIdentityUnknown: boolean;
  directBotId?: string | null;
  projectSetup: ReturnType<typeof useWebProjectSetup>;
  setupView: boolean;
  setupAnswer: boolean;
  botTranscript: ReturnType<typeof botTranscriptPlacement>;
  routineOrigin: ReturnType<typeof useRoutineOrigin>;
  routineApprovals: ReturnType<typeof routineApprovalPlacement>;
  submit: Submit;
  onOpenChat: (chatId: string) => void;
  openMessageFile: (path: string, ownerRelative?: boolean) => boolean;
  browserPermissions?: BrowserPermissionClient;
  onSubmitInput?: (runId: string, requestId: string, input: Omit<CanonicalSubmitChatInputRequest, "clientRequestId">) => Promise<boolean>;
  onSubmitApproval?: (runId: string, approvalId: string, decision: CanonicalChatApprovalDecision, browserChoice?: BrowserPermissionChoice) => Promise<boolean>;
  onRetryTurn?: (turnId: string) => Promise<boolean>;
  recoveryFork: ReturnType<typeof useWebRecoveryFork>;
  onStartNewChat: () => void;
  /** Opens the composer's model picker; absent when the composer has none. */
  onSelectProvider?: () => void;
  onOpenPermissionMode: () => void;
  approvalPermissionMode?: string;
  onApprovalPermissionMode?: (mode: string) => void;
}

/** A Chat's transcript and composer, shared by the Chat window and the Studio Chat tab. */
export function WebChatConversationColumn({
  sessionId, messages, grouped, busy, visible, mobile, connected, activeRunId, onAbortCurrent, composerProps, composerKey, draftRequest,
  onDraftConsumed, providerReady, providerLoading, catalog, attachmentsEnabled, botIdentityUnknown, directBotId, projectSetup, setupView,
  setupAnswer, botTranscript, routineOrigin, routineApprovals, submit, onOpenChat, openMessageFile, browserPermissions, onSubmitInput,
  onSubmitApproval, onRetryTurn, recoveryFork, onStartNewChat, onSelectProvider, onOpenPermissionMode, approvalPermissionMode,
  onApprovalPermissionMode,
}: WebChatConversationColumnProps) {
  const { composer } = composerProps;
  const [submittingApprovalId, setSubmittingApprovalId] = useState<string | null>(null);
  const waitingTool = grouped.flatMap((group) => {
    if (group.type !== "message") return [];
    const approval = canonicalApproval(group.message);
    if (!approval || approval.browserApproval) return [];
    const view = supervisedToolApproval(approval);
    return view?.kind === "waiting" ? [{ id: approval.approvalId, bar: view.bar }] : [];
  })[0] ?? null;
  const suggestions = getMessageSuggestions(messages);
  const latestReply = messages.findLast(message => !message.tool && (message.role === "user" || message.role === "assistant"));
  const followUp = latestReply?.role === "assistant" && latestReply.suggestedFollowUp
    ? { messageId: latestReply.id, text: latestReply.suggestedFollowUp } : undefined;
  return (
    <div className="relative flex flex-1 flex-col min-h-0">
      {/* The loaded transcript is paged, so its length can stay put after a send: key on the newest message too.
          The scope wraps the menu: the menu trigger's asChild child must stay the DOM-forwarding Conversation. */}
      <WebChatBranchingScope chatId={sessionId} refreshKey={`${messages.length}:${messages.at(-1)?.id ?? ""}`} onSendToMain={(text) => composer.setText(text)}>
      <ChatContextMenu chatId={sessionId} zIndex={SHELL_Z_INDEX.popover}>
      <Conversation className={setupView ? "min-h-0" : undefined}>
        <ConversationContent className={setupView
          ? `${PROJECT_SETUP_COLUMN_CLASS} justify-start gap-4 py-4`
          : "min-h-full justify-end gap-5 px-4 py-5 md:px-0 mx-auto w-full max-w-[720px]"}>
          <WebForkProvenance chatId={sessionId ?? null} onOpenChat={onOpenChat} /><RoutineOriginApprovals state={routineOrigin} items={routineApprovals.earlier} notices={false} earlier />
          <BotTranscriptMessages groups={grouped}>{(group, groupIndex, scheduled) => {
            const id = group.type === "tool_group" ? group.messages[0]!.id : group.message.id;
            const inlineApprovals = routineApprovals.after.get(id);
            const review = inlineApprovals ? <div className="mt-5"><RoutineOriginApprovals state={routineOrigin} items={inlineApprovals} notices={false}/></div> : null;
            if (group.type === "tool_group") {
              return <div key={`tg-${id}`}><ToolCallGroup tools={group.messages} /><BotTranscriptRunState placement={botTranscript} index={groupIndex}/>{review}</div>;
            }
            const msg = group.message;
            const setupControls = msg.id === projectSetup.messageId ? projectSetup.controls : null;
            const setupReply = setupControls && projectSetup.active && projectSetup.draft?.interview && msg.role === "assistant";
            return (
              <div key={msg.id} className="group/ws5msg">
                {msg.id === projectSetup.messageId ? projectSetup.note : null}
                {msg.routineReceipt ? <RoutineReceipt sourceChatId={sessionId} receipt={msg.routineReceipt} text={msg.content} onOpenChat={onOpenChat}/> : msg.role === "user" || msg.scheduledMessage ? (
                  <Message from="user">
                    {scheduled?<RoutineMessageMeta occurrence={scheduled}/>:msg.scheduledMessage?<ScheduledMessageMeta {...msg.scheduledMessage}/>:null}
                    {msg.attachments?.length ? <ChatAttachments attachments={msg.attachments} open={path => openMessageFile(path, true)} loadImage={loadShellChatImage} /> : null}
                    {msg.content.trim() ? <MessageContent className="group-[.is-user]:rounded-2xl leading-relaxed">
                      <BotScheduledInputText text={msg.content} scheduled={Boolean(scheduled || msg.scheduledMessage)}/>
                    </MessageContent> : null}
                  </Message>
                ) : msg.metadata?.canonicalInput ? (
                  <CanonicalChatInputForm
                    key={`${sessionId}:${msg.id}`}
                    request={msg.metadata.canonicalInput as CanonicalChatInputView}
                    onSubmit={async (input) => {
                      const request = msg.metadata!.canonicalInput as CanonicalChatInputView;
                      return onSubmitInput ? onSubmitInput(request.runId, request.requestId, input) : false;
                    }}
                  />
                ) : directBotId && msg.role === "system" && msg.metadata?.canonicalFailureCode === "model_unavailable" ? <BotModelFailureNotice/> : msg.role === "system" && canonicalFailureInput(msg) ? (
                  <CanonicalChatFailureMessage failure={canonicalFailureInput(msg)!} catalog={catalog} handlers={{
                    retry: onRetryTurn ? async (turnId) => { if (!await onRetryTurn(turnId)) throw new Error("RetryUnavailable"); } : undefined,
                    open_setup_terminal: openProviderSettings,
                    select_provider: onSelectProvider,
                    fork_chat: recoveryFork, start_new_chat: onStartNewChat,
                  }} />
                ) : msg.role === "system" ? (
                  <CanonicalApprovalMessage
                    chatId={sessionId}
                    message={msg}
                    browserPermissions={browserPermissions}
                    onOpenPermissionMode={!directBotId ? onOpenPermissionMode : undefined}
                    submitting={(() => {
                      const approval = canonicalApproval(msg);
                      return approval !== null
                        && submittingApprovalId === `${approval.runId}\0${approval.approvalId}`;
                    })()}
                    permissionMode={approvalPermissionMode}
                    onPermissionMode={onApprovalPermissionMode}
                    onTryAgain={(prompt) => { composer.setText(supervisedToolRetryDraft(composer.text, prompt)); document.querySelector<HTMLTextAreaElement>("[data-slot=chat-composer] textarea")?.focus(); }}
                    onSubmit={onSubmitApproval ? async (runId, approvalId, decision, browserChoice) => {
                      const submissionId = `${runId}\0${approvalId}`;
                      setSubmittingApprovalId(submissionId);
                      return onSubmitApproval(runId, approvalId, decision, browserChoice).then(done => { if (!done) throw new Error("ApprovalUnavailable"); }).finally(() => setSubmittingApprovalId(null));
                    } : undefined}
                  />
                ) : setupReply ? null : (
                  <AssistantBubble
                    content={msg.content}
                    attachments={msg.attachments}
                    openAttachment={path => openMessageFile(path, true)}
                    openFile={openMessageFile}
                    loadImage={loadShellChatImage}
                    onAction={submit}
                  />
                )}
                {setupControls ? <div className={setupReply ? undefined : "mt-2.5"}>{setupControls(setupReply ? msg.content : undefined)}</div> : null}
                {!setupControls && (msg.role === "assistant" || msg.role === "user") ? <WebMessageActions messageId={msg.id} messageText={msg.content} onOpenChat={onOpenChat} /> : null}
                <ChatContextReceipt context={ChatRunContextSchema.safeParse(msg.metadata?.chatRunContext).data} />
                <BotTranscriptRunState placement={botTranscript} index={groupIndex}/>
                {review}
              </div>
            );
          }}</BotTranscriptMessages>

          {projectSetup.introductionContent ?? (projectSetup.awaitingMessage ? (
            <p role="status" className="text-sm text-muted-foreground">
              {messages.length === 0 ? "Preparing the first question…" : "Updating project setup…"}
            </p>
          ) : null)}
          <BotTranscriptFallback placement={botTranscript}/>
          {busy && <ChatBusyIndicator />}
          <RoutineOriginApprovals state={routineOrigin} items={routineApprovals.currentChanges} notices={false} label="Pending schedule changes" />
          <RoutineOriginApprovals state={routineOrigin} items={[]} />
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
      </ChatContextMenu>
      </WebChatBranchingScope>

      {/* Suggestions + Input */}
      <div className={setupView ? PROJECT_SETUP_COMPOSER_CLASS :
        `mx-auto w-full max-w-[808px] shrink-0 pt-2 ${mobile ? "px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]" : "px-6 pb-5"}`}>
        {mobile && !setupAnswer && !busy && suggestions.length > 0 && (
          <div className="pb-3">
            <SuggestionChips
              suggestions={suggestions}
              onSelect={(text) => submit(text)}
            />
          </div>
        )}
        <BrowserPermissionReminder/>
        {waitingTool ? (
          <SupervisedToolApprovalBar
            label={`Waiting for you · ${waitingTool.bar}`}
            onReview={() => document.getElementById(`tool-approval-${waitingTool.id}`)?.scrollIntoView({ block: "center" })}
          />
        ) : null}
        <ChatInput
          {...composerProps}
          key={composerKey}
          followUp={visible && sessionId && !directBotId && !waitingTool ? followUp : undefined}
          driveContextEnabled={!botIdentityUnknown && composerProps.driveContextEnabled === true}
          connected={connected && (setupAnswer ? projectSetup.canAnswer : providerReady)}
          busy={busy || projectSetup.pending}
          activeRunId={activeRunId}
          onAbortCurrent={onAbortCurrent}
          onSubmit={(text, files, options) => routeBtw(sessionId, text) ? Promise.resolve(true) : sendWithWebReply(sessionId, options, (prepared) => submit(text, files, prepared))}
          draftRequest={draftRequest}
          onDraftConsumed={onDraftConsumed}
          setupAnswer={setupAnswer}
          placeholder={projectSetup.placeholder}
          unavailablePlaceholder={!setupAnswer && !providerLoading && !providerReady
            ? "Write or dictate a draft — connect a harness to send"
            : undefined}
          attachmentsEnabled={attachmentsEnabled && !setupAnswer}
        />
      </div>
    </div>
  );
}
