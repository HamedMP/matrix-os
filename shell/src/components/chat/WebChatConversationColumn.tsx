"use client";
import { useState, type ComponentProps } from "react";
import type { BrowserPermissionChoice, CanonicalChatApprovalDecision, CanonicalChatInputView, CanonicalSubmitChatInputRequest } from "@matrix-os/contracts";
import { ChatRunContextSchema, supervisedToolApproval, supervisedToolRetryDraft } from "@matrix-os/contracts";
import {
  BrowserPermissionReminder, CanonicalChatInputForm, ChatApprovalDock, ChatApprovalDockProvider, ChatAttachments, ChatContextMenu, ChatContextReceipt, ChatPlanModeNotice, ChatPlanReply, ChatReplyMeta, PROJECT_SETUP_COLUMN_CLASS,
  PROJECT_SETUP_COMPOSER_CLASS, RoutineMessageMeta, RoutineOriginApprovals, RoutineReceipt, SupervisedToolApprovalBar,
  BotModelFailureNotice, MasterChatSeesRow, type BrowserPermissionClient, type ChatAgentDraftRequest, type routineApprovalPlacement, type useRoutineOrigin,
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
import { ChatBrowserRunsMount } from "@/components/browser-runs/ChatBrowserRunsMount"; // WS-9 agent browser use (additive)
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
import type { WebPlanReply } from "./web-plan-reply";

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
  readApprovalDiff?: import("@matrix-os/client").ReadChatApprovalDiff;
  onSubmitInput?: (runId: string, requestId: string, input: Omit<CanonicalSubmitChatInputRequest, "clientRequestId">) => Promise<boolean>;
  onSubmitApproval?: (runId: string, approvalId: string, decision: CanonicalChatApprovalDecision, browserChoice?: BrowserPermissionChoice) => Promise<boolean>;
  onRetryTurn?: (turnId: string) => Promise<boolean>;
  browserRetry?: import("@matrix-os/ui/browser-runs").ChatBrowserRetry;
  recoveryFork: ReturnType<typeof useWebRecoveryFork>;
  onStartNewChat: () => void;
  /** Opens the composer's model picker; absent when the composer has none. */
  onSelectProvider?: () => void;
  onOpenPermissionMode: () => void;
  approvalPermissionMode?: string;
  onApprovalPermissionMode?: (mode: string) => void;
  /** Studio's "in <project> · <computer>" caption on the approval card (Figma 4.2). */
  approvalContext?: string;
  /** Studio's approval title agent ("claude wants to run a command", Figma 4.2). */
  approvalAgent?: string;
  /** Studio's reply meta row (Figma 34.12): the model and run time of a settled reply, null for any other message. */
  replyMeta?: (messageId: string) => Pick<ComponentProps<typeof ChatReplyMeta>, "model" | "durationMs"> | null;
  /** Studio's Plan card (Figma 83.5) in place of the waiting Plan reply. */
  planReply?: WebPlanReply;
  inPlanMode?: boolean;
}

type ScheduledOccurrence = Parameters<ComponentProps<typeof BotTranscriptMessages>["children"]>[2];

interface ApprovalSubmission {
  submittingApprovalId: string | null;
  onApprovalSubmitting: (id: string | null) => void;
}

function WebChatUserMessage({ msg, scheduled, openMessageFile }: {
  msg: ChatMessage; scheduled: ScheduledOccurrence; openMessageFile: WebChatConversationColumnProps["openMessageFile"];
}) {
  const meta = scheduled ? <RoutineMessageMeta occurrence={scheduled}/> : null;
  return (
    <Message from="user">
      {meta}
      {msg.attachments?.length ? <ChatAttachments attachments={msg.attachments} open={path => openMessageFile(path, true)} loadImage={loadShellChatImage} /> : null}
      {msg.content.trim() ? <MessageContent className="group-[.is-user]:rounded-2xl leading-relaxed">
        <BotScheduledInputText text={msg.content} scheduled={Boolean(scheduled)}/>
      </MessageContent> : null}
    </Message>
  );
}

