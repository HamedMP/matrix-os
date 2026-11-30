/**
 * Delivering a member's answer to the stage that asked (spec 2730 "Talking to
 * employees"). The stage stays `waiting_human` until the runner accepts the
 * answer, so an unreachable employee computer never loses it: the answered
 * question plus the still-waiting stage are the durable record, and the
 * reconcile tick redelivers with the same message id (the runner drops a
 * message id it already queued).
 */
import { FACTORY_LIMITS, FactoryError, type ThreadChannel } from "@matrix-os/contracts/factory";
import type { QuestionRow, RunRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { prLimitsAnswered } from "./pr-limits.js";
import { publishRun, publishStage } from "./context.js";
import { orderedStageRuns, patchRunIn } from "./run-ops.js";
import { truncateBytes } from "./threads-port.js";

/** A stable message id per question, so redeliveries are deduped by the runner. */
export function answerMessageId(questionId: string): `msg_${string}` {
  return `msg_ans_${questionId.replace(/^q_/, "").slice(0, 56)}`;
}

/** Statuses that mean the delivery may succeed later (timeouts, a sleeping or restarting computer). */
function transient(status: number): boolean {
  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
}

export type AnswerDelivery = "delivered" | "pending" | "not_waiting";

/** Tell a stage waiting on a question that it was answered, and let the run continue once the runner has it. */
export async function deliverAnswer(
  ctx: CoordinatorContext, engine: FactoryEngine, question: QuestionRow, answer: string,
  by: { authorName: string; channel: ThreadChannel },
): Promise<AnswerDelivery> {
  if (!question.stage_run_id) return "not_waiting";
  if (await prLimitsAnswered(ctx, engine, question, answer, by)) return "not_waiting";
  const stage = await ctx.store.getStageRun(question.stage_run_id);
  if (!stage || stage.status !== "waiting_human" || !stage.employee_id) return "not_waiting";
  const employee = await ctx.store.getEmployee(stage.employee_id);
  if (!employee) return "not_waiting";
  const result = await ctx.relay.send(employee.runtime_slot, {
    type: "stage.message", stageRunId: stage.id, runId: stage.run_id,
    messages: [{
      messageId: answerMessageId(question.id), authorName: by.authorName.slice(0, 120) || "Project member", channel: by.channel, member: true,
      body: truncateBytes(`Answer to "${question.prompt.slice(0, 200)}": ${answer}`, FACTORY_LIMITS.messageBytes),
      at: new Date(question.answered_at ?? ctx.now()).toISOString(),
    }],
  });
  if (result.status < 200 || result.status >= 300) {
    if (transient(result.status)) {
      ctx.log(`answer not delivered yet (${result.status}); the reconcile tick retries it`);
      return "pending";
    }
    // The runner no longer has this stage: retry the stage instead of waiting for an answer it cannot take.
    ctx.log(`answer refused by the runner (${result.status})`);
    await engine.failStageRun(stage, "dispatch_unreachable", true);
    return "not_waiting";
  }
  // The stage and the run resume together: a crash between them would leave a waiting run that is never redelivered.
  let resumed: RunRow | null;
  try {
    resumed = await ctx.store.transaction(async (store) => {
      await store.updateStageRun(stage.id, ["waiting_human"], { status: "running" }, { type: "question.answered", data: { questionId: question.id } });
      return patchRunIn(store, question.run_id, (run) => (run.status === "waiting_human" && run.failure_code === null
        ? { patch: { status: "running" } } : null));
    });
  } catch (error) {
    if (error instanceof FactoryError && error.code === "revision_conflict") return "delivered";
    throw error;
  }
  publishStage(ctx, resumed, stage.id);
  if (resumed) publishRun(ctx, resumed);
  return "delivered";
}

/** Reconcile tick: resend answers whose stage is still waiting although its latest question was answered. */
export async function redeliverAnswers(ctx: CoordinatorContext, engine: FactoryEngine, run: RunRow): Promise<number> {
  if (run.status !== "waiting_human") return 0;
  const active = await ctx.store.activeStageRunForRun(run.id)
    // A PR-limits approval saved before a crash: its implement already finished, so act on the latest stage's answer.
    ?? (run.failure_code === null && run.pr_number === null ? (await orderedStageRuns(ctx, run.id)).at(-1) : undefined);
  if (!active || (active.status !== "waiting_human" && active.status !== "finished")) return 0;
  const questions = (await ctx.store.listQuestions(run.id)).filter((question) => question.stage_run_id === active.id
    && (active.status === "waiting_human" || question.kind === "approve"));
  if (questions.some((question) => question.status === "open")) return 0;
  const latest = questions.filter((question) => question.status === "answered").at(-1);
  if (!latest) return 0;
  const channel = (latest.answered_via ?? "control_tower") as ThreadChannel;
  const outcome = await deliverAnswer(ctx, engine, latest, latest.answer ?? "", { authorName: "Project member", channel });
  return outcome === "delivered" ? 1 : 0;
}
