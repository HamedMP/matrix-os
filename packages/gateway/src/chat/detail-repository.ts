import {
  CanonicalChatIdSchema,
  CanonicalOwnerScopeSchema,
  type CanonicalChatApprovalOutcomeResponse,
  type CanonicalChatMessage,
  type CanonicalChatRun,
  type CanonicalChatRunActivity,
  type CanonicalChatQueuedTurn,
  type CanonicalChatTurn,
} from "@matrix-os/contracts";
import { sql, type Kysely } from "kysely";
import type { ChatDatabase } from "./database.js";
import { toQueuedTurn } from "./queue-repository.js";
import { privateBotSourceChat } from "./private-routine-authority.js";
import {
  toActivities,
  toMessage,
  toRun,
  toTurn,
  visibleChatMessagePredicate,
  visibleRunActivityPredicate,
  visibleRunEventColumns,
  visibleRunPredicate,
  withChatFollowUpSuggestion,
  type ChatOwner,
  type ChatRecord,
} from "./records.js";

export interface ChatDetailPage {
  record: ChatRecord;
  messages: CanonicalChatMessage[];
  turns: CanonicalChatTurn[];
  runs: CanonicalChatRun[];
  activities: CanonicalChatRunActivity[];
  queuedTurns: CanonicalChatQueuedTurn[];
  terminalSessionIds: string[];
  nextBeforeSeq?: number;
}

function isBotSetupActivity(activity: CanonicalChatRunActivity): boolean {
  return activity.type === "bot.draft.proposed" || activity.type === "bot.setup.question"
    || activity.type === "bot.connection.requested";
}

export class ChatDetailRepository {
  constructor(
    private readonly kysely: Kysely<ChatDatabase>,
    private readonly getRecord: (owner: ChatOwner, chatId: string) => Promise<ChatRecord | null>,
  ) {}

  async getApprovalOutcome(owner: ChatOwner, chatId: string, runId: string, approvalId: string): Promise<CanonicalChatApprovalOutcomeResponse | null> {
    const outcome = await this.kysely.selectFrom("chat_approval_outcomes as outcome")
      .innerJoin("chats as chat", "chat.id", "outcome.chat_id")
      .innerJoin("chat_runs as run", (join) => join.onRef("run.id", "=", "outcome.run_id").onRef("run.chat_id", "=", "chat.id"))
      .leftJoin("chat_run_events as activity", (join) => join.onRef("activity.id", "=", "outcome.activity_id")
        .onRef("activity.run_id", "=", "run.id").onRef("activity.chat_id", "=", "chat.id"))
      .select(["outcome.decision", sql<string | null>`activity.event ->> 'reason'`.as("reason")])
      .where("chat.id", "=", chatId)
      .where("chat.owner_type", "=", owner.type)
      .where("chat.owner_id", "=", owner.ownerId)
      .where("outcome.run_id", "=", runId)
      .where("outcome.approval_id", "=", approvalId)
      .executeTakeFirst();
    return outcome ? { decision: outcome.decision, ...(outcome.reason === "expired" ? { reason: "expired" } : {}) } : null;
  }

