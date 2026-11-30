/**
 * Mirrors a thread's factory messages to its Linear agent session as
 * activities (spec 2730 "Channel details"): progress → `thought`, questions →
 * `elicitation`, agent replies and summaries → `response`, failures (fixed
 * error copy) → `error`. A run without a session yet opens one on the linked
 * issue (the platform calls `agentSessionCreateOnIssue`).
 *
 * Only factory-side messages are mirrored (the thread service never hands
 * people's messages to an adapter without `mirrorsPeople`), and Linear's own
 * messages never echo back. Every post carries `<message id>:linear` as its
 * idempotency key, so the outbox may retry a transient failure without
 * duplicating an activity.
 */
import { FACTORY_ERROR_COPY } from "@matrix-os/contracts/factory";
import type { FactoryRepository, MessageRow, ThreadRow } from "../../store/repository.js";
import type { DeliveryState, ReceiveMessageInput, ThreadChannelAdapter } from "../../threads/types.js";
import type { LinearActivityClient, LinearActivityKind } from "./activity-client.js";
import { KeyedSerializer, KeyedSerializerSaturatedError, drainQueued, type PendingLinearLink, type PendingLinearLinks } from "./links.js";

export type LinearAdapterStore = Pick<FactoryRepository, "getThread" | "getRun" | "bindThreadLinearIfUnbound" | "setThreadLinearSessionIfUnset">;

const BODY_LIMIT = 8 * 1024;
const RETRY_AFTER_MS = 30_000;
const FACTORY_AUTHOR = /^(factory|employee|system):/;
const ERROR_COPY: readonly string[] = Object.values(FACTORY_ERROR_COPY);

export function linearActivityKindFor(message: Pick<MessageRow, "author" | "body" | "question_id">): LinearActivityKind {
  if (message.question_id) return "elicitation";
  if (message.author.startsWith("employee:")) return "response";
  if (ERROR_COPY.some((copy) => message.body.startsWith(copy))) return "error";
  return "thought";
}

/**
 * Employee replies end with the employee's signature ("— Ada · Engineer"); without one they lead with the
 * author's name as before. Factory messages are unsigned.
 */
function bodyFor(message: Pick<MessageRow, "author_name" | "body">, kind: LinearActivityKind, signature: string | null = null): string {
  // The signature and name prefix are kept whole; only the message body is cut to fit the 8 KiB limit.
  const prefix = !signature && kind === "response" && message.author_name ? `${message.author_name}: ` : "";
  const suffix = signature ? `\n\n— ${signature}` : "";
  const full = `${prefix}${message.body}${suffix}`;
  if (Buffer.byteLength(full, "utf8") <= BODY_LIMIT) return full;
  const budget = BODY_LIMIT - 3 - Buffer.byteLength(prefix + suffix, "utf8");
  if (budget <= 0) return cut(full, BODY_LIMIT - 3) + "...";
  return `${prefix}${cut(message.body, budget)}...${suffix}`;
}

/** The longest prefix of `text` within `maxBytes` of UTF-8, never splitting a surrogate pair. */
function cut(text: string, maxBytes: number): string {
  let end = Math.min(text.length, maxBytes);
  while (end > 0 && Buffer.byteLength(text.slice(0, end), "utf8") > maxBytes) end -= 1;
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end -= 1;
  return text.slice(0, end);
}

export interface LinearIdentityPort {
  /** "Ada · Engineer" for an employee; null keeps the plain body. */
  signature(employeeId: string): Promise<string | null>;
  /** The run in Control Tower, set as the session's external link (best effort); null skips it. */
  runUrl?(runId: string): string | null;
}

