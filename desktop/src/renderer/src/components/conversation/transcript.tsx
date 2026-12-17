import { PROJECT_SETUP_COLUMN_CLASS, BrowserPermissionCard, useRoutineMessageState, routineMessageTimeline, RoutineOccurrenceMessage, RoutineMessageReadNotice, type RoutineOccurrence } from "@matrix-os/ui";
import { ConversationNotice } from "./notice";
import { RoutineReceipt, BotRunMessageBody, BotUnassignedMessageBody, ChatContextReceipt, CanonicalChatInputForm, SupervisedToolApprovalCard } from "@matrix-os/ui";
import { UserMessage } from "./user-message";
import {
  ChevronRight,
} from "@renderer/lib/hugeicons";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Conversation,
  ConversationContent,
  ConversationItem,
} from "./conversation";
import { ConversationActivityGroup } from "./activity";
import { RequestApprovalOutcome, RequestStatusIcon } from "./request-outcome";
import { Marker, MarkerContent } from "./marker";
import { conversationTurnVisibility } from "./turn-visibility";
import { ResponseMessage } from "./response-message";
import type {
  ConversationActionPresentation,
  ConversationPresentationCallbacks,
  ConversationRequestPresentation,
  ConversationTurnPresentation,
  ConversationWorkPresentation,
  ConversationTurnTimelinePresentation,
} from "./presentation";
import { supervisedToolApproval, type SupervisedToolApproval } from "@matrix-os/contracts";
import { offeredApprovalAction, offeredBrowserApprovalAction } from "./approval-actions";

type ProjectSetupTranscript = {
  messageId?: string | null;
  note: ReactNode;
  controls: ((replyText?: string) => ReactNode) | null;
  compactReply: boolean;
};

function formatTurnDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${totalSeconds}s`;
}

function TurnReceipt({
  startedAt,
  endedAt,
  active,
  expanded,
  canToggle,
  onToggle,
}: {
  startedAt: number;
  endedAt: number;
  active: boolean;
  expanded: boolean;
  canToggle: boolean;
  onToggle: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, [active]);

  const elapsed = active ? now - startedAt : endedAt - startedAt;
  const label = `${active ? "Working" : "Worked"} for ${formatTurnDuration(elapsed)}`;
  return (
    <ConversationItem messageId={`receipt:${startedAt}`} className="mb-3">
      <Marker variant="border" className="min-h-10 pb-1">
        {canToggle ? (
          <button
            type="button"
            aria-label={label}
            aria-expanded={expanded}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-md py-1 pr-1 font-medium hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            onClick={onToggle}
          >
            <MarkerContent>{label}</MarkerContent>
            <ChevronRight
              size={15}
              aria-hidden
              className={`shrink-0 transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
            />
          </button>
        ) : (
          <MarkerContent className="font-medium">{label}</MarkerContent>
        )}
      </Marker>
    </ConversationItem>
  );
}

function supervisedToolView(request: ConversationRequestPresentation): SupervisedToolApproval | null {
  if (request.requestKind !== "approval") return null;
  return supervisedToolApproval({
    title: request.label,
    description: request.detail,
    pending: request.state === "waiting",
    decision: request.decision,
    reason: request.reason,
    allowedDecisions: (request.actions ?? []).flatMap((action) => action.kind === "approval" ? [action.decision] : []),
  });
}

function SupervisedToolRequest({
  request,
  tool,
  pending,
  callbacks,
  perform,
}: {
  request: ConversationRequestPresentation;
  tool: SupervisedToolApproval;
  pending: boolean;
  callbacks: ConversationPresentationCallbacks;
  perform: (action: ConversationActionPresentation) => Promise<void>;
}) {
  // Same gate as the generic request view: no active buttons for a viewer who cannot act.
  const canAct = (["approve", "decline"] as const).some((decision) => offeredApprovalAction(request, callbacks, decision));
  return (
    <ConversationItem messageId={`request:${request.id}`}>
      <SupervisedToolApprovalCard
        approval={tool}
        anchorId={`tool-approval-${request.requestId}`}
        submitting={pending}
        permissionMode={callbacks.permissionMode}
        onPermissionMode={callbacks.onPermissionMode}
        onTryAgain={callbacks.onTryAgain}
        onDecision={canAct ? (decision) => {
          const action = offeredApprovalAction(request, callbacks, decision);
          if (action) void perform(action);
        } : undefined}
      />
    </ConversationItem>
  );
}

