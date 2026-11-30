/**
 * Ports and shapes of the factory thread service (spec 2730 "Talking to
 * employees"). Channel adapters (chat, Control Tower, Slack, Linear, GitHub)
 * implement `ThreadChannelAdapter`; the coordinator is reached through
 * `ThreadCoordinatorPort` so the two can be bound after both exist.
 */
import type {
  ChannelDeliveryState, FactoryCommandName, FactoryLiveEvent, ThreadChannel,
} from "@matrix-os/contracts/factory";
import type { FactoryCommandActor, FactoryReworkInput } from "../coordinator/types.js";
import type { MessageRow, QuestionRow, ThreadRow } from "../store/repository.js";

/** What one delivery attempt to a channel produced. A bare state is accepted too. */
export interface DeliveryOutcome {
  state: ChannelDeliveryState;
  /** Provider id of the posted item (Slack ts, Linear activity id, GitHub comment id). */
  externalId?: string | null;
  /** Stable code for logs and the delivery row; never shown raw. */
  code?: string | null;
  /** With `state: "pending"`: try again after this many milliseconds. */
  retryAfterMs?: number;
}
export type DeliveryState = ChannelDeliveryState | DeliveryOutcome;

export interface ThreadDeliveryContext {
  /** The message this one answers, when it is a reply (for "reply where it was written"). */
  replyTo: MessageRow | null;
}

/**
 * A mirror of factory threads in one channel. `appliesTo` decides whether a
 * message goes to this channel at all (for example Slack only for threads with
 * a Slack root); `deliver` posts it and reports the outcome. Deliveries never
 * block a run: failures are recorded on the message.
 */
export interface ThreadChannelAdapter {
  readonly channel: ThreadChannel;
  /** Also mirror people's messages written in other channels (the card chat holds the full thread). */
  readonly mirrorsPeople?: boolean;
  appliesTo?(message: MessageRow, thread: ThreadRow, context: ThreadDeliveryContext): boolean | Promise<boolean>;
  deliver(message: MessageRow, thread: ThreadRow, context: ThreadDeliveryContext): Promise<DeliveryState>;
}

/** What the thread service asks of the coordinator (owner A). Bound late with `setCoordinator`. */
export interface ThreadCoordinatorPort {
  applyCommand(runId: string, command: FactoryCommandName, actor: FactoryCommandActor, note?: string): Promise<{ reply: string | null }>;
  requestRework(runId: string, input: FactoryReworkInput): Promise<unknown>;
  /** A member answered an open question (first answer wins); the coordinator resumes the waiting stage. */
  onQuestionAnswered?(question: QuestionRow): Promise<void>;
  /** A member message reached an agent on a run (counted as an intervention). */
  noteIntervention?(runId: string): Promise<void>;
}

export interface ThreadEventsSink {
  publish(event: FactoryLiveEvent): void;
}

export interface ReceiveMessageInput {
  threadId?: string;
  runId?: string;
  employeeId?: string;
  channel: ThreadChannel;
  /** Provider id for dedupe (Slack ts, Linear comment id, GitHub comment id, client message id). */
  sourceId: string;
  author: string;
  authorName?: string | null;
  member: boolean;
  body: string;
  /** The open question this message answers, when the UI posts from a question card. */
  questionId?: string;
  /**
   * The caller acts on the message itself (for example a PR review comment at
   * the ship gate becomes rework), so it is stored as handled and not delivered.
   */
  skipAgentDelivery?: boolean;
}

export type ReceiveMessageResult =
  | {
    ok: true;
    message: MessageRow;
    duplicate: boolean;
    /** What happened to it: a member command, an answer, a message for an agent, or information only. */
    handling: "command" | "answer" | "agent" | "information" | "duplicate";
    reply: string | null;
  }
  | { ok: false; code: "not_found" | "rate_limited" | "payload_too_large" | "dropped_own_event" };

export interface FactoryMessageOptions {
  /** `factory:<id>` for the coordinator, `employee:<id>` for agent replies. */
  author: string;
  authorName?: string | null;
  questionId?: string | null;
  /** Dedupe key; defaults to the message id. */
  sourceId?: string;
  /** The message this answers ("reply where it was written"). */
  replyToMessageId?: string | null;
}
