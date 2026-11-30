/**
 * Linear intake on the coordinator (spec 2730 "Tasks, intake and always
 * listening", "Talking to employees"). The deliver route hands it every
 * `linear.event`:
 * - a delegation or mention (`session.created`) finds or creates the card
 *   linked to the issue, assigns it to the factory and claims it; the
 *   session joins the run's thread and the mention's text reaches it once;
 * - session prompts and issue comments become thread messages;
 * - Linear's stop signal becomes `/stop` (acting only for project members).
 * Work is serialized per issue and every step is idempotent (card create key,
 * one active run per card, message dedupe on the Linear id), so a delegation,
 * a comment and a board sync of the same issue end as one card and one run.
 */
import { createHash } from "node:crypto";
import {
  ACTIVE_RUN_STATUSES, FactoryError, factoryActor, factoryErrorBody, factoryErrorCopy,
  type FactoryRelayMessageOf, type RunStatus,
} from "@matrix-os/contracts/factory";
import type { ActorRef } from "@matrix-os/contracts/project-tasks";
import type { FactoryRepository, ThreadRow } from "../../store/repository.js";
import type { FactoryThreads } from "../../threads/thread-service.js";
import type { ReceiveMessageInput } from "../../threads/types.js";
import type { FactoryDeliverHandler, FactoryRelayResult } from "../../relay/types.js";
import type { LinearActivityClient } from "./activity-client.js";
import type { LinearBoardPort } from "./board-port.js";
import { BoundedRecentSet, KeyedSerializer, drainQueued, type PendingLinearLinks, type QueuedLinearMessage } from "./links.js";
import { parseLinearEventPayload, type LinearAuthor, type ParsedLinearEvent } from "./payloads.js";

export type LinearEventMessage = FactoryRelayMessageOf<"linear.event">;

/** The slice of `FactoryClaimResult` intake reads. */
export type LinearClaimResult = { ok: true } | { ok: false; code: string };

/** Fixed copy (spec "Error policy"). */
export const LINEAR_INTAKE_COPY = {
  notMember: "Only members of this project can start factory work. Ask a project member to delegate the issue.",
  noFactory: "No factory listens to Linear yet. Add a Linear trigger to a factory in Matrix first.",
} as const;

export type LinearIntakeStore = Pick<FactoryRepository,
  "findActiveRunForTask" | "getRun" | "threadForRun" | "findThreadByLinearSession" | "findThreadsByLinearIssue" | "updateThreadLinks" | "setThreadLinearSessionIfUnset" | "markTriggerSeen"
  | "linearIssueTask" | "linkLinearIssue">;

/** What intake hands `FactoryThreads.receiveMessage` (owner C), which stores it once per (channel, source id), applies member commands and routes the rest. */
export type LinearInboundMessage = ReceiveMessageInput & { threadId: string; channel: "linear" };

export interface LinearIntakeDeps {
  store: LinearIntakeStore;
  board: LinearBoardPort;
  /** `FactoryCoordinator.claimCard` (owner A): `{ ok: false, code }` when the card cannot start now (a thrown `FactoryError` is tolerated too). */
  coordinator: { claimCard(taskId: string, source: "linear"): Promise<LinearClaimResult> };
  threads: Pick<FactoryThreads, "receiveMessage" | "openRunThread">;
  /** Project membership (spec 2689) of the Matrix actor the platform resolved for the author. */
  members: {
    isMember(userId: string | null, projectSlug: string): Promise<boolean>;
    /**
     * The owner's manual link for a Linear user the platform could not match by email (Control Tower
     * "Linked accounts"), or null. Used only when the platform resolved no Matrix actor.
     */
    userForLinearUser?(organizationId: string, linearUserId: string): Promise<string | null>;
  };
  /** Factories whose file has a `linear` trigger, in a stable order; the first serves Linear in Phase 1. */
  factories: { linearFactories(): Promise<Array<{ factoryId: string; projectSlug: string }>> };
  activities: LinearActivityClient;
  pending: PendingLinearLinks;
  log?: (message: string) => void;
}

/** The waiting delegation already keeps its maximum of queued messages: the delivery fails so the platform retries it. */
class LinearQueueFullError extends Error {
  constructor() {
    super("queued Linear messages full");
    this.name = "LinearQueueFullError";
  }
}