function useRequestAction(callbacks: ConversationPresentationCallbacks) {
  const [pending, setPending] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const activeAction = useRef<symbol | null>(null);
  const perform = async (action: ConversationActionPresentation, input?: string) => {
    if (!callbacks.performAction || activeAction.current) return;
    const actionToken = Symbol("conversation-request-action");
    activeAction.current = actionToken;
    setPending(true);
    setActionFailed(false);
    try {
      await callbacks.performAction(action, input);
    } catch (error) {
      console.warn("[conversation] request action failed:", error instanceof Error ? error.name : "UnknownError");
      setActionFailed(true);
    } finally {
      if (activeAction.current === actionToken) {
        activeAction.current = null;
        setPending(false);
      }
    }
  };
  return { pending, actionFailed, perform };
}

function Request({
  request,
  callbacks,
}: {
  request: ConversationRequestPresentation;
  callbacks: ConversationPresentationCallbacks;
}) {
  const [answer, setAnswer] = useState("");
  const { pending, actionFailed, perform } = useRequestAction(callbacks);
  const availableActions = (request.actions ?? []).filter((action) => (
    callbacks.performAction && (!callbacks.canPerformAction || callbacks.canPerformAction(action))
  ));
  const inputAction = availableActions.find((action) => action.kind === "input");
  const label = `${request.requestKind === "approval" ? "Approval" : "Input"} ${request.state === "waiting" ? "required" : "resolved"}: ${request.label}`;
  if (request.browserApproval) return <ConversationItem messageId={`request:${request.id}`}>
    <BrowserPermissionCard chatId={callbacks.browserChatId} approval={request.browserApproval} client={callbacks.browserPermissions} onOpenPermissionMode={callbacks.openPermissionMode}
      onDecision={offeredBrowserApprovalAction(request, callbacks, "allow_once") || offeredBrowserApprovalAction(request, callbacks, "not_now")
        ? async choice => {
          const action = offeredBrowserApprovalAction(request, callbacks, choice);
          if (!action || !callbacks.performAction) throw new Error("Approval unavailable");
          await callbacks.performAction(action);
        } : undefined}/>
  </ConversationItem>;
  if (request.input) return (
    <ConversationItem messageId={`request:${request.id}`}>
      <CanonicalChatInputForm request={request.input} onSubmit={callbacks.submitInput
        ? answer => callbacks.submitInput!(request.input!.runId, request.input!.requestId, answer)
        : undefined} />
    </ConversationItem>
  );
  const tool = supervisedToolView(request);
  if (tool) return <SupervisedToolRequest request={request} tool={tool} pending={pending} callbacks={callbacks} perform={perform} />;
  return (
    <ConversationItem messageId={`request:${request.id}`}>
      <div
        role="group"
        aria-label={label}
        className="max-w-[620px] rounded-xl border p-3"
        style={{ borderColor: "var(--border-default)", background: "var(--bg-sunken)" }}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <RequestStatusIcon request={request} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium">{request.label}</p>
              {request.risk ? (
                <span className="rounded-full border px-1.5 py-0.5 text-[10px] uppercase tracking-wide" style={{ borderColor: "var(--border-default)", color: "var(--text-tertiary)" }}>
                  {request.risk} risk
                </span>
              ) : null}
            </div>
            {request.detail ? <p className="mt-1 whitespace-pre-wrap text-sm" style={{ color: "var(--text-secondary)" }}>{request.detail}</p> : null}
            <RequestApprovalOutcome request={request} />
            {request.state === "waiting" && inputAction ? (
              <form
                className="mt-2 flex min-w-0 gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (answer.trim()) void perform(inputAction, answer.trim());
                }}
              >
                <input
                  aria-label={`Answer ${request.label}`}
                  value={answer}
                  disabled={pending}
                  className="h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-sm outline-none focus:border-[var(--accent)]"
                  style={{ borderColor: "var(--border-default)" }}
                  onChange={(event) => setAnswer(event.currentTarget.value)}
                />
                <button
                  type="submit"
                  disabled={pending || answer.trim().length === 0}
                  className="rounded-md bg-[var(--accent)] px-2.5 text-xs font-medium text-[var(--text-on-accent)] disabled:opacity-50"
                >
                  {inputAction.label}
                </button>
              </form>
            ) : null}
            {request.state === "waiting" && request.requestKind === "approval" && availableActions.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-2">
                {availableActions.map((action) => (
                  <button
                    key={action.kind === "approval" ? action.decision : action.label}
                    type="button"
                    aria-label={`${action.label} ${request.label}`}
                    disabled={pending}
                    className="rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
                    style={{ borderColor: "var(--border-default)" }}
                    onClick={() => void perform(action, undefined)}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            ) : null}
            {actionFailed ? <p role="alert" className="mt-1 text-xs">The action failed. Try again.</p> : null}
          </div>
        </div>
      </div>
    </ConversationItem>
  );
}

