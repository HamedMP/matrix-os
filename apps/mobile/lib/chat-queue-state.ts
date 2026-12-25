import { sameAttachments, type ComposerAttachment } from "@/lib/chat-attachments";
import type { QueueSwap, SteerEvidence } from "@/lib/chat-queue";
import type { ChatQueueFailure } from "@/lib/chat-queue-delivery";
import type { SentWith } from "@/lib/use-chat-composer";

/** Chats whose queue is being worked with. Past this many, the one least recently touched is forgotten. */
const MAX_CHATS = 16;

/** What a composer holds, by which a message and what was said about it are recognised. */
export interface MessageContent {
  text: string;
  attachments: readonly ComposerAttachment[];
}

/** A message on its way from the composer, which keeps its words until the computer has it. */
export interface OutgoingMessage extends MessageContent {
  kind: "queue" | "steer";
  requestId: string;
  sentWith: SentWith;
  /** For a steered message, how to recognise it in the chat. */
  evidence: SteerEvidence | null;
  /** Whether it is on its way now, or was sent without an answer. */
  status: "sending" | "unconfirmed";
}

export type QueueAction = "steer" | "edit" | "move" | "delete";

export interface QueueEdit {
  queuedTurnId: string;
  /** What the message said when the person last saw it. */
  original: string;
  text: string;
  notice: string | null;
}

/** What this phone is doing with one chat's queue. The queue itself is part of the chat. */
export interface ChatQueueWork {
  outgoing: OutgoingMessage | null;
  /** Said under the composer for as long as it holds what this is about. */
  notice: { about: MessageContent; message: string } | null;
  /** The one change to the queue on its way. The two messages of a `swap` are shown the other way round meanwhile. */
  change: { queuedTurnId: string; action: QueueAction; swap?: QueueSwap | undefined } | null;
  /** Said in the list for as long as the message it is about is queued. */
  listNotice: { queuedTurnId: string; message: string } | null;
  /** The request ids of queued messages that were steered without an answer. */
  steers: Readonly<Record<string, string>>;
  /** The message that last joined a run from this phone. */
  steeredId?: string | undefined;
  edit: QueueEdit | null;
}

export interface ChatQueueState {
  /** The account and computer the chats belong to, once known. */
  scope: string | null;
  /** Bumped when that changes. What comes back from before it is ignored. */
  epoch: number;
  chats: Readonly<Record<string, ChatQueueWork>>;
}

export const NO_WORK: ChatQueueWork = {
  outgoing: null, notice: null, change: null, listNotice: null, steers: {}, edit: null,
};

/** Nothing in progress carries over to another account or computer. Returns `state` itself when it still applies. */
export function forScope(state: ChatQueueState, scope: string | null): ChatQueueState {
  if (scope === null || state.scope === scope) return state;
  return state.scope === null ? { ...state, scope } : { scope, epoch: state.epoch + 1, chats: {} };
}

export function withWork(state: ChatQueueState, chatId: string, change: Partial<ChatQueueWork>): ChatQueueState {
  const others = Object.entries(state.chats).filter(([id]) => id !== chatId);
  const work = { ...(state.chats[chatId] ?? NO_WORK), ...change };
  return { ...state, chats: Object.fromEntries([...others, [chatId, work] as const].slice(-MAX_CHATS)) };
}

export function sameContent(left: MessageContent, right: MessageContent): boolean {
  return left.text === right.text && sameAttachments(left.attachments, right.attachments);
}

/** What to say when a message from the composer did not go out. It is still there. */
export function sendNotice(failure: ChatQueueFailure, kind: OutgoingMessage["kind"]): string {
  switch (failure) {
    case "unconfirmed": return "Your computer didn't answer. Send the message again. It won't arrive twice.";
    case "queue_full": return "The queue is full (20 messages). Delete one, or wait until the next one starts.";
    case "run_ended": return "The agent finished before your message arrived. Tap Send to send it.";
    case "not_steerable": return "The agent can't take a message right now. Tap Send to queue it.";
    case "not_delivered": return "The agent didn't get your message. Try again.";
    case "maybe_delivered": return "The agent may already have this message. Check its reply before you send it again.";
    default: return kind === "queue" ? "The message could not be queued. Try again." : "The message could not be added. Try again.";
  }
}

const CHANGE_FAILED: Record<QueueAction, string> = {
  steer: "The message could not be added. It is still queued.",
  edit: "The message could not be saved. Try again.",
  move: "The order could not be saved. Try again.",
  delete: "The message could not be deleted. Try again.",
};

/** What to say when a change to the queue was not made. */
export function changeNotice(failure: ChatQueueFailure, action: QueueAction): string {
  switch (failure) {
    case "unconfirmed":
      return action === "steer" ? "Your computer didn't answer. Try again. It won't arrive twice." : "Your computer didn't answer. Try again.";
    case "busy": return "The queue can't change while the agent is writing. Try again in a moment.";
    case "started": return "This message has already started.";
    case "changed":
      if (action === "move") return "The order changed on another device. Check it and try again.";
      return action === "delete" ? "This message changed on another device. Check it before you delete it."
        : "This message changed since you opened it. Save again to replace it.";
    case "run_ended":
    case "not_steerable":
    case "not_delivered": return "The agent can't take this message right now. It is still queued.";
    case "maybe_delivered": return "The agent may already have this message. It stays queued until you delete it.";
    default: return CHANGE_FAILED[action];
  }
}