function WebChatApprovalMessage({ column, msg, submittingApprovalId, onApprovalSubmitting }: ApprovalSubmission & {
  column: WebChatConversationColumnProps; msg: ChatMessage;
}) {
  const { sessionId, directBotId, browserPermissions, onOpenPermissionMode, approvalPermissionMode, onApprovalPermissionMode, onSubmitApproval } = column;
  const { composer } = column.composerProps;
  const approval = canonicalApproval(msg);
  return (
    <CanonicalApprovalMessage
      chatId={sessionId}
      message={msg}
      browserPermissions={browserPermissions}
      onOpenPermissionMode={directBotId ? undefined : onOpenPermissionMode}
      submitting={approval !== null && submittingApprovalId === `${approval.runId}\0${approval.approvalId}`}
      permissionMode={approvalPermissionMode}
      onPermissionMode={onApprovalPermissionMode}
      onTryAgain={(prompt) => { composer.setText(supervisedToolRetryDraft(composer.text, prompt)); document.querySelector<HTMLTextAreaElement>("[data-slot=chat-composer] textarea")?.focus(); }}
      onSubmit={onSubmitApproval ? async (runId, approvalId, decision, browserChoice) => {
        onApprovalSubmitting(`${runId}\0${approvalId}`);
        return onSubmitApproval(runId, approvalId, decision, browserChoice).then(done => { if (!done) throw new Error("ApprovalUnavailable"); }).finally(() => onApprovalSubmitting(null));
      } : undefined}
    />
  );
}

/** A system message: input request, bot model failure, run failure, or approval. */
function WebChatSystemMessage({ column, msg, ...approval }: ApprovalSubmission & { column: WebChatConversationColumnProps; msg: ChatMessage }) {
  const { sessionId, onSubmitInput, directBotId, catalog, onRetryTurn, onSelectProvider, recoveryFork, onStartNewChat } = column;
  const canonicalInput = msg.metadata?.canonicalInput as CanonicalChatInputView | undefined;
  if (canonicalInput) {
    return <CanonicalChatInputForm key={`${sessionId}:${msg.id}`} request={canonicalInput}
      onSubmit={async (input) => onSubmitInput ? onSubmitInput(canonicalInput.runId, canonicalInput.requestId, input) : false} />;
  }
  if (directBotId && msg.metadata?.canonicalFailureCode === "model_unavailable") return <BotModelFailureNotice/>;
  const failure = canonicalFailureInput(msg);
  if (!failure) return <WebChatApprovalMessage column={column} msg={msg} {...approval} />;
  return <CanonicalChatFailureMessage failure={failure} catalog={catalog} handlers={{
    retry: onRetryTurn ? async (turnId) => { if (!await onRetryTurn(turnId)) throw new Error("RetryUnavailable"); } : undefined,
    open_setup_terminal: openProviderSettings,
    select_provider: onSelectProvider,
    fork_chat: recoveryFork, start_new_chat: onStartNewChat,
  }} />;
}

/** One transcript message: receipt, user text, system message or assistant reply. */
function WebChatMessageBody({ column, msg, scheduled, setupReply, ...approval }: ApprovalSubmission & {
  column: WebChatConversationColumnProps;
  msg: ChatMessage;
  scheduled: ScheduledOccurrence;
  setupReply: boolean;
}) {
  const { sessionId, onOpenChat, openMessageFile, submit } = column;
  if (msg.routineReceipt) return <RoutineReceipt sourceChatId={sessionId} receipt={msg.routineReceipt} text={msg.content} onOpenChat={onOpenChat}/>;
  if (msg.role === "user") return <WebChatUserMessage msg={msg} scheduled={scheduled} openMessageFile={openMessageFile} />;
  // An input request renders as a form whatever its role; other system messages are failures or approvals.
  if (msg.metadata?.canonicalInput || msg.role === "system") return <WebChatSystemMessage column={column} msg={msg} {...approval} />;
  if (setupReply) return null;
  const reply = <AssistantBubble automaticSlackSummary={msg.metadata?.automaticSlackSummary === true} content={msg.content} attachments={msg.attachments} openAttachment={path => openMessageFile(path, true)}
    openFile={openMessageFile} loadImage={loadShellChatImage} onAction={submit} />;
  const plan = column.planReply?.messageId === msg.id ? column.planReply : undefined;
  if (!plan) return reply;
  return <ChatPlanReply markdown={msg.content} body={reply} onApprove={plan.onApprove} approveDisabledReason={plan.approveDisabledReason}
    onEdit={() => plan.onEdit(msg.content)} onKeepPlanning={plan.onKeepPlanning} />;
}

/** Copy and "<model> · <run time>" under a settled reply (Figma 34.12); nothing for a reply without a settled run. */
function WebReplyMeta({ meta, text }: { meta: ReturnType<NonNullable<WebChatConversationColumnProps["replyMeta"]>> | undefined; text: string }) {
  if (!meta) return null;
  const copy = text ? () => {
    navigator.clipboard.writeText(text).catch((error: unknown) => console.warn("[chat] Copy failed:", error instanceof Error ? error.name : "UnknownError"));
  } : undefined;
  return <ChatReplyMeta {...meta} onCopy={copy} />;
}