function PresentationItem({
  item,
  callbacks,
  showMetadata = false,
  streaming = false,
  animateOnMount = false,
  bubble,
}: {
  item: ConversationWorkPresentation;
  callbacks: ConversationPresentationCallbacks;
  showMetadata?: boolean;
  streaming?: boolean;
  animateOnMount?: boolean;
  bubble?: boolean;
}) {
  if (item.kind === "activity-group") {
    return (
      <ConversationItem messageId={item.id}>
        <ConversationActivityGroup activities={item.activities} callbacks={callbacks} />
      </ConversationItem>
    );
  }
  if (item.kind === "notice") return <ConversationNotice notice={item} callbacks={callbacks} />;
  if (item.kind === "request") return <Request request={item} callbacks={callbacks} />;
  return (
    <ResponseMessage
      message={item}
      callbacks={callbacks}
      showMetadata={showMetadata}
      streaming={streaming}
      animateOnMount={animateOnMount}
      bubble={bubble}
    />
  );
}

function ConversationTurn({
  turn,
  callbacks,
  initialFinalIds,
  visibility,
  onToggle,
  scheduled,
  scheduledEvents=[],
  projectSetup,
}: {
  turn: ConversationTurnPresentation;
  callbacks: ConversationPresentationCallbacks;
  initialFinalIds: ReadonlySet<string>;
  visibility: ReturnType<typeof conversationTurnVisibility>;
  onToggle: () => void;
  scheduled?: RoutineOccurrence;
  scheduledEvents?:RoutineOccurrence[];
  projectSetup?: ProjectSetupTranscript;
}) {
  const rootKind = turn.executionRoot?.kind;
  const rootProjectId = turn.executionRoot && turn.executionRoot.kind !== "bot_workspace" ? turn.executionRoot.projectId : undefined;
  const rootBotId = turn.executionRoot?.kind === "bot_workspace" ? turn.executionRoot.botId : undefined;
  const rootWorktreeId = turn.executionRoot?.kind === "worktree" ? turn.executionRoot.worktreeId : undefined;
  const appRoot = useMemo(() => rootKind === "bot_workspace" && rootBotId
    ? { kind: rootKind, botId: rootBotId }
    : rootKind && rootKind !== "bot_workspace" && rootProjectId
      ? rootKind === "worktree" ? { kind: rootKind, projectId: rootProjectId, worktreeId: rootWorktreeId! } : { kind: rootKind, projectId: rootProjectId }
      : undefined, [rootKind, rootProjectId, rootWorktreeId, rootBotId]);
  const resolveRunApp = useCallback((path: string) => callbacks.resolveApp?.(path, appRoot) ?? null, [callbacks.resolveApp, appRoot]);
  const openRunApp = useCallback((path: string) => callbacks.openApp?.(path, appRoot) ?? false, [callbacks.openApp, appRoot]);
  const scopedCallbacks: ConversationPresentationCallbacks = {
    ...callbacks,
    ...(turn.executionRoot && callbacks.openFile ? { openFile: (path) => callbacks.openFile!(path, turn.executionRoot) } : {}),
    ...(turn.executionRoot && callbacks.loadFileImage ? { loadFileImage: (path) => callbacks.loadFileImage!(path, turn.executionRoot) } : {}),
    ...(turn.executionRoot && callbacks.fileImageKey ? { fileImageKey: (path) => callbacks.fileImageKey!(path, turn.executionRoot) } : {}),
    ...(callbacks.resolveApp ? { resolveApp: resolveRunApp } : {}),
    ...(callbacks.openApp ? { openApp: openRunApp } : {}),
  };
  if(turn.routineReceipt)return <RoutineReceipt {...turn.routineReceipt} sourceChatId={callbacks.browserChatId} onOpenChat={callbacks.openChat}/>;
  const hasWork = turn.work.length > 0;
  const timeline = turn.timeline;
  const setupReply = projectSetup?.messageId
    && (projectSetup.messageId === turn.final?.id || projectSetup.messageId === turn.user?.id)
    ? projectSetup : undefined;
  const compactReply = setupReply?.controls && setupReply.compactReply && !scheduledEvents.length
    && turn.final?.kind === "message" && turn.final.role === "assistant" && turn.final.id === setupReply.messageId
    ? turn.final.markdown : undefined;
  const summaryReply = turn.automaticSlackSummary && !turn.active && turn.final?.kind === "message";
  const replyOnly = summaryReply && !turn.userFollowups?.length
    && !turn.work.some(item => item.kind === "request" || item.kind === "notice");
  const turnVisibility = replyOnly ? conversationTurnVisibility(turn, false) : visibility;
  const { showWork, visibleWork, visibleTimeline, pendingRequestIds, partialCopyMessageId } = turnVisibility;
  return (
    <>
      {turn.user?.scheduledMessage ? null : scheduled && scheduled.fire.attempts > 0 ? (
        scheduled.fire.status === "completed" ? null : <RoutineOccurrenceMessage occurrence={scheduled}/>
      ) : turn.user ? <UserMessage message={turn.user} callbacks={scopedCallbacks} /> : null}
      <ChatContextReceipt context={turn.runContext} />
      <div data-agent-message-body={turn.id} className="min-w-0">
      {!replyOnly && !turn.skipWorkReceipt && (hasWork || turn.active || (turn.final && !turn.standalone && (!projectSetup || !!turn.runIds?.length))) ? (
        <TurnReceipt
          startedAt={turn.startedAt}
          endedAt={turn.endedAt}
          active={turn.active}
          expanded={showWork}
          canToggle={!turn.active && hasWork}
          onToggle={onToggle}
        />
      ) : null}
      {scheduledEvents.length?<ScheduledTurnContent turn={turn} callbacks={scopedCallbacks} visibility={turnVisibility} occurrences={scheduledEvents} initialFinalIds={initialFinalIds} bubble={summaryReply}/>:<>{timeline ? (
        visibleTimeline && visibleTimeline.length > 0 ? (
          <div data-turn-timeline className="flex min-w-0 flex-col gap-0.5">
            {visibleTimeline.map((entry) => entry.kind === "user-followup"
              ? <UserMessage key={entry.message.id} message={entry.message} callbacks={scopedCallbacks} />
              : <PresentationItem key={entry.item.id} item={entry.item} callbacks={scopedCallbacks}
                  showMetadata={entry.item.id === partialCopyMessageId} />)}
          </div>
        ) : null
      ) : visibleWork.length > 0 ? (
        <div data-work-items className="flex min-w-0 flex-col gap-0.5">
          {visibleWork.map((item) => (
            <PresentationItem key={item.id} item={item} callbacks={scopedCallbacks}
              showMetadata={item.id === partialCopyMessageId} />
          ))}
        </div>
      ) : null}
      {!timeline ? turn.userFollowups?.map((message) => (
        <UserMessage key={message.id} message={message} callbacks={scopedCallbacks} />
      )) : null}
      {setupReply?.note}
      {turn.final && compactReply === undefined ? (
        <PresentationItem
          item={turn.final}
          callbacks={scopedCallbacks}
          bubble={summaryReply}
          showMetadata={!turn.active && !setupReply}
          streaming={turn.active}
          animateOnMount={
            turn.active && !initialFinalIds.has(turn.final.id)
            && !(turn.final.kind === "message" && turn.final.wasStreamed)
          }
        />
      ) : null}</>}
      {setupReply?.controls ? (
        <div className={compactReply === undefined ? "mt-2.5" : undefined}>{setupReply.controls(compactReply)}</div>
      ) : null}
      <BotRunMessageBody runIds={turn.runIds ?? []} requestIds={pendingRequestIds}/>
      </div>
    </>
  );
}

