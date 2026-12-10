import { assertBotDraftProposalAuthority, SLACK_REVIEW_PROPOSAL_MARKER } from "./activity-persistence.js";
import { canProposeBotSettings } from "./bot-settings-authority.js";
import { assertPrivateRoutineRun } from "./private-routine-authority.js";
import { CanonicalChatIdSchema, CanonicalChatRunActivitySchema, CanonicalOwnerScopeSchema, type CanonicalChatRunActivity } from "@matrix-os/contracts";
import { sql } from "kysely";
import { assertInputClaim, getChatInputState, pendingInputTransition } from "./input-submission.js";
import { ChatConflictError, ChatNotFoundError, ChatRunNotActiveError } from "./errors.js";
import { currentRunActivitySeq, jsonb, toRun, type ChatOwner } from "./records.js";
import type { AssistantDeltaDependencies, AssistantDeltaExecutor as Executor } from "./assistant-delta-repository.js";
import type { ChatActivityWriteHook } from "./activity-write-hook.js";
export interface ActivityWriteDependencies extends Omit<AssistantDeltaDependencies, 'hook'> { hook?: ChatActivityWriteHook }
const ACTIVE_RUNS = ["accepted", "running", "waiting_for_approval", "waiting_for_input"] as const;
const validateOwner = (owner: ChatOwner) => CanonicalOwnerScopeSchema.parse(owner);
function isTerminalActivity(activity: CanonicalChatRunActivity): boolean {
  return activity.type === "run.error"
    || (activity.type === "run.status"
      && ["completed", "failed", "aborted"].includes(activity.status));
}

function isRetentionProtectedActivity(
  activity: CanonicalChatRunActivity,
  resolvedApprovalIds: readonly string[],
): boolean {
  return isTerminalActivity(activity)
    || (activity.type === "approval.requested" && !resolvedApprovalIds.includes(activity.approvalId));
}

function railTransitionForActivity(activity: CanonicalChatRunActivity): {
  runStatus: "running" | "waiting_for_approval" | "waiting_for_input";
  attention: "none" | "approval_required" | "input_required";
} | undefined {
  switch (activity.type) {
    case "approval.requested":
      return { runStatus: "waiting_for_approval", attention: "approval_required" };
    case "input.requested":
      return { runStatus: activity.asynchronous ? "running" : "waiting_for_input", attention: "input_required" };
    case "approval.resolved":
    case "input.resolved":
      return { runStatus: "running", attention: "none" };
    default:
      return undefined;
  }
}

function canTransitionAgentActivity(
  current: Extract<CanonicalChatRunActivity, { type: "agent.activity" }>,
  next: Extract<CanonicalChatRunActivity, { type: "agent.activity" }>,
): boolean {
  if (current.activityId !== next.activityId || current.kind !== next.kind || current.label !== next.label) return false;
  if (current.status === "running") return true;
  if (current.status === "partial") {
    if (next.status === "running") {
      // A delegated child can report its status again after temporarily losing it.
      const previousChild = current.subagent;
      const nextChild = next.subagent;
      return current.kind === "delegation" && previousChild?.status === "unknown"
        && (nextChild?.status === "running" || nextChild?.status === "waiting")
        && nextChild.agentId === previousChild.agentId && nextChild.parentAgentId === previousChild.parentAgentId;
    }
    return ["partial", "completed", "failed", "cancelled"].includes(next.status);
  }
  return current.status === next.status;
}

