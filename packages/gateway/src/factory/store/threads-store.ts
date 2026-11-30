/**
 * Threads, messages, questions, channel deliveries and trigger dedupe
 * (spec 2730 "Talking to employees"). Messages dedupe on (channel, source id);
 * the first member answer wins with `UPDATE … WHERE status = 'open'`.
 */
import { sql, type Selectable } from "kysely";
import {
  FACTORY_LIMITS,
  type AgentDelivery, type ChannelDeliveryState, type FactoryCommandName, type ThreadChannel,
} from "@matrix-os/contracts/factory";
import { json, storeError } from "./base.js";
import type { FactoryDatabase } from "./schema.js";
import { FactoryStagesStore } from "./stages-store.js";

export type ThreadRow = Selectable<FactoryDatabase["factory_threads"]>;
export type MessageRow = Selectable<FactoryDatabase["factory_thread_messages"]>;
export type QuestionRow = Selectable<FactoryDatabase["factory_questions"]>;
export type DeliveryRow = Selectable<FactoryDatabase["factory_deliveries"]>;

export interface CreateThreadInput {
  id: string;
  kind: "run" | "employee";
  runId?: string | null;
  employeeId?: string | null;
  chatId?: string | null;
}

export interface ThreadLinksPatch {
  chatId?: string | null;
  linearOrganizationId?: string | null;
  linearSessionId?: string | null;
  linearIssueId?: string | null;
  slackChannel?: string | null;
  slackThreadTs?: string | null;
}

export interface AppendMessageInput {
  id: string;
  threadId: string;
  author: string;
  authorName?: string | null;
  member: boolean;
  channel: ThreadChannel;
  /** Provider id for dedupe (Slack ts, Linear comment id, GitHub comment id, client message id). */
  sourceId: string;
  body: string;
  command?: FactoryCommandName | null;
  questionId?: string | null;
  agentDelivery?: AgentDelivery | null;
  deliveries?: Partial<Record<ThreadChannel, ChannelDeliveryState>>;
}

export interface CreateQuestionInput {
  id: string;
  runId: string;
  stageRunId?: string | null;
  kind: "answer" | "approve";
  prompt: string;
  options?: readonly string[];
  /** Default 72 hours. */
  expiresAt?: Date;
}

export type AnswerQuestionResult =
  | { ok: true; question: QuestionRow }
  | { ok: false; code: "already_answered" | "question_expired" | "not_found"; question?: QuestionRow };

export class FactoryThreadsStore extends FactoryStagesStore {
  /** Create a thread, or return the existing run or employee thread (idempotent). */
  async createThread(input: CreateThreadInput): Promise<ThreadRow> {
    const inserted = await this.db.insertInto("factory_threads").values({
      id: input.id, kind: input.kind, run_id: input.runId ?? null, employee_id: input.employeeId ?? null, chat_id: input.chatId ?? null,
      linear_organization_id: null, linear_session_id: null, linear_issue_id: null, slack_channel: null, slack_thread_ts: null,
      created_at: this.now(),
    }).onConflict((conflict) => conflict.doNothing()).returningAll().executeTakeFirst();
    if (inserted) return inserted;
    const existing = input.kind === "run" ? await this.threadForRun(input.runId ?? "") : await this.threadForEmployee(input.employeeId ?? "");
    if (!existing) throw storeError("revision_conflict");
    return existing;
  }

  async getThread(id: string): Promise<ThreadRow | undefined> {
    return this.db.selectFrom("factory_threads").selectAll().where("id", "=", id).executeTakeFirst();
  }

  async threadForRun(runId: string): Promise<ThreadRow | undefined> {
    return this.db.selectFrom("factory_threads").selectAll().where("kind", "=", "run").where("run_id", "=", runId).executeTakeFirst();
  }

  async threadForEmployee(employeeId: string): Promise<ThreadRow | undefined> {
    return this.db.selectFrom("factory_threads").selectAll().where("kind", "=", "employee").where("employee_id", "=", employeeId).executeTakeFirst();
  }

  /** The newest run thread bound to a chat (card chat factory mode). */
  async threadForChat(chatId: string): Promise<ThreadRow | undefined> {
    return this.db.selectFrom("factory_threads").selectAll().where("kind", "=", "run").where("chat_id", "=", chatId)
      .orderBy("created_at", "desc").limit(1).executeTakeFirst();
  }

