import {
  BotInteractionIdSchema, type CanonicalChatDetailResponse, type CanonicalChatQueuedTurn, type CanonicalChatRunSteeringResponse,
} from "@matrix-os/contracts";
import { isPrivateAutomationRequest } from "@matrix-os/ui/chat-scheduled-message";

import { activeChatRun } from "@/components/chat/chat-screen-state";

/** The most messages the computer holds in one chat's queue, those not shown here included. */
export const MAX_QUEUED_MESSAGES = 20;

export type QueuedTurnParts = CanonicalChatQueuedTurn["parts"];

/** The run a message can be added to while it works. */
export interface SteerTarget {
  runId: string;
  turnId: string;
}

/** A message waiting for its turn, as the list above the composer shows it. */
export interface QueuedMessage {
  id: string;
  /** Its words, or the name of what it carries when it has none. */
  label: string;
  /** Its words alone, for editing. */
  text: string;
  hasAttachments: boolean;
  editable: boolean;
  /** It could be added to a run that takes messages. */
  steerable: boolean;
}

const BOT_ANSWER_PREFIX = "req_answer_";
const UNSTEERABLE_RESOURCES: readonly string[] = ["agent", "chat", "organization_drive"];
// The computer queues these for itself, and does not let them into another run.
const AUTOMATIC_REQUEST = /^req_(routine|slack_summary)_/;

/** The computer fixed what this run or message may read, so nothing can be added or changed. */
function hasFixedContext(context: CanonicalChatQueuedTurn["context"]): boolean {
  return context?.routineCreation === "matrix" || context?.botChatSources !== undefined;
}

/** The working run, when it takes messages. Null when Steer would be refused, so it is not offered. */
export function steerTarget(detail: CanonicalChatDetailResponse | null): SteerTarget | null {
  const run = activeChatRun(detail);
  if (!run || run.capabilitySnapshot.steering !== "same_run" || hasFixedContext(run.context)) return null;
  return { runId: run.id, turnId: run.turnId };
}

/** Whether the person wrote it. Answers already given to an agent and automatic requests wait in the same queue. */
function isWrittenByPerson(turn: CanonicalChatQueuedTurn): boolean {
  const answersBot = turn.clientRequestId.startsWith(BOT_ANSWER_PREFIX)
    && BotInteractionIdSchema.safeParse(turn.clientRequestId.slice(BOT_ANSWER_PREFIX.length)).success;
  return !answersBot && !isPrivateAutomationRequest(turn.chatId, turn.clientRequestId);
}

function inOrder(turns: readonly CanonicalChatQueuedTurn[] = []): CanonicalChatQueuedTurn[] {
  return [...turns].sort((left, right) => left.position - right.position);
}

