import type { CanonicalChatDetailResponse, CanonicalQueueChatTurnRequest } from "@matrix-os/contracts";

import { activeChatRun } from "@/components/chat/chat-screen-state";
import {
  hasArrived,
  hasSteeredMessage,
  MAX_QUEUED_MESSAGES,
  withoutQueuedTurn,
  withQueuedTurn,
  withQueueOrder,
  withSteeredMessage,
  withUpdatedQueuedTurn,
  type QueuedTurnParts,
  type SteerEvidence,
  type SteerTarget,
} from "@/lib/chat-queue";
import { admitChatTurn, fetchChatDetail } from "@/lib/requests/canonical-chat";
import {
  deleteQueuedTurn,
  queueChatTurn,
  reorderQueuedTurns,
  steerChatRun,
  SteerNotDeliveredError,
  steerQueuedTurn,
  updateQueuedTurn,
} from "@/lib/requests/chat-queue";
import { AuthenticatedRequestError, type RequestToken } from "@/lib/requests/http";

// A message can find the run ended, and then another already started. Past
// this many turns of that kind, something else is wrong.
const MAX_SEND_TRIES = 4;
// The computer takes a change to the queue only at the chat's newest
// revision, and every piece of text the agent writes makes a new one. So a
// change is tried again until it lands in a pause.
const CHANGE_WINDOW_MS = 10_000;
const FIRST_CHANGE_RETRY_MS = 200;
const MAX_CHANGE_RETRY_MS = 600;

export type ChatQueueFailure =
  /** No answer came, and the chat does not tell whether it was done. The same request can be repeated safely. */
  | "unconfirmed"
  /** The computer finds the request itself wrong, such as one from a session that has ended. */
  | "rejected"
  /** The computer keeps refusing it as the chat stands. */
  | "refused"
  | "queue_full"
  /** The run a message was for has ended, or another has taken its place. */
  | "run_ended"
  | "not_steerable"
  | "not_delivered"
  /** A repeat was refused, which does not say whether the first one reached the agent. */
  | "maybe_delivered"
  /** The queued message has left the queue. */
  | "started"
  /** The chat kept moving on for as long as the change was tried. */
  | "busy";

export class ChatQueueError extends Error {
  constructor(readonly failure: ChatQueueFailure) {
    super(`Chat queue: ${failure}`);
    this.name = "ChatQueueError";
  }
}

/** A chat on the computer, and the phone's copy of it. */
export interface QueuedChat {
  chatId: string;
  gatewayUrl: string;
  token: RequestToken;
  /** The phone's copy, which the chat's events keep up to date. */
  current: () => CanonicalChatDetailResponse | undefined;
  /** Shows an accepted change in the phone's copy, and has the chat read again. */
  show: (change: (detail: CanonicalChatDetailResponse) => CanonicalChatDetailResponse) => void;
  /** Takes over a newer copy. */
  received: (detail: CanonicalChatDetailResponse) => void;
}