const ok = (body: Record<string, unknown> = {}): FactoryRelayResult => ({ status: 200, body: { ok: true, ...body } });
const active = (status: string) => (ACTIVE_RUN_STATUSES as readonly string[]).includes(status as RunStatus);
const keyFor = (eventId: string, purpose: string) => `lin-${purpose}-${createHash("sha256").update(eventId).digest("hex").slice(0, 32)}`;

export interface LinearIntake {
  handle: FactoryDeliverHandler<LinearEventMessage>;
}

export function createLinearIntake(deps: LinearIntakeDeps): LinearIntake {
  const log = deps.log ?? ((message: string) => console.warn(`[factory-linear] ${message}`));
  const serializer = new KeyedSerializer();
  /** Comments whose receipt was stored but whose delivery failed; the platform retries within 60 s. */
  const failedComments = new BoundedRecentSet(1024, 10 * 60 * 1000);

  async function author(event: ParsedLinearEvent, projectSlug: string): Promise<{ author: string; name: string; member: boolean }> {
    const person: LinearAuthor | null = event.payload.author;
    if (!person) return { author: "external:linear:unknown", name: "Linear user", member: false };
    let member = false;
    let actorId = event.payload.actorId;
    try {
      if (!actorId && deps.members.userForLinearUser) actorId = await deps.members.userForLinearUser(event.organizationId, person.linearUserId);
      member = Boolean(actorId) && await deps.members.isMember(actorId, projectSlug);
    } catch (error) {
      // A failed lookup never grants: the author is treated as a non-member.
      log(`member lookup failed: ${error instanceof Error ? error.name : "unknown"}`);
    }
    return member
      ? { author: `user:${actorId}`, name: person.name, member: true }
      : { author: `external:linear:${person.linearUserId}`, name: person.name, member: false };
  }

  async function reply(event: ParsedLinearEvent, body: string, purpose: string): Promise<void> {
    const result = await deps.activities.post({
      clientMessageId: keyFor(event.eventId, purpose), organizationId: event.organizationId,
      ...(event.payload.sessionId ? { sessionId: event.payload.sessionId } : { issueIdentifier: event.payload.issue.identifier }),
      kind: "response", body,
    });
    if (!result.ok) log(`intake reply failed (${result.transient ? "transient" : "refused"})`);
  }

  /**
   * The thread an event belongs to: its session's thread, else the issue's newest thread (an active run first).
   * With `activeOnly`, only a thread whose run is still active counts (a newer delegation is waiting for its run).
   */
  async function threadFor(event: ParsedLinearEvent, activeOnly = false): Promise<ThreadRow | null> {
    // Issue keys such as ENG-600 repeat across Linear workspaces: only this workspace's threads count.
    const sameWorkspace = (thread: ThreadRow) => thread.linear_organization_id === event.organizationId;
    const isActive = async (thread: ThreadRow) => {
      const run = thread.run_id ? await deps.store.getRun(thread.run_id) : undefined;
      return Boolean(run && active(run.status));
    };
    if (event.payload.sessionId) {
      const bySession = await deps.store.findThreadByLinearSession(event.payload.sessionId);
      if (bySession && sameWorkspace(bySession) && (!activeOnly || await isActive(bySession))) return bySession;
    }
    const threads = (await deps.store.findThreadsByLinearIssue(event.payload.issue.identifier)).filter(sameWorkspace);
    for (const thread of threads) {
      if (await isActive(thread)) return thread;
    }
    return activeOnly ? null : threads[0] ?? null;
  }

  /** The card of this workspace's delegation that is still waiting for its run (kept in `pending`), if any. */
  async function waitingTask(event: ParsedLinearEvent): Promise<string | null> {
    const taskId = await deps.store.linearIssueTask(event.organizationId, event.payload.issue.id);
    return taskId && deps.pending.peek(taskId)?.organizationId === event.organizationId ? taskId : null;
  }

  async function link(thread: Pick<ThreadRow, "id">, event: ParsedLinearEvent): Promise<void> {
    await deps.store.updateThreadLinks(thread.id, {
      linearOrganizationId: event.organizationId,
      linearIssueId: event.payload.issue.identifier,
      ...(event.payload.sessionId ? { linearSessionId: event.payload.sessionId } : {}),
    });
  }

  async function inbound(event: ParsedLinearEvent, projectSlug: string, sourceId: string): Promise<QueuedLinearMessage & { channel: "linear" }> {
    const who = await author(event, projectSlug);
    return { channel: "linear", sourceId, author: who.author, authorName: who.name, member: who.member, body: event.payload.body };
  }

  async function message(thread: Pick<ThreadRow, "id">, event: ParsedLinearEvent, projectSlug: string, sourceId: string): Promise<void> {
    const input: LinearInboundMessage = { ...(await inbound(event, projectSlug, sourceId)), threadId: thread.id };
    const result = await deps.threads.receiveMessage(input);
    // A busy thread stores nothing: fail the delivery so the platform retries it instead of losing a command.
    if (!result.ok && result.code === "rate_limited") throw new Error("thread_rate_limited");
    if (!result.ok && result.code !== "dropped_own_event") log(`message not accepted: ${result.code}`);
  }

  /** The run's project, so command rights follow the run, not the first listed factory; empty (no rights) when unknown. */
  const runProject = (run: { factory_id: string } | undefined, factories: Array<{ factoryId: string; projectSlug: string }>) =>
    (run && factories.find((candidate) => candidate.factoryId === run.factory_id)?.projectSlug) ?? "";

  /** Null when claimed (or another path claimed it first); else the reason the card cannot start now. */
  async function claim(taskId: string): Promise<string | null> {
    try {
      // The coordinator answers a refusal as `{ ok: false, code }`; a throw is tolerated the same way.
      const result = await deps.coordinator.claimCard(taskId, "linear");
      if (result.ok || result.code === "run_already_active") return null;
      return result.code;
    } catch (error) {
      // Already running (another intake path won) or not claimable now: the active run, if any, is used below.
      if (!(error instanceof FactoryError)) throw error;
      if (error.code === "run_already_active") return null;
      if (!["card_not_eligible", "revision_conflict", "max_active_runs", "employee_unavailable"].includes(error.code)) throw error;
      return error.code;
    }
  }

  async function intake(event: ParsedLinearEvent, factory: { factoryId: string; projectSlug: string }, factories: Array<{ factoryId: string; projectSlug: string }>): Promise<FactoryRelayResult> {
    const existing = await threadFor(event);
    const existingRun = existing?.run_id ? await deps.store.getRun(existing.run_id) : undefined;
    if (existing && existingRun && active(existingRun.status)) {
      const projectSlug = runProject(existingRun, factories);
      const who = await author(event, projectSlug);
      // Only a member may move the run's updates to a new session; a non-member's mention stays information only.
      if (who.member) await link(existing, event);
      if (event.payload.body.trim() && event.payload.commentId) await message(existing, event, projectSlug, `comment:${event.payload.commentId}`);
      return ok({ runId: existingRun.id, linked: true });
    }
    const who = await author(event, factory.projectSlug);
    if (!who.member) {
      await reply(event, LINEAR_INTAKE_COPY.notMember, "not-member");
      return ok({ ignored: "not_a_member" });
    }
    const issueId = event.payload.issue.id;
    const card = await deps.board.ensureLinkedCard({
      projectSlug: factory.projectSlug, organizationId: event.organizationId, issue: event.payload.issue,
      assignee: factoryActor(factory.factoryId) as ActorRef, knownTaskId: await deps.store.linearIssueTask(event.organizationId, issueId),
    });
    await deps.store.linkLinearIssue(event.organizationId, issueId, card.taskId);
    // Kept before the claim: the run's startup messages (posted while claiming) bind it, and a run
    // queued behind maxActiveRuns binds it when the reconcile tick claims the card later.
    deps.pending.set(card.taskId, {
      organizationId: event.organizationId, sessionId: event.payload.sessionId, issueIdentifier: event.payload.issue.identifier,
    });
    // The mention's own text ("@Matrix fix this for Safari only") is the requester's instruction: handed to the run
    // once, with the queue, under the comment's source id (its `comment.created` event is then a duplicate).
    if (event.payload.body.trim() && event.payload.commentId) {
      deps.pending.queue(card.taskId, {
        channel: "linear", sourceId: `comment:${event.payload.commentId}`, author: who.author, authorName: who.name, member: who.member, body: event.payload.body,
      });
    }
    const refused = await claim(card.taskId);
    const run = await deps.store.findActiveRunForTask(card.taskId);
    if (!run && refused === "card_not_eligible") {
      // Done, canceled or in progress by a person: say so in Linear instead of waiting silently.
      deps.pending.delete(card.taskId);
      await reply(event, factoryErrorCopy("card_not_eligible"), "not-eligible");
      return ok({ taskId: card.taskId, ignored: "card_not_eligible" });
    }
    if (!run) return ok({ taskId: card.taskId, queued: true });
    const thread = (await deps.store.threadForRun(run.id)) ?? { id: (await deps.threads.openRunThread(run, null)).threadId };
    await link(thread, event);
    // Messages a busy thread refused stay pending; the thread adapter drains them on its next delivery.
    if (await drainQueued(deps.pending, card.taskId, thread.id, deps.threads.receiveMessage)) deps.pending.delete(card.taskId);
    return ok({ taskId: card.taskId, runId: run.id });
  }

  async function route(event: ParsedLinearEvent): Promise<FactoryRelayResult> {
    const factories = await deps.factories.linearFactories();
    const factory = factories[0];
    if (event.kind === "session.created") {
      if (!factory) {
        await reply(event, LINEAR_INTAKE_COPY.noFactory, "no-factory");
        return ok({ ignored: "no_factory" });
      }
      return intake(event, factory, factories);
    }
    const sourceId = event.kind === "comment.created" ? `comment:${event.payload.commentId}`
      : event.kind === "session.stop" ? `stop:${event.payload.activityId ?? event.payload.sessionId}`
        : `activity:${event.payload.activityId}`;
    // A delegation waiting for its run (behind maxActiveRuns) owns the issue's follow-ups, not an earlier finished run.
    const waiting = await waitingTask(event);
    let thread = await threadFor(event, Boolean(waiting));
    if (!thread && waiting) {
      if (!event.payload.body.trim()) return ok({ ignored: "empty" });
      // Kept for the run's thread instead of dropped; the queued card was created in the serving factory's project by `intake`.
      if (deps.pending.queue(waiting, await inbound(event, factory?.projectSlug ?? "", sourceId))) return ok({ taskId: waiting, queued: true });
      // Not acknowledged: the receipt stays open (a comment stays retryable) until the run's thread takes it.
      if (deps.pending.peek(waiting)) throw new LinearQueueFullError();
      // The run's thread saved the link meanwhile (it does so before dropping the pending entry): deliver there.
      thread = await threadFor(event);
    }
    if (!thread) return ok({ ignored: "no_thread" });
    // Guarded in the write: the thread adapter may have saved a session since `threadFor` read the thread.
    if (event.payload.sessionId && !thread.linear_session_id) await deps.store.setThreadLinearSessionIfUnset(thread.id, event.payload.sessionId);
    if (!event.payload.body.trim()) return ok({ ignored: "empty" });
    const run = thread.run_id ? await deps.store.getRun(thread.run_id) : undefined;
    await message(thread, event, runProject(run, factories), sourceId);
    return ok({ threadId: thread.id });
  }

  return {
    async handle(raw) {
      const event = parseLinearEventPayload(raw);
      if (!event) return { status: 400, body: factoryErrorBody("invalid_request") };
      try {
        return await serializer.run(event.payload.issue.id, async () => {
          // A mention is both a session and a comment: whichever is handled first claims the comment id,
          // so the mention text never reaches the agent twice (or as a stray message on a new run).
          if (event.kind === "comment.created" && !(await deps.store.markTriggerSeen("linear", event.eventId)) && !failedComments.has(event.eventId)) {
            return ok({ duplicate: true });
          }
          let result: FactoryRelayResult;
          try {
            result = await route(event);
          } catch (error) {
            // The receipt is already stored: remember the comment so the platform's retry delivers it.
            if (event.kind === "comment.created") failedComments.add(event.eventId);
            throw error;
          }
          if (event.kind === "comment.created") failedComments.delete(event.eventId);
          if (event.kind === "session.created" && event.payload.commentId) await deps.store.markTriggerSeen("linear", `comment:${event.payload.commentId}`);
          else if (event.kind !== "comment.created") await deps.store.markTriggerSeen("linear", event.eventId);
          return result;
        });
      } catch (error) {
        log(`intake failed: ${error instanceof Error ? error.name : "unknown"}`);
        // 503 lets the platform retry within its 60 s window; every step above is idempotent.
        return { status: 503, body: factoryErrorBody("internal_error") };
      }
    },
  };
}