export function createLinearThreadAdapter(deps: {
  store: LinearAdapterStore;
  activities: LinearActivityClient;
  pending: PendingLinearLinks;
  /** `FactoryThreads.receiveMessage`: replays Linear messages that arrived before the run's thread existed. */
  receive?: (input: ReceiveMessageInput) => Promise<unknown>;
  identity?: LinearIdentityPort;
}): ThreadChannelAdapter {
  /** One delivery per thread at a time, so two messages never both open a Linear session. */
  const serializer = new KeyedSerializer();

  async function signatureFor(message: MessageRow): Promise<string | null> {
    const employeeId = /^employee:(emp_[A-Za-z0-9_-]{6,64})$/.exec(message.author)?.[1];
    if (!employeeId || !deps.identity) return null;
    try {
      return await deps.identity.signature(employeeId);
    } catch (error: unknown) {
      // A failed lookup never blocks delivery; the reply goes out with the author's name instead.
      console.warn("[factory-linear] employee signature lookup failed", error instanceof Error ? error.name : "unknown");
      return null;
    }
  }

  function externalUrlFor(thread: ThreadRow): string | null {
    if (!thread.run_id || !deps.identity?.runUrl) return null;
    const url = deps.identity.runUrl(thread.run_id);
    return url && /^https:\/\//.test(url) && url.length <= 500 ? url : null;
  }

  /** The pending link kept at intake for this thread's card, if any. */
  async function pendingFor(thread: ThreadRow): Promise<{ taskId: string; link: PendingLinearLink } | null> {
    if (!thread.run_id || deps.pending.size === 0) return null;
    const run = await deps.store.getRun(thread.run_id);
    const link = run ? deps.pending.peek(run.task_id) : null;
    return run && link ? { taskId: run.task_id, link } : null;
  }

  /** The thread as stored now, binding a link kept at intake for a card claimed later. */
  async function linked(threadId: string, given: ThreadRow): Promise<ThreadRow> {
    // Re-read: an earlier delivery may have just bound the link or opened the session.
    const thread = (await deps.store.getThread(threadId)) ?? given;
    const pending = await pendingFor(thread);
    if (!pending) return thread;
    // Saved first, so intake delivers new follow-ups to this thread instead of queuing them behind the replay.
    // Guarded in the write: intake may have linked the thread (a member's newer session) since the read above.
    const saved = thread.linear_organization_id ? thread : await deps.store.bindThreadLinearIfUnbound(thread.id, {
      organizationId: pending.link.organizationId, issueId: pending.link.issueIdentifier, sessionId: pending.link.sessionId,
    });
    const drained = deps.receive ? await drainQueued(deps.pending, pending.taskId, thread.id, deps.receive) : true;
    // Dropped only once the thread holds it and every queued message was handed over: a failure or a
    // busy thread leaves it for the next delivery.
    if (drained) deps.pending.delete(pending.taskId);
    return saved;
  }

  async function attempt(message: MessageRow, original: ThreadRow): Promise<DeliveryState> {
    const thread = await linked(original.id, original);
    const organizationId = thread.linear_organization_id;
    if (!organizationId || (!thread.linear_session_id && !thread.linear_issue_id)) return "skipped";
    const kind = linearActivityKindFor(message);
    const externalUrl = externalUrlFor(thread);
    const result = await deps.activities.post({
      clientMessageId: `${message.id}:linear`,
      organizationId,
      ...(thread.linear_session_id ? { sessionId: thread.linear_session_id } : { issueIdentifier: thread.linear_issue_id! }),
      kind,
      body: bodyFor(message, kind, await signatureFor(message)),
      ...(externalUrl ? { externalUrl } : {}),
    });
    if (!result.ok) return result.transient ? { state: "pending", code: "linear_unavailable", retryAfterMs: RETRY_AFTER_MS } : { state: "failed", code: "linear_unavailable" };
    // Only a post that opened a session saves it, and only while the thread still has none: a retry replays its
    // first attempt's session, which must never replace a session a member linked since.
    if (!thread.linear_session_id && result.sessionId) await deps.store.setThreadLinearSessionIfUnset(thread.id, result.sessionId);
    return { state: "delivered", externalId: result.activityId };
  }

  return {
    channel: "linear",
    async appliesTo(message, thread) {
      if (message.channel === "linear" || !FACTORY_AUTHOR.test(message.author)) return false;
      if (thread.linear_organization_id) return true;
      // Binding happens in `deliver`, under the thread's lock.
      return Boolean(await pendingFor(thread));
    },
    async deliver(message, original): Promise<DeliveryState> {
      if (message.channel === "linear" || !FACTORY_AUTHOR.test(message.author) || !message.body.trim()) return "skipped";
      try {
        return await serializer.run(original.id, () => attempt(message, original));
      } catch (error) {
        if (!(error instanceof KeyedSerializerSaturatedError)) throw error;
        return { state: "pending", code: "linear_unavailable", retryAfterMs: RETRY_AFTER_MS };
      }
    },
  };
}