  async getDetailPage(ownerInput: ChatOwner, chatId: string, input: {
    beforeSeq?: number;
    limit: number;
    turnLimit?: number;
  }): Promise<ChatDetailPage | null> {
    const owner = CanonicalOwnerScopeSchema.parse(ownerInput);
    const parsedChatId = CanonicalChatIdSchema.parse(chatId);
    const record = await this.getRecord(owner, parsedChatId);
    if (!record) return null;
    const limit = Math.max(1, Math.min(200, Math.trunc(input.limit)));
    const beforeSeq = input.beforeSeq === undefined
      ? Number.MAX_SAFE_INTEGER
      : Math.max(1, Math.trunc(input.beforeSeq));
    const messageRows = await this.kysely.selectFrom("chat_messages").selectAll()
      .where("chat_id", "=", parsedChatId)
      .where("seq", "<", beforeSeq)
      // Apply the private-run boundary before pagination, even if the matching
      // Run would fall outside this page's bounded run projection.
      .where(visibleChatMessagePredicate())
      .orderBy("seq", "desc")
      .limit(limit + 1)
      .execute();
    // Stop at the public turn budget before including a message that would
    // lose its turn metadata. Keep the older messages reachable by the cursor.
    const selectedMessageRows = [];
    const selectedTurnIds = new Set<string>();
    for (const row of messageRows.slice(0, limit)) {
      if (row.turn_id && !selectedTurnIds.has(row.turn_id)) {
        if (input.turnLimit !== undefined && selectedTurnIds.size >= input.turnLimit) break;
        selectedTurnIds.add(row.turn_id);
      }
      selectedMessageRows.push(row);
    }
    const hasOlder = messageRows.length > selectedMessageRows.length;
    selectedMessageRows.reverse();
    const turnIds = [...selectedTurnIds];
    const turnRows = turnIds.length === 0 ? [] : await this.kysely.selectFrom("chat_turns").selectAll()
      .where("chat_id", "=", parsedChatId)
      .where("id", "in", turnIds)
      .orderBy("base_message_seq", "desc")
      .limit(limit)
      .execute();
    turnRows.reverse();
    const selectedRunIds = selectedMessageRows.flatMap((row) => row.run_id ? [row.run_id] : []);
    const runTurnIds = turnRows.map((row) => row.id);
    const runRows = runTurnIds.length === 0 && selectedRunIds.length === 0 ? [] : await this.kysely
      .selectFrom("chat_runs")
      .selectAll()
      .where("chat_id", "=", parsedChatId)
      .where(({ eb, or }) => or([
        ...(runTurnIds.length > 0 ? [eb("turn_id", "in", runTurnIds)] : []),
        ...(selectedRunIds.length > 0 ? [eb("id", "in", selectedRunIds)] : []),
      ]))
      // Rewind cuts (spec 2783 R2) apply before the bound, like the message visibility predicate. Export applies
      // the same Run and activity predicates.
      .where(visibleRunPredicate())
      .orderBy("created_at", "desc")
      .limit(100)
      .execute();
    runRows.reverse();
    const runIds = runRows.map((row) => row.id);
    const activityRows = runIds.length === 0 ? [] : await this.kysely.selectFrom("chat_run_events").select(visibleRunEventColumns())
      .where("chat_id", "=", parsedChatId)
      .where("run_id", "in", runIds)
      .where(visibleRunActivityPredicate())
      .orderBy("occurred_at", "desc")
      .orderBy("run_id", "desc")
      .orderBy("run_seq", "desc")
      .orderBy("id", "desc")
      .limit(500)
      .execute();
    // A running agent can emit more than 500 later events while waiting for a
    // human answer. Keep actionable requests in the bounded detail response.
    const activeRunIds = runRows.filter((row) => ["accepted", "running", "waiting_for_input", "waiting_for_approval"].includes(row.status))
      .map((row) => row.id);
    const pendingRows = activeRunIds.length === 0 ? [] : await this.kysely.selectFrom("chat_run_events as controls")
      .selectAll("controls")
      .where("controls.chat_id", "=", parsedChatId)
      .where("controls.run_id", "in", activeRunIds)
      .where(visibleRunActivityPredicate("controls"))
      .where(sql<string>`controls.event ->> 'type'`, "in", ["input.requested", "approval.requested"])
      .where(sql<boolean>`NOT EXISTS (
        SELECT 1 FROM chat_run_events newer
        WHERE newer.run_id = controls.run_id AND newer.run_seq > controls.run_seq
          AND (newer.event ->> 'type') = (controls.event ->> 'type')
          AND COALESCE(newer.event ->> 'requestId', newer.event ->> 'approvalId')
            = COALESCE(controls.event ->> 'requestId', controls.event ->> 'approvalId')
      )`)
      .where(sql<boolean>`(
        ((controls.event ->> 'type') = 'input.requested'
          AND NOT EXISTS (SELECT 1 FROM chat_run_events resolved
            WHERE resolved.run_id = controls.run_id AND (resolved.event ->> 'type') = 'input.resolved'
              AND (resolved.event ->> 'requestId') = (controls.event ->> 'requestId'))
          AND NOT EXISTS (SELECT 1 FROM chat_run_events submitted
            WHERE submitted.run_id = controls.run_id AND submitted.run_seq > controls.run_seq
              AND (submitted.event ->> 'type') = 'input.submitted'
              AND (submitted.event ->> 'requestId') = (controls.event ->> 'requestId')))
        OR ((controls.event ->> 'type') = 'approval.requested'
          AND NOT EXISTS (SELECT 1 FROM chat_approval_outcomes outcomes
            WHERE outcomes.run_id = controls.run_id
              AND outcomes.approval_id = (controls.event ->> 'approvalId'))
          AND NOT EXISTS (SELECT 1 FROM chat_run_events resolved
            WHERE resolved.run_id = controls.run_id AND (resolved.event ->> 'type') = 'approval.resolved'
              AND (resolved.event ->> 'approvalId') = (controls.event ->> 'approvalId')))
      )`)
      .orderBy("controls.occurred_at", "asc")
      .orderBy("controls.run_id", "asc")
      .orderBy("controls.run_seq", "asc")
      .limit(500)
      .execute();
    const selectedActivities = new Map(pendingRows.map((row) => [row.id, row]));
    for (const row of activityRows) {
      if (selectedActivities.size >= 500) break;
      selectedActivities.set(row.id, row);
    }
    const boundedActivityRows = [...selectedActivities.values()].sort((left, right) =>
      new Date(left.occurred_at).getTime() - new Date(right.occurred_at).getTime()
      || left.run_id.localeCompare(right.run_id)
      || Number(left.run_seq) - Number(right.run_seq)
      || left.id.localeCompare(right.id));
    const terminalBindings = await this.kysely.selectFrom("chat_terminal_bindings")
      .select("session_id")
      .where("chat_id", "=", parsedChatId)
      .orderBy("bound_at", "desc")
      .limit(100)
      .execute();
    const queuedTurnRows = await this.kysely.selectFrom("chat_queued_turns").selectAll()
      .where("chat_id", "=", parsedChatId)
      .where("status", "=", "queued")
      .orderBy("position")
      .limit(20)
      .execute();
    const storedActivities = toActivities(boundedActivityRows, record);
    const activities = storedActivities.some(isBotSetupActivity) && !await privateBotSourceChat(this.kysely, owner, parsedChatId)
      ? storedActivities.filter(activity => !isBotSetupActivity(activity)) : storedActivities;
    return {
      record,
      messages: selectedMessageRows.map(row => withChatFollowUpSuggestion(toMessage(row), row.follow_up_suggestion)),
      turns: turnRows.map(toTurn),
      runs: runRows.map(toRun),
      activities,
      queuedTurns: queuedTurnRows.map(toQueuedTurn),
      terminalSessionIds: terminalBindings.reverse().map((binding) => binding.session_id),
      ...(hasOlder && selectedMessageRows[0]
        ? { nextBeforeSeq: Number(selectedMessageRows[0].seq) }
        : {}),
    };
  }
}