async function readChat(chat: QueuedChat): Promise<CanonicalChatDetailResponse | null> {
  try {
    const detail = await fetchChatDetail(chat.token, chat.gatewayUrl, chat.chatId);
    chat.received(detail);
    return detail;
  } catch (error: unknown) {
    console.warn("[mobile] chat unreadable after a queue request", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

type Verdict = "conflict" | "uncertain" | "rejected";

function verdictOf(error: unknown): Verdict {
  const status = error instanceof AuthenticatedRequestError ? error.status : undefined;
  if (status === 409) return "conflict";
  return status === undefined || status === 408 || status >= 500 ? "uncertain" : "rejected";
}

/**
 * Sends a message for the chat's next turn: into the queue while a run works,
 * and as a normal message once none does. It keeps one request id throughout,
 * so the computer takes it once however often it is sent.
 */
export async function queueMessage(chat: QueuedChat, message: Omit<CanonicalQueueChatTurnRequest, "baseRevision">): Promise<void> {
  let detail = chat.current() ?? await readChat(chat);
  for (let attempt = 0; attempt < MAX_SEND_TRIES; attempt += 1) {
    if (!detail) throw new ChatQueueError("unconfirmed");
    const request = { ...message, baseRevision: detail.record.chat.revision };
    const running = activeChatRun(detail) !== undefined;
    let verdict: Verdict;
    try {
      if (running) {
        const { queuedTurn, alreadyClaimed } = await queueChatTurn(chat.token, chat.gatewayUrl, chat.chatId, request);
        chat.show((current) => (alreadyClaimed ? current : withQueuedTurn(current, queuedTurn)));
      } else {
        await admitChatTurn(chat.token, chat.gatewayUrl, chat.chatId, request);
        chat.show((current) => current);
      }
      return;
    } catch (error: unknown) {
      verdict = verdictOf(error);
    }
    if (verdict === "rejected") throw new ChatQueueError("rejected");
    detail = await readChat(chat);
    if (detail && hasArrived(detail, message.clientRequestId)) return;
    if (verdict === "uncertain") throw new ChatQueueError("unconfirmed");
    if (running && detail && activeChatRun(detail) && (detail.queuedTurns?.length ?? 0) >= MAX_QUEUED_MESSAGES) {
      throw new ChatQueueError("queue_full");
    }
  }
  throw new ChatQueueError("refused");
}

/** Why a run did not take a message that was sent to it once and refused. */
function steerRefusal(detail: CanonicalChatDetailResponse | null, target: SteerTarget): ChatQueueFailure {
  return detail && activeChatRun(detail)?.turnId !== target.turnId ? "run_ended" : "not_steerable";
}

/** Adds a message to the run that is working. It is never sent anywhere else, and never again by itself. */
export async function steerMessage(chat: QueuedChat, { clientRequestId, evidence, repeated }: {
  clientRequestId: string;
  evidence: SteerEvidence;
  /** An earlier request under this id had no answer. */
  repeated: boolean;
}): Promise<void> {
  const { target, parts } = evidence;
  let verdict: Verdict;
  try {
    const answer = await steerChatRun(chat.token, chat.gatewayUrl, chat.chatId, target.runId, {
      clientRequestId, expectedTurnId: target.turnId, parts,
    });
    chat.show((current) => withSteeredMessage(current, answer));
    return;
  } catch (error: unknown) {
    if (error instanceof SteerNotDeliveredError) throw new ChatQueueError("not_delivered");
    verdict = verdictOf(error);
  }
  if (verdict === "rejected") throw new ChatQueueError("rejected");
  const detail = await readChat(chat);
  if (detail && hasSteeredMessage(detail, evidence)) return;
  if (verdict === "uncertain") throw new ChatQueueError("unconfirmed");
  throw new ChatQueueError(repeated ? "maybe_delivered" : steerRefusal(detail, target));
}

const isQueued = (detail: CanonicalChatDetailResponse, queuedTurnId: string) => (
  Boolean(detail.queuedTurns?.some((turn) => turn.id === queuedTurnId))
);

/** Moves a queued message into the run that is working. Unless the run takes it, it stays in the queue. */
export async function steerQueuedMessage(chat: QueuedChat, { clientRequestId, queuedTurnId, target, repeated }: {
  clientRequestId: string;
  queuedTurnId: string;
  target: SteerTarget;
  repeated: boolean;
}): Promise<void> {
  let verdict: Verdict;
  try {
    const answer = await steerQueuedTurn(chat.token, chat.gatewayUrl, chat.chatId, target.runId, queuedTurnId, {
      clientRequestId, baseRevision: chat.current()?.record.chat.revision ?? 0, expectedTurnId: target.turnId,
    });
    chat.show((current) => withSteeredMessage(current, answer, queuedTurnId));
    return;
  } catch (error: unknown) {
    if (error instanceof SteerNotDeliveredError) throw new ChatQueueError("not_delivered");
    verdict = verdictOf(error);
  }
  if (verdict === "rejected") throw new ChatQueueError("rejected");
  const detail = await readChat(chat);
  // It is in the chat now, by this request or by its own turn.
  if (detail && !isQueued(detail, queuedTurnId)) return;
  if (verdict === "uncertain") throw new ChatQueueError("unconfirmed");
  throw new ChatQueueError(repeated ? "maybe_delivered" : steerRefusal(detail, target));
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Makes a change to the queue at the chat's newest revision, however often that moves on, for a while. */
async function changeQueue(chat: QueuedChat, { attempt, isDone, isTooLate = () => false }: {
  attempt: (detail: CanonicalChatDetailResponse) => Promise<void>;
  /** The chat already is as the change would leave it. */
  isDone: (detail: CanonicalChatDetailResponse) => boolean;
  isTooLate?: (detail: CanonicalChatDetailResponse) => boolean;
}): Promise<void> {
  const deadline = Date.now() + CHANGE_WINDOW_MS;
  let retryMs = FIRST_CHANGE_RETRY_MS;
  let detail = chat.current() ?? await readChat(chat);
  for (;;) {
    if (!detail) throw new ChatQueueError("unconfirmed");
    let verdict: Verdict;
    try {
      await attempt(detail);
      return;
    } catch (error: unknown) {
      verdict = error instanceof AuthenticatedRequestError && error.status === 404 ? "conflict" : verdictOf(error);
    }
    if (verdict === "rejected") throw new ChatQueueError("rejected");
    const refusedAt = detail.record.chat.revision;
    if (verdict === "conflict") await pause(retryMs);
    // The chat's events usually bring the newer revision by themselves.
    const current = chat.current();
    detail = verdict === "conflict" && current && current.record.chat.revision > refusedAt ? current : await readChat(chat);
    if (!detail) throw new ChatQueueError("unconfirmed");
    if (isTooLate(detail)) throw new ChatQueueError("started");
    if (isDone(detail)) return;
    if (verdict === "uncertain") throw new ChatQueueError("unconfirmed");
    if (Date.now() >= deadline) throw new ChatQueueError("busy");
    retryMs = Math.min(retryMs * 1.5, MAX_CHANGE_RETRY_MS);
  }
}

export async function editQueuedMessage(chat: QueuedChat, { clientRequestId, queuedTurnId, parts }: {
  clientRequestId: string;
  queuedTurnId: string;
  parts: QueuedTurnParts;
}): Promise<void> {
  const content = JSON.stringify(parts);
  await changeQueue(chat, {
    attempt: async (detail) => {
      const { queuedTurn } = await updateQueuedTurn(chat.token, chat.gatewayUrl, chat.chatId, queuedTurnId, {
        clientRequestId, baseRevision: detail.record.chat.revision, parts,
      });
      chat.show((current) => withUpdatedQueuedTurn(current, queuedTurn));
    },
    isDone: (detail) => JSON.stringify(detail.queuedTurns?.find((turn) => turn.id === queuedTurnId)?.parts) === content,
    isTooLate: (detail) => !isQueued(detail, queuedTurnId),
  });
}

export async function deleteQueuedMessage(chat: QueuedChat, { clientRequestId, queuedTurnId }: {
  clientRequestId: string;
  queuedTurnId: string;
}): Promise<void> {
  const queuedAs = chat.current()?.queuedTurns?.find((turn) => turn.id === queuedTurnId)?.clientRequestId;
  await changeQueue(chat, {
    attempt: async (detail) => {
      await deleteQueuedTurn(chat.token, chat.gatewayUrl, chat.chatId, queuedTurnId, {
        clientRequestId, baseRevision: detail.record.chat.revision,
      });
      chat.show((current) => withoutQueuedTurn(current, queuedTurnId));
    },
    isDone: (detail) => !isQueued(detail, queuedTurnId),
    isTooLate: (detail) => detail.turns.some((turn) => turn.clientRequestId === queuedAs),
  });
}

/** The wanted order of the messages still queued, with those added since at the end. */
function orderFor(detail: CanonicalChatDetailResponse, order: readonly string[]): string[] {
  const queued = [...(detail.queuedTurns ?? [])].sort((left, right) => left.position - right.position).map((turn) => turn.id);
  return [...order.filter((id) => queued.includes(id)), ...queued.filter((id) => !order.includes(id))];
}

export async function moveQueuedMessage(chat: QueuedChat, { clientRequestId, order }: {
  clientRequestId: string;
  /** Every message of the queue, those not shown included. */
  order: readonly string[];
}): Promise<void> {
  await changeQueue(chat, {
    attempt: async (detail) => {
      const { queuedTurns } = await reorderQueuedTurns(chat.token, chat.gatewayUrl, chat.chatId, {
        clientRequestId, baseRevision: detail.record.chat.revision, queuedTurnIds: orderFor(detail, order),
      });
      chat.show((current) => withQueueOrder(current, queuedTurns.map((turn) => turn.id)));
    },
    isDone: (detail) => orderFor(detail, order).every((id, index) => (
      detail.queuedTurns?.find((turn) => turn.id === id)?.position === index + 1
    )),
  });
}