function textOf(parts: QueuedTurnParts): string {
  return parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

function labelOf(parts: QueuedTurnParts): string {
  for (const part of parts) {
    if (part.type === "text" && part.text.trim()) return part.text.trim();
    if (part.type === "attachment_reference") return part.label;
    if (part.type === "resource_reference") return part.resource.label;
    if (part.type === "invocation_reference") return part.invocation.invocation;
  }
  return "Queued message";
}

/** The person's waiting messages, next one first. */
export function queuedMessages(detail: CanonicalChatDetailResponse | null): QueuedMessage[] {
  return inOrder(detail?.queuedTurns).filter(isWrittenByPerson).map((turn) => {
    const editable = !hasFixedContext(turn.context);
    return {
      id: turn.id,
      label: labelOf(turn.parts),
      text: textOf(turn.parts),
      hasAttachments: turn.parts.some((part) => part.type === "attachment_reference"),
      editable,
      steerable: editable && !AUTOMATIC_REQUEST.test(turn.clientRequestId) && !turn.parts.some((part) => (
        part.type === "resource_reference" && UNSTEERABLE_RESOURCES.includes(part.resource.kind)
      )),
    };
  });
}

/** Two messages, next to each other on screen, that are to trade places: `first` goes behind `second`. */
export interface QueueSwap { first: string; second: string }

const shownIds = (turns: readonly CanonicalChatQueuedTurn[]) => inOrder(turns).filter(isWrittenByPerson).map((turn) => turn.id);

/** What moving a message one place means. Null at that end of the queue. */
export function queueSwap(
  turns: readonly CanonicalChatQueuedTurn[], queuedTurnId: string, direction: "up" | "down",
): QueueSwap | null {
  const shown = shownIds(turns);
  const index = shown.indexOf(queuedTurnId) - (direction === "up" ? 1 : 0);
  const [first, second] = [shown[index], shown[index + 1]];
  return first && second ? { first, second } : null;
}

/**
 * The whole queue's order with only these two changed, so that an order made on another device is
 * kept. `done` when nothing is left to trade, `apart` when they are not neighbours any more.
 */
export function swappedQueueOrder(turns: readonly CanonicalChatQueuedTurn[], { first, second }: QueueSwap): string[] | "done" | "apart" {
  const shown = shownIds(turns);
  const [front, back] = [shown.indexOf(first), shown.indexOf(second)];
  if (front < 0 || back < front) return "done";
  if (back !== front + 1) return "apart";
  return inOrder(turns).map(({ id }) => (id === first ? second : id === second ? first : id));
}

/** What a queued message says now, and its parts with new words. Null once it has left the queue. */
export function editOf(detail: CanonicalChatDetailResponse | null | undefined, queuedTurnId: string, text: string) {
  const turn = detail?.queuedTurns?.find((queued) => queued.id === queuedTurnId);
  return turn ? { now: textOf(turn.parts), parts: editedQueueParts(turn, text) } : null;
}

/** A queued message with new words. Null when it would be left empty. */
export function editedQueueParts(turn: CanonicalChatQueuedTurn, text: string): QueuedTurnParts | null {
  const words = text.trim();
  const firstText = Math.max(0, turn.parts.findIndex((part) => part.type === "text"));
  const parts = turn.parts.slice(0, firstText)
    .concat(words ? [{ type: "text", text: words }] : [])
    .concat(turn.parts.slice(firstText).filter((part) => part.type !== "text"));
  return parts.length > 0 ? parts : null;
}

/** The chat holds the message sent under this id: waiting in the queue, or started. */
export function hasArrived(detail: CanonicalChatDetailResponse, clientRequestId: string): boolean {
  return Boolean(detail.queuedTurns?.some((turn) => turn.clientRequestId === clientRequestId))
    || detail.turns.some((turn) => turn.clientRequestId === clientRequestId);
}

/** What was last in the chat when a message was sent into a run, and what the message said. */
export interface SteerEvidence {
  target: SteerTarget;
  parts: QueuedTurnParts;
  afterSeq: number;
}

/**
 * The run holds this message. A message in a chat does not say which request
 * brought it, so it is known by its run, its content and having come since.
 */
export function hasSteeredMessage(detail: CanonicalChatDetailResponse, { target, parts, afterSeq }: SteerEvidence): boolean {
  const content = JSON.stringify(parts);
  return detail.messages.some((message) => (
    message.role === "user" && message.seq > afterSeq && message.runId === target.runId && message.turnId === target.turnId
      && JSON.stringify(message.parts) === content
  ));
}

export function lastMessageSeq(detail: CanonicalChatDetailResponse): number {
  return detail.messages.reduce((last, message) => Math.max(last, message.seq), 0);
}

// The changes below show what the computer has just accepted, until the chat
// is read again. They leave the revision alone, so the chat's next event still
// applies on top, and change nothing when a newer chat already includes them.

export function withQueuedTurn(detail: CanonicalChatDetailResponse, turn: CanonicalChatQueuedTurn): CanonicalChatDetailResponse {
  if (hasArrived(detail, turn.clientRequestId)) return detail;
  return { ...detail, queuedTurns: [...(detail.queuedTurns ?? []), turn] };
}

export function withUpdatedQueuedTurn(detail: CanonicalChatDetailResponse, turn: CanonicalChatQueuedTurn): CanonicalChatDetailResponse {
  return { ...detail, queuedTurns: detail.queuedTurns?.map((queued) => (queued.id === turn.id ? turn : queued)) };
}

export function withoutQueuedTurn(detail: CanonicalChatDetailResponse, queuedTurnId: string): CanonicalChatDetailResponse {
  if (!detail.queuedTurns?.some((turn) => turn.id === queuedTurnId)) return detail;
  return {
    ...detail,
    queuedTurns: inOrder(detail.queuedTurns).filter((turn) => turn.id !== queuedTurnId)
      .map((turn, index) => ({ ...turn, position: index + 1 })),
  };
}

/** The queue in this order. Unchanged when the order is not of exactly the messages in it. */
export function withQueueOrder(detail: CanonicalChatDetailResponse, order: readonly string[]): CanonicalChatDetailResponse {
  const turns = detail.queuedTurns ?? [];
  if (turns.length !== order.length || !turns.every((turn) => order.includes(turn.id))) return detail;
  return { ...detail, queuedTurns: inOrder(turns.map((turn) => ({ ...turn, position: order.indexOf(turn.id) + 1 }))) };
}

export function withSteeredMessage(
  detail: CanonicalChatDetailResponse, { message }: CanonicalChatRunSteeringResponse, queuedTurnId?: string,
): CanonicalChatDetailResponse {
  const next = queuedTurnId ? withoutQueuedTurn(detail, queuedTurnId) : detail;
  if (next.messages.some((existing) => existing.id === message.id)) return next;
  return { ...next, messages: [...next.messages, message].sort((left, right) => left.seq - right.seq) };
}