/** The first supervised tool call waiting for the owner, for the bar above the composer. */
function waitingToolApproval(grouped: WebChatConversationColumnProps["grouped"]) {
  return grouped.flatMap((group) => {
    if (group.type !== "message") return [];
    const approval = canonicalApproval(group.message);
    if (!approval || approval.browserApproval) return [];
    const view = supervisedToolApproval(approval);
    return view?.kind === "waiting" ? [{ id: approval.approvalId, bar: view.bar }] : [];
  })[0] ?? null;
}

/** The newest reply's suggested follow-up, when the newest reply is the assistant's. */
function latestFollowUp(messages: ChatMessage[]) {
  const latestReply = messages.findLast(message => !message.tool && (message.role === "user" || message.role === "assistant"));
  return latestReply?.role === "assistant" && latestReply.suggestedFollowUp
    ? { messageId: latestReply.id, text: latestReply.suggestedFollowUp } : undefined;
}

function composerAreaClass(setupView: boolean, mobile: boolean) {
  if (setupView) return PROJECT_SETUP_COMPOSER_CLASS;
  return `mx-auto w-full max-w-[808px] shrink-0 pt-2 ${mobile ? "px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]" : "px-6 pb-5"}`;
}

/** The transcript composer's state: send readiness, follow-up suggestion and the no-harness placeholder. */
function transcriptComposerState(props: WebChatConversationColumnProps, waiting: boolean) {
  const { sessionId, messages, busy, visible, connected, providerReady, providerLoading, attachmentsEnabled, botIdentityUnknown, directBotId,
    projectSetup, setupAnswer, composerProps } = props;
  const showFollowUp = visible && Boolean(sessionId) && !directBotId && !waiting;
  const noHarness = !setupAnswer && !providerLoading && !providerReady;
  return {
    followUp: showFollowUp ? latestFollowUp(messages) : undefined,
    driveContextEnabled: !botIdentityUnknown && composerProps.driveContextEnabled === true,
    connected: connected && (setupAnswer ? projectSetup.canAnswer : providerReady),
    busy: busy || projectSetup.pending,
    unavailablePlaceholder: noHarness ? "Write or dictate a draft — connect a harness to send" : undefined,
    attachmentsEnabled: attachmentsEnabled && !setupAnswer,
  };
}

/** Phone suggestion chips and the supervised-tool bar above the composer. */
function WebChatComposerNotices({ show, messages, waitingTool, submit }: {
  show: boolean; messages: ChatMessage[]; waitingTool: ReturnType<typeof waitingToolApproval>; submit: Submit;
}) {
  const suggestions = show ? getMessageSuggestions(messages) : [];
  return (
    <>
      {suggestions.length > 0 ? <div className="pb-3"><SuggestionChips suggestions={suggestions} onSelect={(text) => submit(text)} /></div> : null}
      <BrowserPermissionReminder/>
      {waitingTool ? (
        <SupervisedToolApprovalBar
          label={`Waiting for you · ${waitingTool.bar}`}
          onReview={() => document.getElementById(`tool-approval-${waitingTool.id}`)?.scrollIntoView({ block: "center" })}
        />
      ) : null}
    </>
  );
}

/** Suggestions, the supervised-tool bar and the composer under the transcript. */
function WebChatComposerArea(props: WebChatConversationColumnProps) {
  const { sessionId, messages, grouped, busy, mobile, activeRunId, onAbortCurrent, composerProps, composerKey, draftRequest,
    onDraftConsumed, projectSetup, setupView, setupAnswer, submit } = props;
  const waitingTool = waitingToolApproval(grouped);
  return (
    <div data-chat-composer-area={composerProps.studio && !setupView ? "" : undefined} className={composerAreaClass(setupView, mobile)}>
      <WebChatComposerNotices show={mobile && !setupAnswer && !busy} messages={messages} waitingTool={waitingTool} submit={submit} />
      <ChatApprovalDock />
      <ChatInput
        {...composerProps}
        key={composerKey}
        {...transcriptComposerState(props, Boolean(waitingTool))}
        activeRunId={activeRunId}
        onAbortCurrent={onAbortCurrent}
        onSubmit={(text, files, options) => routeBtw(sessionId, text) ? Promise.resolve(true) : sendWithWebReply(sessionId, options, (prepared) => submit(text, files, prepared))}
        draftRequest={draftRequest}
        onDraftConsumed={onDraftConsumed}
        setupAnswer={setupAnswer}
        placeholder={projectSetup.placeholder}
      />
    </div>
  );
}