  async findThreadBySlack(channel: string, threadTs: string): Promise<ThreadRow | undefined> {
    return this.db.selectFrom("factory_threads").selectAll().where("slack_channel", "=", channel).where("slack_thread_ts", "=", threadTs)
      .orderBy("created_at", "desc").limit(1).executeTakeFirst();
  }

  async findThreadByLinearSession(sessionId: string): Promise<ThreadRow | undefined> {
    return this.db.selectFrom("factory_threads").selectAll().where("linear_session_id", "=", sessionId)
      .orderBy("created_at", "desc").limit(1).executeTakeFirst();
  }

  async findThreadsByLinearIssue(issueId: string): Promise<ThreadRow[]> {
    return this.db.selectFrom("factory_threads").selectAll().where("linear_issue_id", "=", issueId)
      .orderBy("created_at", "desc").limit(20).execute();
  }

  async updateThreadLinks(id: string, patch: ThreadLinksPatch): Promise<ThreadRow> {
    const map: Array<[keyof ThreadLinksPatch, string]> = [
      ["chatId", "chat_id"], ["linearOrganizationId", "linear_organization_id"], ["linearSessionId", "linear_session_id"],
      ["linearIssueId", "linear_issue_id"], ["slackChannel", "slack_channel"], ["slackThreadTs", "slack_thread_ts"],
    ];
    const values: Record<string, unknown> = {};
    for (const [key, column] of map) if (patch[key] !== undefined) values[column] = patch[key];
    if (Object.keys(values).length === 0) {
      const row = await this.getThread(id);
      if (!row) throw storeError("not_found", 404);
      return row;
    }
    const row = await this.db.updateTable("factory_threads").set(values).where("id", "=", id).returningAll().executeTakeFirst();
    if (!row) throw storeError("not_found", 404);
    return row;
  }

  /**
   * Set the thread's Linear session only while it has none, in the UPDATE itself: a late write (a retried
   * post's replayed answer, a stale read) never replaces a session a member linked meanwhile. Returns the stored row.
   */
  async setThreadLinearSessionIfUnset(id: string, sessionId: string): Promise<ThreadRow> {
    const row = await this.db.updateTable("factory_threads").set({ linear_session_id: sessionId })
      .where("id", "=", id).where("linear_session_id", "is", null).returningAll().executeTakeFirst();
    return row ?? this.requireThread(id);
  }

  /**
   * Bind the thread to a Linear issue (and session) only while it has no Linear workspace yet, in the UPDATE
   * itself, so a link kept at intake never overwrites a newer one written meanwhile. Returns the stored row.
   */
  async bindThreadLinearIfUnbound(id: string, link: { organizationId: string; issueId: string; sessionId?: string | null }): Promise<ThreadRow> {
    const row = await this.db.updateTable("factory_threads").set({
      linear_organization_id: link.organizationId, linear_issue_id: link.issueId,
      ...(link.sessionId ? { linear_session_id: link.sessionId } : {}),
    }).where("id", "=", id).where("linear_organization_id", "is", null).returningAll().executeTakeFirst();
    return row ?? this.requireThread(id);
  }

  private async requireThread(id: string): Promise<ThreadRow> {
    const row = await this.getThread(id);
    if (!row) throw storeError("not_found", 404);
    return row;
  }