/** Interleave neutral saved events within a long turn without changing its ordinary rendering path. */
function ScheduledTurnContent({turn,callbacks,visibility,occurrences,initialFinalIds,bubble}:{turn:ConversationTurnPresentation;callbacks:ConversationPresentationCallbacks;visibility:ReturnType<typeof conversationTurnVisibility>;occurrences:RoutineOccurrence[];initialFinalIds:ReadonlySet<string>;bubble?:boolean}){
  const {visibleWork,visibleTimeline,partialCopyMessageId}=visibility;
  const body:Array<ConversationTurnTimelinePresentation&{final?:boolean}>=turn.timeline?visibleTimeline??[]:[
    ...visibleWork.map(item=>({kind:"work" as const,item})),...(turn.userFollowups??[]).map(message=>({kind:"user-followup" as const,message})),
  ];
  const flow=[...body,...(turn.final?[{kind:"work" as const,item:turn.final,final:true}]:[])];
  return <>{routineMessageTimeline(flow,occurrences,()=>undefined,row=>row.kind==="user-followup"?row.message.timestamp:row.item.timestamp??turn.startedAt).map(row=>{
    if(row.kind==="occurrence")return <RoutineOccurrenceMessage key={`scheduled:${row.occurrence.fire.fireId}`} occurrence={row.occurrence}/>;
    const entry=row.value;
    return entry.kind==="user-followup"?<UserMessage key={entry.message.id} message={entry.message} callbacks={callbacks}/>
      :<PresentationItem key={entry.item.id} item={entry.item} callbacks={callbacks} showMetadata={entry.final?!turn.active:entry.item.id===partialCopyMessageId}
        bubble={entry.final&&bubble} streaming={entry.final&&turn.active} animateOnMount={Boolean(entry.final&&turn.active&&!initialFinalIds.has(entry.item.id)&&!(entry.item.kind==="message"&&entry.item.wasStreamed))}/>;
  })}</>;
}

