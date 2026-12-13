import { canonicalChatFollowUp, canonicalChatToolActivities, canonicalChatInputs, canonicalChatApprovals, canonicalChatTerminalNotices, canonicalAssistantOutputMessages, type CanonicalChatDetailResponse, type CanonicalChatSafeError, type CanonicalProviderDriverKind, CanonicalChatSafeErrorSchema, CanonicalProviderDriverKindSchema } from "@matrix-os/contracts";
import { projectSetupDetailPresentation, routineReceiptMessage, slackReviewFailureNotice, slackRuleReceiptMessage } from "@matrix-os/ui";
import type { ChatMessage } from "./chat";
import { projectCanonicalMessages } from "./canonical-chat-client";
import { isNativeScheduledInput, isPrivateAutomationInput, isSlackReviewInput, isSlackSummaryInput, nativeScheduledMessage } from "@matrix-os/ui/chat-scheduled-message";

/** Keep terminal outcomes attached to their turn, using only safe fixed copy. */
export function projectCanonicalTranscript(detail: CanonicalChatDetailResponse): ChatMessage[] {
  detail = projectSetupDetailPresentation({ ...detail, messages: canonicalAssistantOutputMessages(detail.messages) }, null);
  const messages = projectCanonicalMessages(detail.messages);
  const followUp = canonicalChatFollowUp(detail);
  const contextsByTurn = Object.fromEntries(detail.runs.filter((run) => run.context).map((run) => [run.turnId, run.context]));
  const sourceById = Object.fromEntries(detail.messages.map((message) => [message.id, message]));
  const automationContext = { chatId: detail.record?.chat.id, turns: detail.turns };
  for (const message of messages) {
    if (followUp?.messageId === message.id) message.suggestedFollowUp = followUp.text;
    const source = sourceById[message.id];
    const scheduled = source && nativeScheduledMessage(source, { ...automationContext, runs: detail.runs });
    if (scheduled) message.scheduledMessage = scheduled;
    const receipt = source && routineReceiptMessage(source, detail.record?.chat.id);
    if (receipt) message.routineReceipt = receipt;
    const slackReceipt = source && slackRuleReceiptMessage(source, detail.record?.chat.id);
    if (slackReceipt) message.slackRuleReceipt = slackReceipt;
    const context = source?.turnId ? contextsByTurn[source.turnId] : undefined;
    if (source?.role === "user" && context) message.metadata = { ...message.metadata, chatRunContext: context };
    const turn=detail.turns.find(turn=>turn.inputMessageId===source?.id&&turn.chatId===source.chatId);
    if(source?.role==="user"&&turn)message.metadata={...message.metadata,routineRequestId:turn.clientRequestId};
    if (source?.role === "assistant" && source.state === "committed") {
      const replyTurn = detail.turns.find(turn => turn.id === source.turnId && turn.chatId === source.chatId);
      const input = replyTurn?.inputMessageId && sourceById[replyTurn.inputMessageId];
      if (replyTurn && input && isSlackSummaryInput(input, replyTurn, automationContext.chatId)) {
        message.metadata = { ...message.metadata, automaticSlackSummary: true };
      }
    }
  }
  for (const run of detail.runs) {
    const anchors = runActivityAnchors(run.id, detail.activities);
    const runMessages = messages.filter((message) => message.role === "assistant" && !message.tool && message.requestId === run.id);
    const tools = canonicalChatToolActivities(run, detail.activities).map((activity) => ({
      anchor: anchors.tools.get(activity.id),
      message: {
        id: `${run.id}:tool:${activity.id}`, role: "system", requestId: run.id,
        tool: activity.label, toolDisplay: activity,
        content: `${activity.state === "running" ? "Using" : "Used"} ${activity.label}`,
        timestamp: Date.parse(run.startedAt ?? run.createdAt),
        ...(run.completedAt ? { metadata: { runCompletedAt: Date.parse(run.completedAt) } } : {}),
      } satisfies ChatMessage,
    }));
    // The tail of a run that hasn't finished is live work: its group reads "Working for …" between tool calls.
    const markLive = (rows: ChatMessage[]) => { if (!run.completedAt) for (const row of rows) row.metadata = { ...row.metadata, runActive: true }; };
    if (runMessages.length === 0) {
      markLive(tools.map((tool) => tool.message));
      const nextMessage = detail.messages.find((message) => message.role === "user" && message.seq > (detail.turns.find((turn) => turn.id === run.turnId)?.baseMessageSeq ?? 0) + 1);
      const index = nextMessage ? messages.findIndex((message) => message.id === nextMessage.id) : -1;
      messages.splice(index < 0 ? messages.length : index, 0, ...tools.map((tool) => tool.message));
      continue;
    }
    // Place each tool before the first text block that started at or after it,
    // so "3 tools, text, 5 tools, text" renders as separate groups between text.
    const textAnchors = runMessages.map((message) => anchors.messages.get(message.id) ?? { time: message.timestamp });
    const before = new Map<string, ChatMessage[]>();
    const after: ChatMessage[] = [];
    for (const tool of tools) {
      const textIndex = tool.anchor
        ? textAnchors.findIndex((anchor) => compareAnchors(anchor, tool.anchor!) >= 0)
        : runMessages.length - 1;
      if (textIndex < 0) after.push(tool.message);
      else before.set(runMessages[textIndex].id, [...(before.get(runMessages[textIndex].id) ?? []), tool.message]);
    }
    for (const [messageId, group] of before) {
      messages.splice(messages.findIndex((message) => message.id === messageId), 0, ...group);
    }
    markLive(after);
    if (after.length) {
      messages.splice(messages.findIndex((message) => message.id === runMessages.at(-1)!.id) + 1, 0, ...after);
    }
  }
  for (const approval of canonicalChatApprovals(detail)) {
    const existing = messages.find(message => message.id === approval.id);
    if (existing) {
      existing.metadata = { ...existing.metadata, canonicalApproval: approval };
      continue;
    }
    const index = approval.beforeMessageId ? messages.findIndex(message => message.id === approval.beforeMessageId) : -1;
    messages.splice(index < 0 ? messages.length : index, 0, {
      id: approval.id, role: "system", requestId: approval.runId,
      content: approval.title, timestamp: approval.timestamp,
      metadata: { canonicalApproval: approval },
    });
  }
  for (const input of canonicalChatInputs(detail)) {
    const index = input.beforeMessageId ? messages.findIndex(message => message.id === input.beforeMessageId) : -1;
    messages.splice(index < 0 ? messages.length : index, 0, {
      id: input.id, role: "system", requestId: input.runId,
      content: input.title, timestamp: input.timestamp,
      metadata: { canonicalInput: input },
    });
  }
  for (const notice of canonicalChatTerminalNotices(detail)) {
    const turn = detail.turns.find(turn => turn.id === notice.turnId);
    const source = turn && sourceById[turn.inputMessageId];
    const automaticReviewFailure = notice.failed && turn && source
      && isSlackReviewInput(source, turn, automationContext.chatId);
    const nextIndex = notice.beforeMessageId ? messages.findIndex((message) => message.id === notice.beforeMessageId) : -1;
    messages.splice(nextIndex < 0 ? messages.length : nextIndex, 0, {
      id: notice.id, role: "system", requestId: notice.runId,
      content: automaticReviewFailure ? slackReviewFailureNotice.detail : notice.text, timestamp: notice.timestamp,
      ...(automaticReviewFailure ? { slackRuleReceipt: slackReviewFailureNotice }
        : notice.failed ? { metadata: {
          ...(notice.code ? { canonicalFailureCode: notice.code } : {}),
          canonicalFailure: {
            ...(notice.error ? { error: notice.error } : {}), turnId: notice.turnId,
            instanceId: notice.instanceId, driverKind: notice.driverKind, allowRetry: notice.latestTurn,
          } satisfies CanonicalFailureNoticeInput,
        } } : {}),
    });
  }
  return messages.filter(message => {
    const source = sourceById[message.id];
    // Anchored native rows are suppressed by the transcript. Older rows may no longer carry the original Run.
    return !source || (!isPrivateAutomationInput(source, automationContext)
      && (message.scheduledMessage !== undefined || !isNativeScheduledInput(source, automationContext)));
  });
}