  /**
   * Store a message once: a repeat of (channel, source id) returns the stored
   * message with `duplicate: true`. Sequence numbers come from the thread row.
   */
  async appendMessage(input: AppendMessageInput): Promise<{ message: MessageRow; duplicate: boolean }> {
    if (Buffer.byteLength(input.body, "utf8") > FACTORY_LIMITS.messageBytes) throw storeError("payload_too_large", 413);
    const existing = await this.findMessageBySource(input.channel, input.sourceId);
    if (existing) return { message: existing, duplicate: true };
    // ON CONFLICT keeps a raced redelivery from aborting the caller's transaction. The thread row lock
    // taken by the seq bump is held until commit, so handing the seq back keeps numbering gapless.
    return this.tx(async (trx) => {
      const next = await trx.updateTable("factory_threads").set((eb) => ({ next_seq: eb("next_seq", "+", 1) }))
        .where("id", "=", input.threadId).returning("next_seq").executeTakeFirst();
      if (!next) throw storeError("not_found", 404);
      const message = await trx.insertInto("factory_thread_messages").values({
        id: input.id, thread_id: input.threadId, seq: Number(next.next_seq), author: input.author, author_name: input.authorName ?? null,
        member: input.member, channel: input.channel, source_id: input.sourceId, body: input.body, command: input.command ?? null,
        question_id: input.questionId ?? null, agent_delivery: input.agentDelivery ?? null, deliveries: json(input.deliveries ?? {}),
        created_at: this.now(),
      }).onConflict((conflict) => conflict.columns(["channel", "source_id"]).doNothing()).returningAll().executeTakeFirst();
      if (message) return { message, duplicate: false };
      await trx.updateTable("factory_threads").set((eb) => ({ next_seq: eb("next_seq", "-", 1) })).where("id", "=", input.threadId).execute();
      const raced = await trx.selectFrom("factory_thread_messages").selectAll()
        .where("channel", "=", input.channel).where("source_id", "=", input.sourceId).executeTakeFirstOrThrow();
      return { message: raced, duplicate: true };
    });
  }

  async findMessageBySource(channel: ThreadChannel, sourceId: string): Promise<MessageRow | undefined> {
    return this.db.selectFrom("factory_thread_messages").selectAll().where("channel", "=", channel).where("source_id", "=", sourceId).executeTakeFirst();
  }

  async getMessage(id: string): Promise<MessageRow | undefined> {
    return this.db.selectFrom("factory_thread_messages").selectAll().where("id", "=", id).executeTakeFirst();
  }

  async listMessages(threadId: string, options: { afterSeq?: number; limit?: number } = {}): Promise<MessageRow[]> {
    return this.db.selectFrom("factory_thread_messages").selectAll().where("thread_id", "=", threadId)
      .where("seq", ">", options.afterSeq ?? 0).orderBy("seq").limit(Math.min(options.limit ?? 50, 200)).execute();
  }

  /** Messages waiting for an agent, oldest first (batched delivery). */
  async pendingAgentMessages(threadId: string, limit: number = FACTORY_LIMITS.messageBatch): Promise<MessageRow[]> {
    return this.db.selectFrom("factory_thread_messages").selectAll().where("thread_id", "=", threadId)
      .where("agent_delivery", "=", "pending").orderBy("seq").limit(limit).execute();
  }

