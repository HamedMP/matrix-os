/**
 * The factory thread service (spec 2730 "Talking to employees"). Each run has
 * one thread bound to its card's chat; each employee has a direct thread.
 * Every message is stored once (dedupe on channel + source id) and mirrored to
 * every registered channel adapter through the `factory_deliveries` outbox,
 * with per-channel delivery state on the message. Delivery failures never
 * block a run: the card chat and Control Tower always hold the full thread.
 *
 * People's messages: member slash commands act at once through the
 * coordinator; the first member reply after an open question answers it;
 * anything else is delivered to an agent (`delivery.ts`). Non-members'
 * messages reach agents only as labelled information.
 */
import {
  FACTORY_LIMITS, FactoryError, factoryErrorCopy, newFactoryId, parseFactoryCommand, utf8Bytes,
  type ChannelDeliveryState, type ThreadChannel,
} from "@matrix-os/contracts/factory";
import type { FactoryCard } from "../coordinator/types.js";
import type { AppendMessageInput, EmployeeRow, FactoryRepository, MessageRow, RunRow, ThreadRow } from "../store/repository.js";
import { ALREADY_ANSWERED_REPLY, answerFromMessage, applyMemberCommand, notifyAnswered, type CommandContext } from "./commands.js";
import type { FactoryAgentDelivery } from "./delivery.js";
import { truncateBytes } from "./respond-context.js";
import type {
  DeliveryOutcome, DeliveryState, FactoryMessageOptions, ReceiveMessageInput, ReceiveMessageResult, ThreadChannelAdapter,
  ThreadCoordinatorPort, ThreadDeliveryContext, ThreadEventsSink,
} from "./types.js";

const MAX_ADAPTERS = 8;
const MAX_IN_FLIGHT_DELIVERIES = 256;
const MAX_DELIVERY_ATTEMPTS = 8;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** Coordinator posts on threads that have no run (employee threads). */
export const FACTORY_SYSTEM_AUTHOR = "system:factory";
/** A member command stored but not yet applied (never delivered to an agent); `handled` once applied. */
const COMMAND_UNAPPLIED = "typed" as const;
const MAX_APPLYING_COMMANDS = 256;

export interface FactoryThreadsOptions {
  store: FactoryRepository;
  delivery?: FactoryAgentDelivery;
  coordinator?: ThreadCoordinatorPort;
  events?: ThreadEventsSink;
  /** Authors the factory itself owns (its Slack bot, GitHub app); their events are dropped. */
  isOwnAuthor?: (author: string) => boolean;
  log?: (message: string, error?: unknown) => void;
  now?: () => Date;
}

export interface FactoryThreads {
  openRunThread(run: RunRow, card: Pick<FactoryCard, "chatId"> | null): Promise<{ threadId: string }>;
  openEmployeeThread(employee: Pick<EmployeeRow, "id">): Promise<{ threadId: string }>;
  postFactoryMessage(threadId: string, body: string, options: FactoryMessageOptions): Promise<{ messageId: string } | null>;
  receiveMessage(input: ReceiveMessageInput): Promise<ReceiveMessageResult>;
  registerAdapter(adapter: ThreadChannelAdapter): { dispose(): void };
  setCoordinator(coordinator: ThreadCoordinatorPort | null): void;
  /** Retry due channel deliveries (outbox), oldest first. */
  flushDeliveries(): Promise<number>;
  /** Wait for in-flight channel deliveries (tests, shutdown). */
  idle(): Promise<void>;
  start(intervalMs?: number): void;
  stop(): Promise<void>;
  /** Shared plumbing for respond-step handling and adapters. */
  readonly internals: {
    store: FactoryRepository;
    coordinator(): ThreadCoordinatorPort | null;
    log(message: string, error?: unknown): void;
    kickDelivery(threadId: string): void;
    systemAuthor(thread: ThreadRow): Promise<string>;
  };
}

/** Thrown inside a transaction to roll it back when the message was already stored. */
class DuplicateMessage extends Error {
  constructor(readonly existing: MessageRow) {
    super("duplicate message");
  }
}

