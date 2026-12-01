/**
 * Runner events (`stage.event`, spec 2730 "Stage engine" 3–5): each seq is
 * applied once and in order. The status change and the event's own records
 * (usage, PR details, an `ask`'s question and the run waiting on it) commit
 * with the seq in one transaction, so a failed write rolls the seq back and
 * the runner's resend applies it again. Side effects (advance, failure rules,
 * thread posts, budgets) run after commit; a crash between commit and side
 * effect is repaired by the reconcile, which advances a run whose latest
 * stage finished and reposts an open question its thread never got.
 */
import {
  ACTIVE_STAGE_RUN_STATUSES, FactoryError, RespondResultSchema, factoryErrorBody,
  type FactoryRelayMessageOf, type StageEventBody, type StageRunStatus,
} from "@matrix-os/contracts/factory";
import type { FactoryRelayResult } from "../relay/types.js";
import type { FactoryRepository, QuestionRow, RunRow, StageRunPatch, StageRunRow } from "../store/repository.js";
import { postQuestion } from "./answers.js";
import { publishRun, publishStage, type CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { isActiveRun, note, patchRunIn } from "./run-ops.js";

type StageEventMessage = FactoryRelayMessageOf<"stage.event">;

/** What an event recorded in its transaction: the question an `ask` opened and the run it changed. */
interface Recorded {
  question: QuestionRow | null;
  run: RunRow | null;
}

const LIVE: readonly StageRunStatus[] = ACTIVE_STAGE_RUN_STATUSES;

/** The conversation's respond-step handler (threads/respond-events.ts), which knows each batch's authors. */
export interface RespondStageEvents {
  handle(message: StageEventMessage): Promise<{ status: 200; applied: boolean } | { status: 404 | 409; code: "not_found" | "revision_conflict" }>;
}

export interface StageEventHooks {
  /**
   * Respond-step events go to the conversation, which applies a respond action
   * only when a project member wrote one of the batch's messages. Without it
   * a respond step's reply is posted as information only and no action runs.
   */
  respondEvents?(): RespondStageEvents | null;
}

function statusPatch(event: StageEventBody, now: Date): { from: readonly StageRunStatus[]; patch: StageRunPatch } | null {
  switch (event.kind) {
    case "accepted": return { from: ["dispatched"], patch: { status: "accepted" } };
    case "started": return { from: ["dispatched", "accepted"], patch: { status: "running", startedAt: now, terminalRef: event.terminalRef } };
    case "ask": return { from: ["accepted", "running"], patch: { status: "waiting_human" } };
    case "finished": return { from: LIVE, patch: { status: "finished", result: event.result, finishedAt: now } };
    case "failed": return { from: LIVE, patch: { status: "failed", failureCode: event.code, finishedAt: now } };
    default: return null;
  }
}

function eventData(event: StageEventBody): Record<string, unknown> {
  switch (event.kind) {
    case "progress": return { summary: event.summary.slice(0, 2000) };
    case "usage": return { costUsd: event.costUsd, costBasis: event.costBasis, inputTokens: event.inputTokens, outputTokens: event.outputTokens };
    case "pr_opened": return { prNumber: event.prNumber, prUrl: event.prUrl, branch: event.branch };
    case "review_round": return { round: event.round, findings: event.findings, blocking: event.blocking, summary: event.summary.slice(0, 2000) };
    case "failed": return { code: event.code, retryable: event.retryable };
    case "ask": return { questionKind: event.questionKind };
    default: return {};
  }
}

export function createStageEventHandler(ctx: CoordinatorContext, engine: FactoryEngine, hooks: StageEventHooks = {}) {
  /** The event's own records, written in the seq's transaction; returns the question an `ask` opened. */
  async function record(store: FactoryRepository, message: StageEventMessage, row: StageRunRow, changed: boolean): Promise<Recorded> {
    const event = message.event;
    switch (event.kind) {
      case "usage":
        await store.addStageUsage(row.id, {
          inputTokens: event.inputTokens, outputTokens: event.outputTokens, cacheReadTokens: event.cacheReadTokens,
          cacheWriteTokens: event.cacheWriteTokens, costUsd: event.costUsd, costBasis: event.costBasis,
        });
        return { question: null, run: null };
      case "pr_opened": {
        if (!row.run_id) return { question: null, run: null };
        const run = await patchRunIn(store, row.run_id, (current) => ({ patch: {
          branch: event.branch, prNumber: event.prNumber, prUrl: event.prUrl, prState: "open", ...(current.pr_opened_at ? {} : { prOpenedAt: ctx.now() }),
        } }));
        return { question: null, run };
      }
      case "ask": {
        if (!row.run_id || !changed) return { question: null, run: null };
        const question = await store.createQuestion({
          id: ctx.newId("q"), runId: row.run_id, stageRunId: row.id, kind: event.questionKind, prompt: event.prompt, options: event.options,
        });
        const run = await patchRunIn(store, row.run_id, (current) => (isActiveRun(current) ? {
          patch: { status: "waiting_human" }, event: { type: "question.opened", stageRunId: row.id, data: { questionId: question.id } },
        } : null));
        return { question, run };
      }
      case "messages_untyped": { // Accepted but never typed before the stage ended: the delivery sweep sends them again.
        // Only this stage's own thread: a runner never requeues another conversation's messages.
        const threadId = row.thread_id ?? (row.run_id ? (await store.threadForRun(row.run_id))?.id : undefined);
        const own = [];
        for (const id of event.messageIds) if (threadId && (await store.getMessage(id))?.thread_id === threadId) own.push(id);
        await store.setAgentDelivery(own, ["typed"], "pending");
        return { question: null, run: null };
      }
      default:
        return { question: null, run: null };
    }
  }

  /** Apply the seq, the status change and the event's records in one transaction; `changed` is false when the stage had already ended. */
  async function apply(message: StageEventMessage): Promise<
    | ({ kind: "applied"; row: StageRunRow; changed: boolean } & Recorded)
    | { kind: "duplicate" } | { kind: "gap" } | { kind: "not_found" }
  > {
    const change = statusPatch(message.event, ctx.now());
    return ctx.store.transaction(async (store) => {
      const applied = await store.applyStageEvent(message.stageRunId, message.seq, {}, {
        type: `stage.${message.event.kind}`, data: eventData(message.event),
      });
      if (!applied.applied) return { kind: applied.reason };
      let row = applied.row;
      let changed = false;
      if (change) {
        try {
          row = await store.updateStageRun(message.stageRunId, change.from, change.patch);
          changed = true;
        } catch (error) {
          if (!(error instanceof FactoryError && error.code === "revision_conflict")) throw error;
        }
      }
      return { kind: "applied", row, changed, ...(await record(store, message, row, changed)) };
    });
  }

  async function sideEffects(message: StageEventMessage, row: StageRunRow, changed: boolean, recorded: Recorded): Promise<void> {
    const event = message.event;
    const run = row.run_id ? await ctx.store.getRun(row.run_id) : undefined;
    const threadId = row.thread_id ?? (run ? (await ctx.store.threadForRun(run.id))?.id ?? null : null);
    const employee = row.employee_id ? await ctx.store.getEmployee(row.employee_id) : undefined;
    switch (event.kind) {
      case "usage":
        if (run) await engine.checkBudgets(run.id);
        return;
      case "reply":
        if (!threadId) return;
        await ctx.threads.postFactoryMessage(threadId, event.body, { author: `employee:${row.employee_id ?? "unknown"}`, authorName: employee?.name ?? null,
          sourceId: `stage:${row.id}:${message.seq}`, replyToMessageId: event.replyTo });
        return;
      case "ask": {
        const question = recorded.question;
        if (!run || !question) return;
        ctx.events.publish({ event: { type: "question.updated", runId: run.id, questionId: question.id, at: ctx.now().toISOString() }, projectId: run.project_id });
        return postQuestion(ctx, run, question, row); // a failed post is reposted by the reconcile tick
      }
      case "finished":
        if (!changed) return;
        if (row.kind === "respond") await respondFinished(row, threadId, employee?.name ?? null);
        else await engine.advance(row);
        return;
      case "failed":
        if (!changed) return;
        if (row.kind !== "respond") await engine.onStageFailed(row, event.code, event.retryable);
        else if (run) await note(ctx, run, "The employee could not answer right now; the message is kept in the thread.");
        return;
      default:
        return;
    }
  }

  async function respondFinished(row: StageRunRow, threadId: string | null, employeeName: string | null): Promise<void> {
    const parsed = RespondResultSchema.safeParse(row.result);
    if (!parsed.success) {
      ctx.log("respond step returned an invalid result");
      return;
    }
    if (threadId) await ctx.threads.postFactoryMessage(threadId, parsed.data.reply, { author: `employee:${row.employee_id ?? "unknown"}`, authorName: employeeName, sourceId: `respond:${row.id}` });
    if (parsed.data.action !== "none") ctx.log(`respond action ${parsed.data.action} not applied: no conversation is bound`);
  }

  async function delegateRespond(handler: RespondStageEvents, message: StageEventMessage): Promise<FactoryRelayResult> {
    const result = await handler.handle(message);
    if (result.status !== 200) return { status: result.status, body: factoryErrorBody(result.code) };
    if (!result.applied) return { status: 200, body: { ok: true, result: { duplicate: true } } };
    const row = await ctx.store.getStageRun(message.stageRunId);
    const run = row?.run_id ? await ctx.store.getRun(row.run_id) : null;
    if (row) publishStage(ctx, run ?? null, row.id);
    // Respond steps count toward the run's budget (spec "Loops and limits").
    if (run && message.event.kind === "usage") {
      try {
        await engine.checkBudgets(run.id);
      } catch (error) {
        // The usage is recorded; the reconcile tick re-checks budgets.
        ctx.log("respond-step budget check failed", error);
      }
    }
    return { status: 200, body: { ok: true } };
  }

  return async function onStageEvent(message: StageEventMessage, origin?: { slot: string }): Promise<FactoryRelayResult> {
    const existing = await ctx.store.getStageRun(message.stageRunId);
    if (!existing) return { status: 404, body: factoryErrorBody("not_found") };
    if (existing.employee_id !== message.employeeId) return { status: 403, body: factoryErrorBody("forbidden") };
    if (origin) {
      const employee = await ctx.store.getEmployee(message.employeeId);
      if (!employee || employee.runtime_slot !== origin.slot) return { status: 403, body: factoryErrorBody("forbidden") };
    }
    const respondEvents = existing.kind === "respond" ? hooks.respondEvents?.() ?? null : null;
    if (respondEvents) return delegateRespond(respondEvents, message);
    const result = await apply(message);
    if (result.kind === "not_found") return { status: 404, body: factoryErrorBody("not_found") };
    if (result.kind === "duplicate") return { status: 200, body: { ok: true, result: { duplicate: true } } };
    // A gap asks the runner to resend from its oldest unacknowledged event.
    if (result.kind === "gap") return { status: 409, body: factoryErrorBody("revision_conflict") };
    const run = result.row.run_id ? await ctx.store.getRun(result.row.run_id) : null;
    if (result.run) publishRun(ctx, result.run);
    publishStage(ctx, run ?? null, result.row.id);
    try {
      await sideEffects(message, result.row, result.changed, { question: result.question, run: result.run });
    } catch (error) {
      // The event is recorded; the reconcile tick and startup repair a missed advance.
      ctx.log(`stage event side effect failed (${message.event.kind})`, error);
    }
    return { status: 200, body: { ok: true } };
  };
}
