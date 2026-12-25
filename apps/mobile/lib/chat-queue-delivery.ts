import type {
  CanonicalChatDetailResponse, CanonicalChatQueuedTurn, CanonicalChatRunSteeringResponse, CanonicalQueueChatTurnRequest,
} from "@matrix-os/contracts";

import { activeChatRun } from "@/components/chat/chat-screen-state";
import {
  editOf, hasArrived, hasSteeredMessage, MAX_QUEUED_MESSAGES, swappedQueueOrder, withoutQueuedTurn, withQueuedTurn, withQueueOrder,
  withSteeredMessage, withUpdatedQueuedTurn, type QueueSwap, type SteerEvidence, type SteerTarget,
} from "@/lib/chat-queue";
import { admitChatTurn, fetchChatDetail } from "@/lib/requests/canonical-chat";
import {
  deleteQueuedTurn, queueChatTurn, reorderQueuedTurns, steerChatRun, SteerNotDeliveredError, steerQueuedTurn, updateQueuedTurn,
} from "@/lib/requests/chat-queue";
import { AuthenticatedRequestError, type RequestToken } from "@/lib/requests/http";

// A message can find the run ended, and then another already started.
const MAX_SEND_TRIES = 4;
// The computer takes a change to the queue only at the chat's newest revision, which moves
// with every piece of text the agent writes. So a change is tried until it lands in a pause.
const CHANGE_WINDOW_MS = 10_000;
const FIRST_CHANGE_RETRY_MS = 200;
const MAX_CHANGE_RETRY_MS = 600;

/**
 * - `unconfirmed`: no answer, and the chat does not tell whether it was done. The same request can be repeated safely.
 * - `rejected`: the request itself is wrong, as from a session that has ended.
 * - `refused`: the computer keeps refusing it as the chat stands.
 * - `run_ended`: the run a message was for has ended, or another has taken its place.
 * - `maybe_delivered`: a repeat was refused, which does not say whether the first one reached the agent.
 * - `started`: the queued message has left the queue.
 * - `changed`: another device changed what this is about, which the person has not seen yet.
 * - `busy`: the chat kept moving on for as long as the change was tried.
 */
export type ChatQueueFailure =
  | "unconfirmed" | "rejected" | "refused" | "queue_full" | "run_ended" | "not_steerable" | "not_delivered" | "maybe_delivered"
  | "started" | "changed" | "busy";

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

interface SteerRequest {
  clientRequestId: string;
  /** An earlier request under this id had no answer. */
  repeated: boolean;
}

/** Sends one steering request, never anywhere else and never again by itself. Gives the message's id in the chat when the answer had it. */
async function steer(chat: QueuedChat, { target, repeated, queuedTurnId, request, isDone }: {
  target: SteerTarget;
  repeated: boolean;
  queuedTurnId?: string;
  request: () => Promise<CanonicalChatRunSteeringResponse>;
  /** The chat shows that the message is in it, whatever became of the answer. */
  isDone: (detail: CanonicalChatDetailResponse) => boolean;
}): Promise<string | undefined> {
  let verdict: Verdict;
  try {
    const answer = await request();
    chat.show((current) => withSteeredMessage(current, answer, queuedTurnId));
    return answer.message.id;
  } catch (error: unknown) {
    if (error instanceof SteerNotDeliveredError) throw new ChatQueueError("not_delivered");
    verdict = verdictOf(error);
  }
  if (verdict === "rejected") throw new ChatQueueError("rejected");
  const detail = await readChat(chat);
  if (detail && isDone(detail)) return undefined;
  if (verdict === "uncertain") throw new ChatQueueError("unconfirmed");
  if (repeated) throw new ChatQueueError("maybe_delivered");
  throw new ChatQueueError(detail && activeChatRun(detail)?.turnId !== target.turnId ? "run_ended" : "not_steerable");
}

/** Adds a message to the run that is working. */
export async function steerMessage(chat: QueuedChat, { clientRequestId, evidence, repeated }: SteerRequest & { evidence: SteerEvidence }) {
  const { target, parts } = evidence;
  return steer(chat, {
    target, repeated,
    request: () => steerChatRun(chat.token, chat.gatewayUrl, chat.chatId, target.runId, { clientRequestId, expectedTurnId: target.turnId, parts }),
    isDone: (detail) => hasSteeredMessage(detail, evidence),
  });
}

