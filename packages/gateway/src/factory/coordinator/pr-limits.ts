/**
 * The PR-limits gate (spec 2730 "Pull requests"): an implement whose change is
 * over `pr.limits` pushes its branch, asks the thread (an `approve` question)
 * and finishes with `prBlocked`. The run waits; it never moves on without a
 * PR. `/approve` (or an approving answer) dispatches implement again with
 * `prior.prLimitsApproved`, which opens the PR from the pushed branch; any
 * other answer asks for a smaller change (rework).
 */
import type { ThreadChannel } from "@matrix-os/contracts/factory";
import type { QuestionRow, RunRow, StageRunRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { postQuestion } from "./answers.js";
import { isActiveRun, loadDefinition, patchRun } from "./run-ops.js";

export const PR_LIMITS_APPROVED_EVENT = "pr_limits.approved";

export function isPrBlocked(result: unknown): boolean {
  return Boolean(result && typeof result === "object" && (result as { prBlocked?: unknown }).prBlocked === "pr_limits_exceeded");
}

export function isApprovalAnswer(answer: string): boolean {
  return /^\s*\/?(approve|approved|yes|ok|lgtm)\b/i.test(answer);
}

function resultBranch(result: unknown): string | null {
  const branch = result && typeof result === "object" ? (result as { branch?: unknown }).branch : null;
  return typeof branch === "string" && branch.length > 0 && branch.length <= 255 ? branch : null;
}

/** The finished over-limit implement keeps the run waiting on its approval. */
export async function parkForPrLimits(ctx: CoordinatorContext, engine: FactoryEngine, run: RunRow, stageRun: StageRunRow): Promise<void> {
  const branch = resultBranch(stageRun.result);
  await patchRun(ctx, run.id, (current) => (isActiveRun(current) ? {
    patch: { status: "waiting_human", ...(branch && !current.branch ? { branch } : {}) },
  } : null));
  const questions = (await ctx.store.listQuestions(run.id)).filter((question) => question.kind === "approve" && question.stage_run_id === stageRun.id);
  const answered = questions.find((question) => question.answer !== null && question.answer !== undefined);
  if (answered) {
    // Answered while the stage was still finishing: act on it now.
    await prLimitsAnswered(ctx, engine, answered, answered.answer ?? "", { authorName: "Project member", channel: (answered.answered_via ?? "control_tower") as ThreadChannel });
    return;
  }
  if (questions.length === 0) {
    const question = await ctx.store.createQuestion({
      id: ctx.newId("q"), runId: run.id, stageRunId: stageRun.id, kind: "approve",
      prompt: "This change is over the factory's PR limits. Approve to open the PR anyway, or ask for a smaller change.", options: ["Approve", "Make it smaller"],
    });
    await postQuestion(ctx, run, question, stageRun);
  }
}

/** True when the question belongs to a parked over-limit implement (and was handled here). */
export async function prLimitsAnswered(
  ctx: CoordinatorContext, engine: FactoryEngine, question: QuestionRow, answer: string, by: { authorName: string; channel: ThreadChannel },
): Promise<boolean> {
  if (question.kind !== "approve" || !question.stage_run_id) return false;
  const stage = await ctx.store.getStageRun(question.stage_run_id);
  if (!stage || stage.status !== "finished" || stage.stage_kind !== "implement" || !isPrBlocked(stage.result)) return false;
  const run = await ctx.store.getRun(question.run_id);
  if (!run || !isActiveRun(run) || run.pr_number !== null) return true;
  if (await ctx.store.activeStageRunForRun(run.id)) return true;
  const def = await loadDefinition(ctx, run);
  const implement = def?.stages.find((candidate) => candidate.id === stage.stage_id);
  if (!def || !implement) return true;
  if (!isApprovalAnswer(answer)) {
    await engine.rework(run.id, {
      reason: "message",
      messages: [{ authorName: by.authorName, channel: by.channel, body: `Make the change smaller so it fits the PR limits. ${answer}`.slice(0, 1500) }],
    });
    return true;
  }
  const approved = await patchRun(ctx, run.id, (current) => (isActiveRun(current) ? {
    patch: { status: "running", ...(current.branch ? {} : { branch: resultBranch(stage.result) }) },
    event: { type: PR_LIMITS_APPROVED_EVENT, stageRunId: stage.id, data: { stageRunId: stage.id, questionId: question.id } },
  } : null));
  if (approved) await engine.schedule(approved, def, implement, { kind: "implement", ...(stage.role_id ? { roleId: stage.role_id } : {}) });
  return true;
}