/** A Chat's transcript and composer, shared by the Chat window and the Studio Chat tab. */
export function WebChatConversationColumn(props: WebChatConversationColumnProps) {
  const { sessionId, messages, grouped, busy, composerProps, projectSetup, setupView, botTranscript, routineOrigin, routineApprovals, onOpenChat } = props;
  const { composer } = composerProps;
  const [submittingApprovalId, setSubmittingApprovalId] = useState<string | null>(null);
  // Figma 5.12: the side chat docks full height on the right, beside (never over) the transcript and composer.
  const [sideDock, setSideDock] = useState<HTMLDivElement | null>(null);
  return (
    // Studio docks the oldest waiting approval above the composer (Figma 4.2); the classic Chat keeps it inline.
    <ChatApprovalDockProvider studio={Boolean(composerProps.studio)} context={props.approvalContext} agent={props.approvalAgent}
      chatId={sessionId} readApprovalDiff={props.visible ? props.readApprovalDiff : undefined}>
    <div className="relative flex min-h-0 min-w-0 flex-1">
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      {/* The loaded transcript is paged, so its length can stay put after a send: key on the newest message too.
          The scope wraps the menu: the menu trigger's asChild child must stay the DOM-forwarding Conversation. */}
      <WebChatBranchingScope chatId={sessionId} refreshKey={`${messages.length}:${messages.at(-1)?.id ?? ""}`} onSendToMain={(text) => composer.setText(text)} sideDock={sideDock}>
      <ChatContextMenu chatId={sessionId} zIndex={SHELL_Z_INDEX.popover}>
      <Conversation className={setupView ? "min-h-0" : undefined}>
        <ConversationContent data-chat-thread={setupView ? undefined : ""} className={setupView
          ? `${PROJECT_SETUP_COLUMN_CLASS} justify-start gap-4 py-4`
          : "min-h-full justify-end gap-5 px-4 py-5 md:px-0 mx-auto w-full max-w-[720px]"}>
          {props.inPlanMode && !props.planReply && !setupView ? <ChatPlanModeNotice /> : null}
          {/* Figma 5.1: the global master chat's "Sees" row heads its thread (nothing for any other chat). */}
          <MasterChatSeesRow chatId={sessionId} />
          <WebForkProvenance chatId={sessionId ?? null} onOpenChat={onOpenChat} /><RoutineOriginApprovals state={routineOrigin} items={routineApprovals.earlier} notices={false} earlier />
          <BotTranscriptMessages groups={grouped}>{(group, groupIndex, scheduled) => {
            const id = group.type === "tool_group" ? group.messages[0]!.id : group.message.id;
            const inlineApprovals = routineApprovals.after.get(id);
            const review = inlineApprovals ? <div className="mt-5"><RoutineOriginApprovals state={routineOrigin} items={inlineApprovals} notices={false}/></div> : null;
            if (group.type === "tool_group") {
              return <div key={`tg-${id}`}><ToolCallGroup tools={group.messages} /><BotTranscriptRunState placement={botTranscript} index={groupIndex}/>{review}</div>;
            }
            const msg = group.message;
            // Native schedule prompts are private system input. Keep any anchored review and the reply.
            if (msg.scheduledMessage) return review;
            const setupControls = msg.id === projectSetup.messageId ? projectSetup.controls : null;
            const setupReply = setupControls && projectSetup.active && projectSetup.draft?.interview && msg.role === "assistant";
            return (
              <div key={msg.id} className="group/ws5msg">
                {msg.id === projectSetup.messageId ? projectSetup.note : null}
                <WebChatMessageBody column={props} msg={msg} scheduled={scheduled} setupReply={Boolean(setupReply)}
                  submittingApprovalId={submittingApprovalId} onApprovalSubmitting={setSubmittingApprovalId} />
                {setupControls ? <div className={setupReply ? undefined : "mt-2.5"}>{setupControls(setupReply ? msg.content : undefined)}</div> : null}
                {!setupControls && msg.role === "assistant" ? <WebReplyMeta meta={props.replyMeta?.(msg.id)} text={msg.content} /> : null}
                {!setupControls && (msg.role === "assistant" || msg.role === "user") ? <WebMessageActions messageId={msg.id} messageText={msg.content} role={msg.role} onOpenChat={onOpenChat} /> : null}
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
          <ChatBrowserRunsMount chatId={sessionId} retry={props.browserRetry} />
          {busy && <ChatBusyIndicator />}
          <RoutineOriginApprovals state={routineOrigin} items={routineApprovals.currentChanges} notices={false} label="Pending schedule changes" />
          <RoutineOriginApprovals state={routineOrigin} items={[]} />
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>
      </ChatContextMenu>
      </WebChatBranchingScope>

      <WebChatComposerArea {...props} />
    </div>
    <div ref={setSideDock} data-slot="side-chat-dock" className="flex min-h-0 shrink-0" />
    </div>
    </ChatApprovalDockProvider>
  );
}