/** Moves a queued message into the run that is working. Unless the run takes it, it stays in the queue. */
export async function steerQueuedMessage(chat: QueuedChat, { clientRequestId, queuedTurnId, target, repeated }: SteerRequest & { queuedTurnId: string; target: SteerTarget }) {
  return steer(chat, {
    target, repeated, queuedTurnId,
    request: () => steerQueuedTurn(chat.token, chat.gatewayUrl, chat.chatId, target.runId, queuedTurnId, {
      clientRequestId, baseRevision: chat.current()?.record.chat.revision ?? 0, expectedTurnId: target.turnId,
    }),
    // By this request, or by its own turn.
    isDone: (detail) => !detail.queuedTurns?.some((turn) => turn.id === queuedTurnId),
  });
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Makes a change to the queue at the chat's newest revision, however often that moves on, for a while. */
async function changeQueue(chat: QueuedChat, { attempt, check }: {
  /** Asks for the change, and gives what the answer says as a change to the phone's copy. */
  attempt: (detail: CanonicalChatDetailResponse) => Promise<Parameters<QueuedChat["show"]>[0]>;
  /** Asked before every try: whether the chat already is as the change would leave it, or why the change no longer applies. */
  check: (detail: CanonicalChatDetailResponse) => "done" | ChatQueueFailure | null;
}): Promise<void> {
  const deadline = Date.now() + CHANGE_WINDOW_MS;
  let retryMs = FIRST_CHANGE_RETRY_MS;
  let detail = chat.current() ?? await readChat(chat);
  let verdict: Verdict | null = null;
  for (;;) {
    if (!detail) throw new ChatQueueError("unconfirmed");
    const found = check(detail);
    if (found === "done") return;
    if (found) throw new ChatQueueError(found);
    if (verdict === "uncertain") throw new ChatQueueError("unconfirmed");
    if (Date.now() >= deadline) throw new ChatQueueError("busy");
    try {
      const accepted = await attempt(detail);
      // An answer does not say how new it is. Once the phone's copy has moved on, it can already hold a
      // newer change from another device, so only the chat itself is shown.
      const current = chat.current();
      if (current?.record.chat.revision === detail.record.chat.revision) chat.show(accepted);
      else if ((!current || check(current) === null) && !await readChat(chat)) chat.show((unread) => unread);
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
    retryMs = Math.min(retryMs * 1.5, MAX_CHANGE_RETRY_MS);
  }
}

export async function editQueuedMessage(chat: QueuedChat, { clientRequestId, queuedTurnId, original, text }: {
  clientRequestId: string; queuedTurnId: string; text: string;
  /** What the message said when the person last saw it. Anything else is someone's newer edit, and is not written over. */
  original: string;
}): Promise<void> {
  const words = text.trim();
  // Taken from the newest copy for every try, since its attachments can change too.
  const editIn = (detail: CanonicalChatDetailResponse) => editOf(detail, queuedTurnId, words);
  await changeQueue(chat, {
    attempt: async (detail) => {
      const { queuedTurn } = await updateQueuedTurn(chat.token, chat.gatewayUrl, chat.chatId, queuedTurnId, {
        clientRequestId, baseRevision: detail.record.chat.revision, parts: editIn(detail)!.parts!,
      });
      return (current) => withUpdatedQueuedTurn(current, queuedTurn);
    },
    check: (detail) => {
      const edit = editIn(detail);
      if (!edit) return "started";
      if (!edit.parts) return "changed";
      return edit.now === words ? "done" : edit.now === original ? null : "changed";
    },
  });
}

export async function deleteQueuedMessage(chat: QueuedChat, { clientRequestId, seen }: {
  clientRequestId: string;
  /** The message as it was on screen. With anything else in it now, it is not deleted unseen. */
  seen: CanonicalChatQueuedTurn;
}): Promise<void> {
  const queuedTurnId = seen.id;
  await changeQueue(chat, {
    attempt: async (detail) => {
      await deleteQueuedTurn(chat.token, chat.gatewayUrl, chat.chatId, queuedTurnId, {
        clientRequestId, baseRevision: detail.record.chat.revision,
      });
      return (current) => withoutQueuedTurn(current, queuedTurnId);
    },
    check: (detail) => {
      if (detail.turns.some((turn) => turn.clientRequestId === seen.clientRequestId)) return "started";
      const now = detail.queuedTurns?.find((turn) => turn.id === queuedTurnId);
      if (!now) return "done";
      return JSON.stringify(now.parts) === JSON.stringify(seen.parts) ? null : "changed";
    },
  });
}

export async function moveQueuedMessage(chat: QueuedChat, { clientRequestId, swap }: { clientRequestId: string; swap: QueueSwap }): Promise<void> {
  // Worked out again for every try, since the rest of the queue can change too.
  const orderIn = (detail: CanonicalChatDetailResponse) => swappedQueueOrder(detail.queuedTurns ?? [], swap);
  await changeQueue(chat, {
    attempt: async (detail) => {
      const { queuedTurns } = await reorderQueuedTurns(chat.token, chat.gatewayUrl, chat.chatId, {
        clientRequestId, baseRevision: detail.record.chat.revision, queuedTurnIds: orderIn(detail) as string[],
      });
      return (current) => withQueueOrder(current, queuedTurns.map((turn) => turn.id));
    },
    check: (detail) => { const order = orderIn(detail); return Array.isArray(order) ? null : order; },
  });
}