export async function appendRunActivities(deps: ActivityWriteDependencies,
    ownerInput: ChatOwner,
    chatId: string,
    runId: string,
    input: CanonicalChatRunActivity[],
    expectedInputClaim?: { requestId: string; submissionId: string },
    signal?: AbortSignal,
  ): Promise<number> {
    const owner = validateOwner(ownerInput);
    if (input.length > 100) throw new ChatConflictError(chatId, 0);
    const activities = input.map((activity) => CanonicalChatRunActivitySchema.parse(activity));
    if (activities.some((activity) => activity.chatId !== chatId || activity.runId !== runId)) {
      throw new ChatConflictError(chatId, 0);
    }
    if (activities.length === 0) return 0;
    expectedInputClaim = expectedInputClaim ? Object.freeze({ ...expectedInputClaim }) : undefined;
    const content = async (trx: Executor) => {
      const current = await deps.selectOwnedChat(trx, owner, CanonicalChatIdSchema.parse(chatId), true, runId);
      if (!current) throw new ChatNotFoundError(chatId);
      const run = await trx.selectFrom("chat_runs").select("id")
        .where("id", "=", runId).where("chat_id", "=", chatId)
        .where("status", "in", [...ACTIVE_RUNS]).executeTakeFirst();
      const existingRun = run ?? await trx.selectFrom("chat_runs").select("id")
        .where("id", "=", runId).where("chat_id", "=", chatId).executeTakeFirst();
      if (existingRun && !run) throw new ChatRunNotActiveError(chatId, runId);
      if (!run) throw new ChatNotFoundError(chatId);
      await assertPrivateRoutineRun(trx, owner, chatId, runId);
      const proposals = activities.filter(activity => activity.type === "bot.draft.proposed"
        || activity.type === "bot.setup.question" || activity.type === "bot.connection.requested");
      if (proposals.length) {
        if (owner.type !== "personal" || current.collaboration || current.project_id || current.lifecycle !== "active"
          || new Set(proposals.map(proposal => proposal.id)).size !== 1
          || new Set(proposals.map(proposal => proposal.proposalId)).size !== 1) throw new ChatConflictError(chatId, Number(current.revision));
        const saved = await trx.selectFrom("chat_runs").selectAll().where("id", "=", runId).where("chat_id", "=", chatId).executeTakeFirstOrThrow();
        if (saved.driver_kind === "matrix_bot" && !await canProposeBotSettings(trx, owner, chatId, runId, proposals[0]!.sessionId)) {
          throw new ChatConflictError(chatId, Number(current.revision));
        }
        for (const proposal of proposals) assertBotDraftProposalAuthority(toRun(saved), {
          type: proposal.type, proposalId: proposal.proposalId, sessionId: proposal.sessionId,
          baseDraftRevision: proposal.baseDraftRevision,
          ...(proposal.type === "bot.connection.requested" ? { resource: proposal.resource }
            : "patch" in proposal ? { patch: proposal.patch } : { question: proposal.question, suggestedReplies: proposal.suggestedReplies }),
        });
        const previous = await trx.selectFrom("chat_run_events").select("id").where("run_id", "=", runId)
          .where(eb => eb.or([
            eb(sql<string>`event->>'type'`, "in", ["bot.draft.proposed", "bot.setup.question", "bot.connection.requested"]),
            eb("slack_review_proposal", "is not", null),
          ])).limit(1).executeTakeFirst();
        if (previous && previous.id !== proposals[0]!.id) throw new ChatConflictError(chatId, Number(current.revision));
      }
      if (expectedInputClaim) {
        const state = await getChatInputState(trx, owner, { chatId, runId, requestId: expectedInputClaim.requestId });
        if (state.resolved || state.submitted?.id !== expectedInputClaim.submissionId) throw new ChatConflictError(chatId, Number(current.revision));
      }
      const activityIds = [...new Set(activities.map((activity) => activity.id))];
      const existing = await trx.selectFrom("chat_run_events").select(["id", "chat_id", "run_id", "run_seq", "write_seq", "event"])
        .where("id", "in", activityIds).execute();
      if (existing.some((row) => row.chat_id !== chatId || row.run_id !== runId)) {
        throw new ChatConflictError(chatId, Number(current.revision));
      }
      const latestSequence = await trx.selectFrom("chat_run_events")
        .select(({ fn }) => fn.max("run_seq").as("sequence"))
        .where("run_id", "=", runId)
        .executeTakeFirst();
      const existingIds = new Set(existing.map((row) => row.id));
      const existingById = new Map(existing.map((row) => [row.id, row]));
      let nextSequence = Number(latestSequence?.sequence ?? 0);
      // Inserts and rewrites both take the next write position, so a rewind cut can tell which came after a reply.
      const latestWrite = await sql<{ position: string }>`SELECT ${currentRunActivitySeq(runId)}::text AS position`.execute(trx);
      let nextWrite = Number(latestWrite.rows[0]?.position ?? 0);
      let changed = 0;
      let railTransition: ReturnType<typeof railTransitionForActivity>;
      for (const activity of activities) {
        if (existingIds.has(activity.id)) {
          const row = existingById.get(activity.id);
          if (!row) throw new ChatConflictError(chatId, Number(current.revision));
          const persisted = CanonicalChatRunActivitySchema.parse(row.event);
          if (activity.type === "approval.resolved") {
            if (persisted.type !== "approval.resolved"
              || persisted.approvalId !== activity.approvalId
              || persisted.decision !== activity.decision) {
              throw new ChatConflictError(chatId, Number(current.revision));
            }
            await persistApprovalOutcome(trx, persisted, Number(current.revision));
          }
          if (persisted.type !== "agent.activity" || activity.type !== "agent.activity") continue;
          if (!canTransitionAgentActivity(persisted, activity)) {
            throw new ChatConflictError(chatId, Number(current.revision));
          }
          // The row keeps the step's start; the first settled update records when it settled.
          const settledAt = persisted.settledAt ?? (activity.status === "running" ? undefined : activity.occurredAt);
          const updated = CanonicalChatRunActivitySchema.parse({
            ...activity,
            sequence: Number(row.run_seq ?? persisted.sequence),
            occurredAt: persisted.occurredAt,
            ...(settledAt ? { settledAt } : {}),
          });
          if (JSON.stringify(updated) === JSON.stringify(persisted)) continue;
          await keepVersionAtReply(trx, chatId, runId, activity.id, row.write_seq ?? row.run_seq);
          nextWrite += 1;
          await trx.updateTable("chat_run_events").set({ event: jsonb(updated), write_seq: nextWrite })
            .where("id", "=", activity.id)
            .where("chat_id", "=", chatId)
            .where("run_id", "=", runId)
            .execute();
          changed += 1;
          continue;
        }
        await assertInputClaim(trx, owner, activity);
        nextSequence += 1;
        nextWrite += 1;
        const sequenced = CanonicalChatRunActivitySchema.parse({
          ...activity,
          sequence: nextSequence,
        });
        const reviewProposal = sequenced.type === "bot.draft.proposed" && "slackReviewPolicy" in sequenced.patch ? sequenced : undefined;
        // Keep the event parseable by older runtimes while this owner-only proposal is pending.
        const durableEvent = reviewProposal ? {
          id: sequenced.id, chatId, runId, sequence: nextSequence, occurredAt: sequenced.occurredAt,
          type: "agent.activity", activityId: SLACK_REVIEW_PROPOSAL_MARKER, kind: "phase",
          status: "completed", label: "Agent settings suggested",
        } : sequenced;
        const row = await trx.insertInto("chat_run_events").values({
          id: sequenced.id,
          chat_id: chatId,
          run_id: runId,
          run_seq: nextSequence,
          write_seq: nextWrite,
          event: jsonb(durableEvent),
          ...(reviewProposal ? { slack_review_proposal: jsonb(reviewProposal) } : {}),
          occurred_at: sequenced.occurredAt,
        }).onConflict((oc) => oc.column("id").doNothing()).returning("id").executeTakeFirst();
        if (row) {
          if (sequenced.type === "approval.resolved") {
            await persistApprovalOutcome(trx, sequenced, Number(current.revision));
          }
          changed += 1;
          railTransition = railTransitionForActivity(sequenced) ?? railTransition;
          if (sequenced.type === "terminal.bound") {
            await trx.insertInto("chat_terminal_bindings").values({
              chat_id: chatId,
              session_id: sequenced.terminalSessionId,
              session_created_at: sequenced.terminalSessionCreatedAt,
              run_id: runId,
              bound_at: sequenced.occurredAt,
            }).onConflict((conflict) => conflict.columns(["chat_id", "session_id"]).doUpdateSet({
              run_id: runId,
              session_created_at: sequenced.terminalSessionCreatedAt,
            })).execute();
          }
        }
      }
      if (changed > 0) {
        const revision = Number(current.revision) + 1;
        if (railTransition) {
          if (activities.some(activity => activity.type === "input.resolved" || activity.type === "approval.resolved")) railTransition = await pendingInputTransition(trx, runId);
          await trx.updateTable("chat_runs").set({
            status: railTransition.runStatus,
            updated_at: sql`now()`,
          }).where("id", "=", runId).where("status", "in", [...ACTIVE_RUNS]).execute();
        }
        await trx.updateTable("chats").set({
          revision,
          ...(railTransition ? { attention: railTransition.attention } : {}),
          updated_at: sql`now()`,
        }).where("id", "=", chatId).execute();
        await deps.appendOutbox(trx, owner, chatId, revision, "run.activity", {
          runId,
          activityIds,
        });
      }
      return changed;
     };
    return deps.hook ? deps.hook.write({ owner, chatId, runId, activityIds: activities.map(activity => activity.id) }, deps.transact, content, signal) : deps.transact(content);
}
/** Versions kept per activity; past the cap a cut shows the newest kept state at or before it, never a later one. */
const MAX_ACTIVITY_VERSIONS = 32;