/** Inputs a renderer needs to present a failed Run with the shared failure derivation. */
export type CanonicalFailureNoticeInput = {
  error?: CanonicalChatSafeError;
  turnId: string;
  instanceId: string;
  driverKind: CanonicalProviderDriverKind;
  /** Retry is offered only for the latest turn, as on Electron Desktop. */
  allowRetry: boolean;
};

/** Reads the projected failure inputs back; anything malformed renders as the generic failure. */
export function canonicalFailureInput(message: ChatMessage): CanonicalFailureNoticeInput | null {
  const value = message.metadata?.canonicalFailure;
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Partial<Record<keyof CanonicalFailureNoticeInput, unknown>>;
  const driverKind = CanonicalProviderDriverKindSchema.safeParse(candidate.driverKind);
  if (typeof candidate.turnId !== "string" || typeof candidate.instanceId !== "string" || !driverKind.success) return null;
  const error = CanonicalChatSafeErrorSchema.safeParse(candidate.error);
  return {
    turnId: candidate.turnId, instanceId: candidate.instanceId, driverKind: driverKind.data,
    allowRetry: candidate.allowRetry === true, ...(error.success ? { error: error.data } : {}),
  };
}

type ActivityAnchor = { sequence?: number; time: number };

function compareAnchors(left: ActivityAnchor, right: ActivityAnchor): number {
  if (left.sequence !== undefined && right.sequence !== undefined) return left.sequence - right.sequence;
  return left.time - right.time;
}

/** First position of each tool call and streamed text block within one run. */
function runActivityAnchors(runId: string, activities: CanonicalChatDetailResponse["activities"]) {
  const tools = new Map<string, ActivityAnchor>();
  const messages = new Map<string, ActivityAnchor>();
  const keep = (map: Map<string, ActivityAnchor>, key: string, anchor: ActivityAnchor) => {
    const current = map.get(key);
    if (!current || compareAnchors(anchor, current) < 0) map.set(key, anchor);
  };
  for (const activity of activities) {
    if (activity.runId !== runId) continue;
    const anchor = { ...(activity.sequence !== undefined ? { sequence: activity.sequence } : {}), time: Date.parse(activity.occurredAt) };
    if (activity.type === "tool.progress") keep(tools, activity.toolCallId, anchor);
    else if (activity.type === "agent.activity") keep(tools, activity.activityId, anchor);
    else if (activity.type === "assistant.delta") keep(messages, activity.messageId, anchor);
  }
  return { tools, messages };
}