  async countUndelivered(threadId: string): Promise<number> {
    const row = await this.db.selectFrom("factory_thread_messages").select((eb) => eb.fn.countAll<string>().as("count"))
      .where("thread_id", "=", threadId).where("agent_delivery", "in", ["pending", "respond_queued"]).executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  async countMessagesSince(threadId: string, since: Date): Promise<number> {
    const row = await this.db.selectFrom("factory_thread_messages").select((eb) => eb.fn.countAll<string>().as("count"))
      .where("thread_id", "=", threadId).where("created_at", ">=", since).executeTakeFirst();
    return Number(row?.count ?? 0);
  }

  /** Move messages between agent delivery states; only rows still in `from` change (never typed twice). */
  async setAgentDelivery(messageIds: readonly string[], from: readonly AgentDelivery[], to: AgentDelivery): Promise<string[]> {
    if (messageIds.length === 0) return [];
    const rows = await this.db.updateTable("factory_thread_messages").set({ agent_delivery: to })
      .where("id", "in", [...messageIds]).where("agent_delivery", "in", [...from]).returning("id").execute();
    return rows.map((row) => row.id);
  }

  /** Per-channel delivery state on the message (`jsonb_set`, no whole-row rewrite). */
  async setChannelDelivery(messageId: string, channel: ThreadChannel, state: ChannelDeliveryState): Promise<void> {
    await sql`UPDATE factory_thread_messages SET deliveries = jsonb_set(deliveries, ${sql.val(`{${channel}}`)}::text[], to_jsonb(${state}::text))
      WHERE id = ${messageId}`.execute(this.db);
  }

  // Questions -----------------------------------------------------------------

  async createQuestion(input: CreateQuestionInput): Promise<QuestionRow> {
    const at = this.now();
    return this.db.insertInto("factory_questions").values({
      id: input.id, run_id: input.runId, stage_run_id: input.stageRunId ?? null, kind: input.kind, prompt: input.prompt,
      options: json(input.options ?? []), status: "open", answer: null, answered_via: null, answered_by: null, created_at: at,
      expires_at: input.expiresAt ?? new Date(at.getTime() + FACTORY_LIMITS.questionExpiryHours * 3_600_000), answered_at: null,
    }).returningAll().executeTakeFirstOrThrow();
  }

  async getQuestion(id: string): Promise<QuestionRow | undefined> {
    return this.db.selectFrom("factory_questions").selectAll().where("id", "=", id).executeTakeFirst();
  }

  async listQuestions(runId: string, options: { openOnly?: boolean } = {}): Promise<QuestionRow[]> {
    let query = this.db.selectFrom("factory_questions").selectAll().where("run_id", "=", runId).orderBy("created_at").limit(100);
    if (options.openOnly) query = query.where("status", "=", "open");
    return query.execute();
  }

  /** First answer wins: only an open, unexpired question changes. */
  async answerQuestion(id: string, answer: { answer: string; via: ThreadChannel; by: string }): Promise<AnswerQuestionResult> {
    const at = this.now();
    const row = await this.db.updateTable("factory_questions")
      .set((eb) => ({ status: "answered", answer: answer.answer.slice(0, 4096), answered_via: answer.via, answered_by: answer.by, answered_at: at, revision: eb("revision", "+", 1) }))
      .where("id", "=", id).where("status", "=", "open").where("expires_at", ">", at)
      .returningAll().executeTakeFirst();
    if (row) return { ok: true, question: row };
    const current = await this.getQuestion(id);
    if (!current) return { ok: false, code: "not_found" };
    return { ok: false, code: current.status === "open" || current.status === "expired" ? "question_expired" : "already_answered", question: current };
  }

  /** Expire open questions past their deadline; returns the expired rows. */
  async expireQuestions(): Promise<QuestionRow[]> {
    return this.db.updateTable("factory_questions").set((eb) => ({ status: "expired", revision: eb("revision", "+", 1) }))
      .where("status", "=", "open").where("expires_at", "<=", this.now()).returningAll().execute();
  }

  /** Cancels a run's open questions, or only one stage's when `stageRunId` is given. */
  async cancelOpenQuestions(runId: string, options: { stageRunId?: string } = {}): Promise<number> {
    let query = this.db.updateTable("factory_questions").set((eb) => ({ status: "cancelled", revision: eb("revision", "+", 1) }))
      .where("run_id", "=", runId).where("status", "=", "open");
    if (options.stageRunId) query = query.where("stage_run_id", "=", options.stageRunId);
    return (await query.returning("id").execute()).length;
  }

  // Trigger dedupe ----------------------------------------------------------------

  /** True the first time (source, event id) is seen; false on redelivery. */
  async markTriggerSeen(source: string, eventId: string): Promise<boolean> {
    const row = await this.db.insertInto("factory_triggers_seen").values({ source, event_id: eventId, received_at: this.now() })
      .onConflict((conflict) => conflict.columns(["source", "event_id"]).doNothing()).returning("event_id").executeTakeFirst();
    return Boolean(row);
  }

  /** The card a Linear issue maps to; the first mapping wins. */
  async linkLinearIssue(organizationId: string, issueId: string, taskId: string): Promise<string> {
    await this.db.insertInto("factory_linear_issue_cards").values({ linear_organization_id: organizationId, linear_issue_id: issueId, task_id: taskId })
      .onConflict((conflict) => conflict.columns(["linear_organization_id", "linear_issue_id"]).doNothing()).execute();
    return (await this.linearIssueTask(organizationId, issueId)) ?? taskId;
  }

  async linearIssueTask(organizationId: string, issueId: string): Promise<string | null> {
    const row = await this.db.selectFrom("factory_linear_issue_cards").select("task_id")
      .where("linear_organization_id", "=", organizationId).where("linear_issue_id", "=", issueId).executeTakeFirst();
    return row?.task_id ?? null;
  }

  /** Remember the Slack mention that created a card; the first one wins. */
  async rememberSlackCardOrigin(taskId: string, origin: { channel: string; ts: string }): Promise<void> {
    await this.db.insertInto("factory_slack_card_origins")
      .values({ task_id: taskId, slack_channel: origin.channel, slack_thread_ts: origin.ts, created_at: this.now() })
      .onConflict((conflict) => conflict.column("task_id").doNothing()).execute();
  }

  async slackCardOrigin(taskId: string): Promise<{ channel: string; ts: string } | null> {
    const row = await this.db.selectFrom("factory_slack_card_origins").select(["slack_channel", "slack_thread_ts"])
      .where("task_id", "=", taskId).executeTakeFirst();
    return row ? { channel: row.slack_channel, ts: row.slack_thread_ts } : null;
  }

  /** Link a run thread that has no Slack thread yet to its card's origin, and forget the origin, in one transaction. */
  async adoptSlackCardOrigin(threadId: string, taskId: string, origin: { channel: string; ts: string }): Promise<void> {
    await this.tx(async (trx) => {
      await trx.updateTable("factory_threads").set({ slack_channel: origin.channel, slack_thread_ts: origin.ts })
        .where("id", "=", threadId).where("slack_thread_ts", "is", null).execute();
      await trx.deleteFrom("factory_slack_card_origins").where("task_id", "=", taskId).execute();
    });
  }

  /** Drop dedupe rows older than 7 days. */
  async pruneTriggersSeen(): Promise<number> {
    const cutoff = new Date(this.now().getTime() - FACTORY_LIMITS.triggersSeenDays * 86_400_000);
    const result = await this.db.deleteFrom("factory_triggers_seen").where("received_at", "<", cutoff).executeTakeFirst();
    return Number(result.numDeletedRows ?? 0);
  }

  // Channel deliveries (coordinator outbox for Slack, Linear, GitHub mirrors) --------

  async enqueueDelivery(messageId: string, channel: ThreadChannel): Promise<void> {
    const at = this.now();
    await this.tx(async (trx) => {
      await trx.insertInto("factory_deliveries").values({ message_id: messageId, channel, state: "pending", next_attempt_at: at, external_id: null, last_code: null, updated_at: at })
        .onConflict((conflict) => conflict.columns(["message_id", "channel"]).doNothing()).execute();
      await sql`UPDATE factory_thread_messages SET deliveries = jsonb_set(deliveries, ${sql.val(`{${channel}}`)}::text[], '"pending"'::jsonb)
        WHERE id = ${messageId}`.execute(trx);
    });
  }

  /** Pending deliveries due now for one channel, oldest first. */
  async dueDeliveries(channel: ThreadChannel, limit = 20): Promise<Array<DeliveryRow & { thread_id: string; seq: number }>> {
    return this.db.selectFrom("factory_deliveries as d").innerJoin("factory_thread_messages as m", "m.id", "d.message_id")
      .selectAll("d").select(["m.thread_id", "m.seq"])
      .where("d.channel", "=", channel).where("d.state", "=", "pending").where("d.next_attempt_at", "<=", this.now())
      .orderBy("d.next_attempt_at").orderBy("m.seq").limit(Math.min(limit, 100)).execute();
  }

  /** Record an attempt; `pending` with `nextAttemptAt` schedules a retry. Mirrors the state onto the message. */
  async finishDelivery(messageId: string, channel: ThreadChannel, outcome: {
    state: ChannelDeliveryState; externalId?: string | null; code?: string | null; nextAttemptAt?: Date;
  }): Promise<void> {
    const at = this.now();
    await this.tx(async (trx) => {
      await trx.updateTable("factory_deliveries").set((eb) => ({
        state: outcome.state, attempts: eb("attempts", "+", 1), next_attempt_at: outcome.nextAttemptAt ?? at,
        ...(outcome.externalId !== undefined ? { external_id: outcome.externalId } : {}),
        last_code: outcome.code ?? null, updated_at: at,
      })).where("message_id", "=", messageId).where("channel", "=", channel).execute();
      await sql`UPDATE factory_thread_messages SET deliveries = jsonb_set(deliveries, ${sql.val(`{${channel}}`)}::text[], to_jsonb(${outcome.state}::text))
        WHERE id = ${messageId}`.execute(trx);
    });
  }

  async getDelivery(messageId: string, channel: ThreadChannel): Promise<DeliveryRow | undefined> {
    return this.db.selectFrom("factory_deliveries").selectAll().where("message_id", "=", messageId).where("channel", "=", channel).executeTakeFirst();
  }
}