/**
 * Before an in-place rewrite, keep the activity's current state when a reply of its Run was stamped at or after it:
 * a rewind to that reply shows this state. Rewrites with no reply in between keep nothing.
 */
async function keepVersionAtReply(
  trx: Executor, chatId: string, runId: string, activityId: string, position: string | number | null | undefined,
): Promise<void> {
  if (position === null || position === undefined) return;
  await sql`INSERT INTO chat_run_event_versions (event_id, write_seq, event)
    SELECT current.id, ${String(position)}::bigint, current.event FROM chat_run_events AS current
    WHERE current.id = ${activityId} AND current.chat_id = ${chatId} AND current.run_id = ${runId}
      AND EXISTS (SELECT 1 FROM chat_messages AS reply WHERE reply.chat_id = ${chatId} AND reply.run_id = ${runId}
        AND reply.run_activity_seq >= ${String(position)}::bigint)
      AND (SELECT count(*) FROM chat_run_event_versions AS kept WHERE kept.event_id = ${activityId}) < ${MAX_ACTIVITY_VERSIONS}
    ON CONFLICT (event_id, write_seq) DO NOTHING`.execute(trx);
}

async function persistApprovalOutcome(
  trx: Executor,
  activity: Extract<CanonicalChatRunActivity, { type: "approval.resolved" }>,
  latestRevision: number,
): Promise<void> {
  await trx.insertInto("chat_approval_outcomes").values({
    run_id: activity.runId,
    approval_id: activity.approvalId,
    chat_id: activity.chatId,
    decision: activity.decision,
    activity_id: activity.id,
    resolved_at: activity.occurredAt,
  }).onConflict((conflict) => conflict.columns(["run_id", "approval_id"]).doNothing()).execute();
  const outcome = await trx.selectFrom("chat_approval_outcomes")
    .select(["chat_id", "decision"])
    .where("run_id", "=", activity.runId)
    .where("approval_id", "=", activity.approvalId)
    .executeTakeFirstOrThrow();
  if (outcome.chat_id !== activity.chatId || outcome.decision !== activity.decision) {
    throw new ChatConflictError(activity.chatId, latestRevision);
  }
}