export function ConversationTranscript({
  turns,
  callbacks,
  beforeTurns,
  renderAfterTurn,
  afterTurns,
  projectSetup,
}: {
  turns: ConversationTurnPresentation[];
  callbacks: ConversationPresentationCallbacks;
  beforeTurns?: ReactNode;
  renderAfterTurn?: (turnId: string) => ReactNode;
  afterTurns?: ReactNode;
  projectSetup?: ProjectSetupTranscript;
}) {
  const routines=useRoutineMessageState();
  const [initialFinalIds] = useState(() => new Set(
    turns.flatMap((turn) => turn.final ? [turn.final.id] : []),
  ));
  const [turnExpansion, setTurnExpansion] = useState<Record<string, boolean>>(() => Object.fromEntries(
    turns.map(turn => [turn.id, turn.expandedByDefault ?? false]),
  ));
  const visibleTurns = turns.map(turn => {
    const expanded = (Object.hasOwn(turnExpansion, turn.id) ? turnExpansion[turn.id] : turn.expandedByDefault) ?? false;
    return { turn, visibility: conversationTurnVisibility(turn, expanded) };
  });
  const toggleTurn = (turnId: string) => setTurnExpansion(current => Object.fromEntries(turns.map(turn => {
    const expanded = (Object.hasOwn(current, turn.id) ? current[turn.id] : turn.expandedByDefault) ?? false;
    // Evict removed turns on interaction so expansion state stays bounded by this transcript.
    return [turn.id, turn.id === turnId ? !expanded : expanded];
  })));
  const nested:RoutineOccurrence[][]=visibleTurns.map(()=>[]);
  const rows=routineMessageTimeline(visibleTurns,routines?.occurrences??[],row=>row.turn.user?row.turn.routineRequestId:undefined,row=>row.turn.user?.timestamp??row.turn.startedAt).filter(row=>{
    if(row.kind!=="occurrence")return true;
    if (row.occurrence.fire.status === "completed") return false;
    const at=Date.parse(row.occurrence.fire.scheduledFor);
    const index=visibleTurns.findIndex(({turn})=>(turn.user?.timestamp??turn.startedAt)<=at&&at<=(turn.active?Date.now():turn.endedAt));
    if(index<0)return true;
    nested[index]!.push(row.occurrence);return false;
  });
  return (
    <Conversation>
      <ConversationContent className={projectSetup ? `${PROJECT_SETUP_COLUMN_CLASS} justify-start gap-4 py-4 sm:px-4 lg:px-4` : "justify-end pt-8 sm:pt-12"}>
        {beforeTurns}
        {rows.map(row => row.kind === "occurrence" ? <RoutineOccurrenceMessage key={`scheduled:${row.occurrence.fire.fireId}`} occurrence={row.occurrence}/> : (
          <Fragment key={row.value.turn.id}>
            <ConversationTurn
              turn={row.value.turn}
              callbacks={callbacks}
              initialFinalIds={initialFinalIds}
              visibility={row.value.visibility}
              scheduled={row.occurrence}
              scheduledEvents={nested[visibleTurns.indexOf(row.value)]}
              projectSetup={projectSetup}
              onToggle={() => toggleTurn(row.value.turn.id)}
            />
            {renderAfterTurn?.(row.value.turn.id)}
          </Fragment>
        ))}
        <BotUnassignedMessageBody runIds={turns.flatMap(turn => turn.runIds ?? [])}
          requestIds={visibleTurns.flatMap(({ visibility }) => visibility.pendingRequestIds)}/>
        <RoutineMessageReadNotice/>
        {projectSetup?.controls && !turns.some(turn => turn.final?.id === projectSetup.messageId || turn.user?.id === projectSetup.messageId) ? (
          <p role="status" className="text-sm text-[var(--text-secondary)]">
            {turns.length === 0 ? "Preparing the first question…" : "Updating project setup…"}
          </p>
        ) : null}
        {afterTurns}
      </ConversationContent>
    </Conversation>
  );
}
