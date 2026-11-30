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
import type { DeliveryState, ThreadChannelAdapter } from "../../threads/types.js";
import type { LinearActivityClient, LinearActivityKind } from "./activity-client.js";
import type { PendingLinearLinks } from "./links.js";

export type LinearAdapterStore = Pick<FactoryRepository, "getThread" | "getRun" | "updateThreadLinks">;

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

function bodyFor(message: Pick<MessageRow, "author_name" | "body">, kind: LinearActivityKind): string {
  const named = kind === "response" && message.author_name ? `${message.author_name}: ${message.body}` : message.body;
  if (Buffer.byteLength(named, "utf8") <= BODY_LIMIT) return named;
  let end = Math.min(named.length, BODY_LIMIT - 3);
  while (end > 0 && Buffer.byteLength(named.slice(0, end), "utf8") > BODY_LIMIT - 3) end -= 1;
  return `${named.slice(0, end)}...`;
}

export function createLinearThreadAdapter(deps: {
  store: LinearAdapterStore;
  activities: LinearActivityClient;
  pending: PendingLinearLinks;
}): ThreadChannelAdapter {
  /** The thread with its Linear link, binding a link kept at intake for a card claimed later. */
  async function linked(given: ThreadRow): Promise<ThreadRow> {
    if (given.linear_organization_id || !given.run_id) return given;
    // Bound since this row was read (by intake, or by `appliesTo` for this same message).
    const thread = (await deps.store.getThread(given.id)) ?? given;
    if (thread.linear_organization_id || !thread.run_id) return thread;
    const run = await deps.store.getRun(thread.run_id);
    const link = run ? deps.pending.take(run.task_id) : null;
    if (!link) return thread;
    return deps.store.updateThreadLinks(thread.id, {
      linearOrganizationId: link.organizationId, linearIssueId: link.issueIdentifier,
      ...(link.sessionId ? { linearSessionId: link.sessionId } : {}),
    });
  }

  return {
    channel: "linear",
    async appliesTo(message, thread) {
      if (message.channel === "linear" || !FACTORY_AUTHOR.test(message.author)) return false;
      if (thread.linear_organization_id) return true;
      if (!thread.run_id || deps.pending.size === 0) return false;
      return Boolean((await linked(thread)).linear_organization_id);
    },
    async deliver(message, original): Promise<DeliveryState> {
      if (message.channel === "linear" || !FACTORY_AUTHOR.test(message.author) || !message.body.trim()) return "skipped";
      const thread = await linked(original);
      const organizationId = thread.linear_organization_id;
      if (!organizationId || (!thread.linear_session_id && !thread.linear_issue_id)) return "skipped";
      const kind = linearActivityKindFor(message);
      const result = await deps.activities.post({
        clientMessageId: `${message.id}:linear`,
        organizationId,
        ...(thread.linear_session_id ? { sessionId: thread.linear_session_id } : { issueIdentifier: thread.linear_issue_id! }),
        kind,
        body: bodyFor(message, kind),
      });
      if (!result.ok) return result.transient ? { state: "pending", code: "linear_unavailable", retryAfterMs: RETRY_AFTER_MS } : { state: "failed", code: "linear_unavailable" };
      if (result.sessionId !== thread.linear_session_id) await deps.store.updateThreadLinks(thread.id, { linearSessionId: result.sessionId });
      return { state: "delivered", externalId: result.activityId };
    },
  };
}
