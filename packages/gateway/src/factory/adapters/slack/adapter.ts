/**
 * Slack thread adapter for the coordinator (spec 2730 "Talking to employees",
 * Slack). It implements the thread service's `ThreadChannelAdapter`: the
 * thread service owns the `factory_deliveries` outbox and its retry loop, and
 * this adapter makes one attempt per call and reports the outcome:
 * - a run thread without a Slack thread gets a root post first (or adopts the
 *   mention that created its card), then every message is a thread reply
 * - 429 → `pending` with Slack's delay; transient → `pending` (outbox backoff)
 * - `uncertain` (the post may exist) is final and never replayed
 * Calls for one thread run one at a time, in call order, so live messages keep
 * their order and two first messages never race to post two roots.
 */
import type { MessageRow, ThreadRow } from "../../store/threads-store.js";
import type { FactoryRepository } from "../../store/repository.js";
import type { DeliveryOutcome, ThreadChannelAdapter } from "../../threads/types.js";
import type { FactorySlackClient, SlackPostOutcome } from "./client.js";
import { formatRunRoot, formatSlackMessage } from "./format.js";

export type SlackAdapterStore = Pick<FactoryRepository, "getThread" | "getRun" | "updateThreadLinks">;

export interface SlackThreadOrigin { channel: string; ts: string }

export interface SlackThreadAdapterOptions {
  store: SlackAdapterStore;
  client: FactorySlackClient;
  /** The factory channel for a run thread with no Slack thread yet (factory file `thread.slackChannel`); null skips Slack. */
  resolveChannel(thread: ThreadRow): Promise<string | null>;
  now?: () => Date;
}

export interface SlackThreadAdapter extends ThreadChannelAdapter {
  readonly channel: "slack";
  /** A Slack mention created this card: its run's thread lives under that message. */
  rememberOrigin(taskId: string, origin: SlackThreadOrigin): void;
  /** Drop in-memory state (shutdown). */
  close(): void;
}

const MAX_ORIGINS = 256;
const ORIGIN_TTL_MS = 60 * 60 * 1000;
const MAX_UNCERTAIN_ROOTS = 256;
const MAX_THREAD_QUEUES = 256;

function remember<K, V>(map: Map<K, V>, key: K, value: V, cap: number): void {
  map.delete(key);
  while (map.size >= cap) map.delete(map.keys().next().value as K);
  map.set(key, value);
}

function outcomeOf(outcome: SlackPostOutcome): DeliveryOutcome {
  switch (outcome.kind) {
    case "posted": return { state: "delivered", externalId: outcome.ts };
    case "uncertain": return { state: "uncertain", code: "slack_unavailable" };
    case "rejected": return { state: "failed", code: "slack_unavailable" };
    case "rate_limited": return { state: "pending", code: "rate_limited", retryAfterMs: outcome.retryAfterSeconds * 1000 };
    case "retry": return { state: "pending", code: "slack_unavailable" };
  }
}

export function createSlackThreadAdapter(options: SlackThreadAdapterOptions): SlackThreadAdapter {
  const now = options.now ?? (() => new Date());
  const origins = new Map<string, SlackThreadOrigin & { at: number }>();
  /** Threads whose root post came back uncertain; the next root uses a fresh key. */
  const uncertainRoots = new Map<string, string>();
  /** Per-thread tail of the delivery chain (serializes attempts for one thread). */
  const queues = new Map<string, Promise<void>>();

  function serialize<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(threadId) ?? Promise.resolve();
    const next = previous.then(work);
    // The tail only orders the next attempt; the caller sees this attempt's own result or error.
    const tail = next.then(() => undefined, () => undefined);
    // Past the cap the oldest chain is forgotten: that thread only loses ordering, never a delivery.
    remember(queues, threadId, tail, MAX_THREAD_QUEUES);
    void tail.then(() => { if (queues.get(threadId) === tail) queues.delete(threadId); });
    return next;
  }

  /** The thread's Slack location, posting its root first when needed; or the outcome that stopped it. */
  async function ensureRoot(thread: ThreadRow, messageId: string): Promise<SlackThreadOrigin | DeliveryOutcome> {
    if (thread.slack_channel && thread.slack_thread_ts) return { channel: thread.slack_channel, ts: thread.slack_thread_ts };
    if (thread.kind !== "run" || !thread.run_id) return { state: "skipped" };
    const run = await options.store.getRun(thread.run_id);
    const origin = run ? origins.get(run.task_id) : undefined;
    if (run && origin && now().getTime() - origin.at <= ORIGIN_TTL_MS) {
      await options.store.updateThreadLinks(thread.id, { slackChannel: origin.channel, slackThreadTs: origin.ts });
      origins.delete(run.task_id);
      return { channel: origin.channel, ts: origin.ts };
    }
    const channel = await options.resolveChannel(thread);
    if (!channel) return { state: "skipped" };
    const rootKey = uncertainRoots.get(thread.id) ?? `root.${thread.id}`;
    const outcome = await options.client.post({ clientMessageId: rootKey, channel, text: formatRunRoot(run) });
    if (outcome.kind !== "posted") {
      if (outcome.kind === "uncertain") remember(uncertainRoots, thread.id, `root.${thread.id}.${messageId}`, MAX_UNCERTAIN_ROOTS);
      return outcomeOf(outcome);
    }
    uncertainRoots.delete(thread.id);
    await options.store.updateThreadLinks(thread.id, { slackChannel: channel, slackThreadTs: outcome.ts });
    return { channel, ts: outcome.ts };
  }

  async function attempt(message: MessageRow, threadId: string): Promise<DeliveryOutcome> {
    // Re-read: an earlier call for this thread may have just posted its root.
    const thread = await options.store.getThread(threadId);
    if (!thread) return { state: "skipped" };
    const location = await ensureRoot(thread, message.id);
    if ("state" in location) return location;
    return outcomeOf(await options.client.post({
      clientMessageId: `msg.${message.id}`, channel: location.channel, threadTs: location.ts, text: formatSlackMessage(message),
    }));
  }

  return {
    channel: "slack",
    mirrorsPeople: true,
    appliesTo(message, thread) {
      // A message written in Slack is already there; an employee thread with no Slack link has nowhere to go.
      if (message.channel === "slack") return false;
      return thread.kind === "run" || Boolean(thread.slack_channel && thread.slack_thread_ts);
    },
    deliver(message, thread) {
      return serialize(thread.id, () => attempt(message, thread.id));
    },
    rememberOrigin(taskId, origin) {
      const at = now().getTime();
      for (const [key, value] of origins) if (at - value.at > ORIGIN_TTL_MS) origins.delete(key);
      remember(origins, taskId, { ...origin, at }, MAX_ORIGINS);
    },
    close() {
      origins.clear();
      uncertainRoots.clear();
      queues.clear();
    },
  };
}