function normalizeOutcome(value: DeliveryState): DeliveryOutcome {
  return typeof value === "string" ? { state: value } : value;
}

function isFactoryAuthor(author: string): boolean {
  return author.startsWith("factory:") || author.startsWith("employee:") || author.startsWith("system:") || author.startsWith("agent:");
}

export function createFactoryThreads(options: FactoryThreadsOptions): FactoryThreads {
  const { store } = options;
  const log = options.log ?? ((message: string, error?: unknown) => console.warn(`[factory-threads] ${message}`, error instanceof Error ? error.name : ""));
  const now = options.now ?? (() => new Date());
  const adapters = new Map<ThreadChannel, ThreadChannelAdapter>();
  const inFlight = new Set<Promise<void>>();
  /** (message, channel) deliveries being sent by this process; bounded by the in-flight cap plus one flush. */
  const sending = new Set<string>();
  /** Member commands being applied by this process (bounded; past the cap a command is applied untracked). */
  const applying = new Set<string>();
  let flushing: Promise<number> | null = null;
  let coordinator: ThreadCoordinatorPort | null = options.coordinator ?? null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const commandContext: CommandContext = { store, coordinator: () => coordinator, log };

  function publish(message: MessageRow): void {
    try {
      options.events?.publish({ type: "message.created", threadId: message.thread_id, messageId: message.id, seq: message.seq, at: now().toISOString() });
    } catch (error) {
      log("live event publish failed", error);
    }
  }

  async function systemAuthor(thread: ThreadRow): Promise<string> {
    if (!thread.run_id) return FACTORY_SYSTEM_AUTHOR;
    const run = await store.getRun(thread.run_id);
    return run ? `factory:${run.factory_id}` : FACTORY_SYSTEM_AUTHOR;
  }

  function retryDelay(attempts: number): number {
    return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts));
  }

  async function attempt(adapter: ThreadChannelAdapter, message: MessageRow, thread: ThreadRow, context: ThreadDeliveryContext, attempts: number): Promise<void> {
    let outcome: DeliveryOutcome;
    try {
      outcome = normalizeOutcome(await adapter.deliver(message, thread, context));
    } catch (error) {
      log(`delivery to ${adapter.channel} failed`, error);
      outcome = { state: "pending", code: "internal_error" };
    }
    let state: ChannelDeliveryState = outcome.state;
    let nextAttemptAt: Date | undefined;
    if (state === "pending") {
      if (attempts + 1 >= MAX_DELIVERY_ATTEMPTS) state = "failed";
      else nextAttemptAt = new Date(now().getTime() + (outcome.retryAfterMs ?? retryDelay(attempts)));
    }
    await store.finishDelivery(message.id, adapter.channel, {
      state, externalId: outcome.externalId, code: outcome.code ?? null, ...(nextAttemptAt ? { nextAttemptAt } : {}),
    });
  }

  function track(work: Promise<void>): void {
    const tracked = work.catch((error: unknown) => log("delivery bookkeeping failed", error)).finally(() => inFlight.delete(tracked));
    inFlight.add(tracked);
  }

  /**
   * Claim one (message, channel) delivery in this process before calling its
   * adapter, so the outbox flush and a fresh mirror never send it twice. The
   * row is re-read after the claim: only a still-pending, due row is sent.
   */
  function claimAndAttempt(adapter: ThreadChannelAdapter, message: MessageRow, thread: ThreadRow, context: ThreadDeliveryContext): Promise<boolean> | null {
    const key = `${message.id}:${adapter.channel}`;
    if (sending.has(key)) return null;
    sending.add(key);
    return (async () => {
      try {
        const row = await store.getDelivery(message.id, adapter.channel);
        if (!row || row.state !== "pending" || new Date(row.next_attempt_at).getTime() > now().getTime()) return false;
        await attempt(adapter, message, thread, context, Number(row.attempts));
        return true;
      } finally {
        sending.delete(key);
      }
    })();
  }

  /** The adapters a message is mirrored to (decided before it is stored, so the rows commit with it). */
  async function planTargets(message: MessageRow, thread: ThreadRow, context: ThreadDeliveryContext): Promise<ThreadChannelAdapter[]> {
    const fromPerson = !isFactoryAuthor(message.author);
    const targets: ThreadChannelAdapter[] = [];
    for (const adapter of adapters.values()) {
      if (fromPerson && (adapter.channel === message.channel || !adapter.mirrorsPeople)) continue;
      try {
        if (adapter.appliesTo && !(await adapter.appliesTo(message, thread, context))) continue;
      } catch (error) {
        log(`appliesTo for ${adapter.channel} failed`, error);
        continue;
      }
      targets.push(adapter);
    }
    return targets;
  }

  /** Store a message and its channel delivery rows in one transaction. */
  async function appendWithDeliveries(
    tx: FactoryRepository, input: AppendMessageInput, targets: readonly ThreadChannelAdapter[],
  ): Promise<{ message: MessageRow; duplicate: boolean }> {
    const appended = await tx.appendMessage(input);
    if (!appended.duplicate) for (const adapter of targets) await tx.enqueueDelivery(appended.message.id, adapter.channel);
    return appended;
  }

  /** After commit: deliver in the background (rows left pending are retried by the outbox flush). */
  function dispatch(message: MessageRow, thread: ThreadRow, context: ThreadDeliveryContext, targets: readonly ThreadChannelAdapter[]): void {
    for (const adapter of targets) {
      if (inFlight.size >= MAX_IN_FLIGHT_DELIVERIES || stopped) continue;
      const work = claimAndAttempt(adapter, message, thread, context);
      if (work) track(work.then(() => undefined));
    }
  }

  /** A not-yet-stored row with the fields adapters read when deciding whether they apply. */
  function draftRow(input: AppendMessageInput): MessageRow {
    return {
      id: input.id, thread_id: input.threadId, seq: 0, author: input.author, author_name: input.authorName ?? null, member: input.member,
      channel: input.channel, source_id: input.sourceId, body: input.body, command: input.command ?? null, question_id: input.questionId ?? null,
      agent_delivery: input.agentDelivery ?? null, deliveries: {}, created_at: now(),
    };
  }

  async function post(thread: ThreadRow, body: string, opts: FactoryMessageOptions): Promise<MessageRow | null> {
    const text = truncateBytes(body.trim(), FACTORY_LIMITS.messageBytes);
    if (!text) return null;
    const id = newFactoryId("msg");
    const input: AppendMessageInput = {
      id, threadId: thread.id, author: opts.author, authorName: opts.authorName ?? null, member: false, channel: "control_tower",
      sourceId: opts.sourceId ?? `factory:${id}`, body: text, questionId: opts.questionId ?? null, agentDelivery: null,
    };
    const existing = await store.findMessageBySource(input.channel, input.sourceId);
    if (existing) return existing;
    const replyTo = opts.replyToMessageId ? (await store.getMessage(opts.replyToMessageId)) ?? null : null;
    const context: ThreadDeliveryContext = { replyTo };
    const targets = await planTargets(draftRow(input), thread, context);
    const { message, duplicate } = await store.transaction((tx) => appendWithDeliveries(tx, input, targets));
    if (duplicate) return message;
    dispatch(message, thread, context, targets);
    publish(message);
    return message;
  }

  async function resolveThread(input: ReceiveMessageInput): Promise<ThreadRow | null> {
    if (input.threadId) return (await store.getThread(input.threadId)) ?? null;
    if (input.runId) return (await store.threadForRun(input.runId)) ?? null;
    if (input.employeeId) {
      const existing = await store.threadForEmployee(input.employeeId);
      if (existing) return existing;
      if (!(await store.getEmployee(input.employeeId))) return null;
      return store.createThread({ id: newFactoryId("thr"), kind: "employee", employeeId: input.employeeId });
    }
    return null;
  }

  /**
   * Apply a stored member command, then mark it applied. A command whose apply
   * was interrupted stays `COMMAND_UNAPPLIED` and runs again on a retry.
   */
  async function runCommand(thread: ThreadRow, message: MessageRow): Promise<ReceiveMessageResult> {
    // A retry arriving while the first attempt is still applying is a duplicate, not a second apply.
    if (applying.has(message.id)) return { ok: true, message, duplicate: true, handling: "duplicate", reply: null };
    const parsed = parseFactoryCommand(message.body);
    let reply: string | null = null;
    if (applying.size < MAX_APPLYING_COMMANDS) applying.add(message.id);
    try {
      if (parsed) reply = await applyMemberCommand(commandContext, { thread, message, command: parsed.command, note: parsed.note, channel: message.channel as ThreadChannel });
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      reply = factoryErrorCopy(error.code);
    } finally {
      applying.delete(message.id);
    }
    await store.setAgentDelivery([message.id], [COMMAND_UNAPPLIED], "handled");
    if (reply) await post(thread, reply, { author: await systemAuthor(thread), replyToMessageId: message.id, sourceId: `command:${message.id}` });
    return { ok: true, message: { ...message, agent_delivery: "handled" }, duplicate: false, handling: "command", reply };
  }

  /** A repeated message: a member command whose apply was interrupted runs now; anything else is a duplicate. */
  async function resumeDuplicate(existing: MessageRow): Promise<ReceiveMessageResult> {
    if (existing.command && existing.member && existing.agent_delivery === COMMAND_UNAPPLIED) {
      const thread = await store.getThread(existing.thread_id);
      if (thread) return runCommand(thread, existing);
    }
    return { ok: true, message: existing, duplicate: true, handling: "duplicate", reply: null };
  }

  async function receive(input: ReceiveMessageInput): Promise<ReceiveMessageResult> {
    const body = input.body.trim();
    if (!body || utf8Bytes(body) > FACTORY_LIMITS.messageBytes) return { ok: false, code: "payload_too_large" };
    if (isFactoryAuthor(input.author) || options.isOwnAuthor?.(input.author)) return { ok: false, code: "dropped_own_event" };
    const thread = await resolveThread(input);
    if (!thread) return { ok: false, code: "not_found" };
    const existing = await store.findMessageBySource(input.channel, input.sourceId);
    if (existing) return resumeDuplicate(existing);
    if (await store.countMessagesSince(thread.id, new Date(now().getTime() - 60_000)) >= FACTORY_LIMITS.messagesPerMinutePerThread) {
      return { ok: false, code: "rate_limited" };
    }
    if (await store.countUndelivered(thread.id) >= FACTORY_LIMITS.undeliveredPerThread) return { ok: false, code: "rate_limited" };

    const parsed = input.member ? parseFactoryCommand(body) : null;
    const base = {
      id: newFactoryId("msg"), threadId: thread.id, author: input.author, authorName: input.authorName ?? null, member: input.member,
      channel: input.channel, sourceId: input.sourceId, body,
    };
    const context: ThreadDeliveryContext = { replyTo: null };
    const targets = await planTargets(draftRow({ ...base, command: parsed?.command ?? null }), thread, context);
    if (parsed) {
      const { message, duplicate } = await store.transaction((tx) => appendWithDeliveries(tx, { ...base, command: parsed.command, agentDelivery: COMMAND_UNAPPLIED }, targets));
      if (duplicate) return resumeDuplicate(message);
      dispatch(message, thread, context, targets);
      publish(message);
      return runCommand(thread, message);
    }

    // A member's plain message may answer an open question; the answer and the message commit together.
    // A raced redelivery that turns out to be a duplicate rolls back, so it never answers a second question.
    let stored;
    try {
      stored = await store.transaction(async (tx) => {
        const answer = input.member && thread.run_id
          ? await answerFromMessage(tx, { thread, message: { author: input.author, body, channel: input.channel }, questionId: input.questionId })
          : { kind: "none" as const };
        const appended = await appendWithDeliveries(tx, {
          ...base,
          questionId: answer.kind === "none" ? input.questionId ?? null : answer.question.id,
          agentDelivery: answer.kind === "answered" || input.skipAgentDelivery ? "handled" : "pending",
        }, targets);
        if (appended.duplicate) throw new DuplicateMessage(appended.message);
        return { answer, message: appended.message };
      });
    } catch (error) {
      if (!(error instanceof DuplicateMessage)) throw error;
      return { ok: true, message: error.existing, duplicate: true, handling: "duplicate", reply: null };
    }
    const { message, answer } = stored;
    dispatch(message, thread, context, targets);
    publish(message);
    if (answer.kind === "answered") {
      await notifyAnswered(commandContext, answer.question);
      return { ok: true, message, duplicate: false, handling: "answer", reply: null };
    }
    let reply: string | null = null;
    if (answer.kind === "already_answered" && input.questionId) {
      reply = ALREADY_ANSWERED_REPLY;
      await post(thread, reply, { author: await systemAuthor(thread), replyToMessageId: message.id });
    }
    if (!input.skipAgentDelivery) options.delivery?.kick(thread.id);
    return { ok: true, message, duplicate: false, handling: input.member ? "agent" : "information", reply };
  }

  async function flushOnce(): Promise<number> {
    let attempted = 0;
    for (const adapter of adapters.values()) {
      const due = await store.dueDeliveries(adapter.channel, 20);
      for (const row of due) {
        if (stopped) return attempted;
        const [message, thread] = [await store.getMessage(row.message_id), await store.getThread(row.thread_id)];
        if (!message || !thread) continue;
        // Skips a delivery the mirror is already sending, or one that finished since the query.
        if (await claimAndAttempt(adapter, message, thread, { replyTo: null })) attempted += 1;
      }
    }
    return attempted;
  }

  /** One flush at a time: a timer tick during a slow flush joins it instead of starting another. */
  function flush(): Promise<number> {
    flushing ??= flushOnce().finally(() => { flushing = null; });
    return flushing;
  }

  return {
    async openRunThread(run, card) {
      const thread = await store.createThread({ id: newFactoryId("thr"), kind: "run", runId: run.id, chatId: card?.chatId ?? null });
      if (card?.chatId && thread.chat_id !== card.chatId) await store.updateThreadLinks(thread.id, { chatId: card.chatId });
      return { threadId: thread.id };
    },
    async openEmployeeThread(employee) {
      const thread = await store.createThread({ id: newFactoryId("thr"), kind: "employee", employeeId: employee.id });
      return { threadId: thread.id };
    },
    async postFactoryMessage(threadId, body, opts) {
      const thread = await store.getThread(threadId);
      if (!thread) return null;
      const message = await post(thread, body, opts);
      return message ? { messageId: message.id } : null;
    },
    receiveMessage: receive,
    registerAdapter(adapter) {
      if (!adapters.has(adapter.channel) && adapters.size >= MAX_ADAPTERS) throw new FactoryError("internal_error", 500);
      adapters.set(adapter.channel, adapter);
      return { dispose: () => { if (adapters.get(adapter.channel) === adapter) adapters.delete(adapter.channel); } };
    },
    setCoordinator(next) {
      coordinator = next;
    },
    flushDeliveries: flush,
    async idle() {
      while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
    },
    start(intervalMs = 30_000) {
      if (timer) return;
      stopped = false;
      timer = setInterval(() => {
        void flush().catch((error: unknown) => log("delivery flush failed", error));
      }, Math.max(5_000, intervalMs));
      timer.unref?.();
      options.delivery?.start(intervalMs);
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await options.delivery?.stop();
      await Promise.allSettled([...inFlight, flushing ?? Promise.resolve(0)]);
    },
    internals: {
      store,
      coordinator: () => coordinator,
      log,
      kickDelivery: (threadId) => options.delivery?.kick(threadId),
      systemAuthor,
    },
  };
}
