/**
 * Slash commands and answers (spec 2730 "Talking to employees" 2). Commands act only for project members: `/stop` cancels the run (branch and PR
 * kept), `/pause` cancels the active stage and parks the run, `/resume` re-runs it, `/retry` re-runs the failed stage, `/approve` answers the open
 * approval, `/status` replies with the run's state. The first member answer wins.
 */
import { FactoryError, type FactoryCommandName, type ThreadChannel } from "@matrix-os/contracts/factory";
import type { QuestionRow, RunRow } from "../store/repository.js";
import { deliverAnswer } from "./answers.js";
import { publishRun, type CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { cancelActiveStage, finishRun, isActiveRun, note, patchRun, patchRunIn } from "./run-ops.js";
import type { FactoryCommandActor, FactoryCommandResult } from "./types.js";

const REOPENABLE_FAILURES = new Set(["checks_failed", "human_timeout", "cancelled"]);

export function describeRun(run: RunRow): string {
  const parts = [`Run ${run.task_key ?? run.task_id}: ${run.status.replace("_", " ")}`];
  if (run.current_stage) parts.push(`stage ${run.current_stage}`);
  if (run.pr_url) parts.push(`PR ${run.pr_url}`);
  const cost = Number(run.cost_usd);
  if (cost > 0) parts.push(`$${cost.toFixed(2)} ${run.cost_basis.replace("_", "-")}`);
  if (run.failure_code) parts.push(`(${run.failure_code})`);
  return `${parts.join(" · ")}.`;
}

export function createFactoryCommands(ctx: CoordinatorContext, engine: FactoryEngine) {
  async function answerQuestion(questionId: string, answer: string, actor: FactoryCommandActor & { authorName?: string }): Promise<QuestionRow> {
    if (!actor.member) throw new FactoryError("not_a_member", 403);
    // The answer and its intervention count commit together.
    const { result, run } = await ctx.store.transaction(async (store) => {
      const saved = await store.answerQuestion(questionId, { answer, via: actor.channel ?? "control_tower", by: actor.actor });
      if (!saved.ok) throw new FactoryError(saved.code, saved.code === "not_found" ? 404 : 409);
      return { result: saved, run: await patchRunIn(store, saved.question.run_id, () => ({ patch: { interventionsDelta: 1 } })) };
    });
    if (run) {
      ctx.events.publish({ event: { type: "question.updated", runId: run.id, questionId, at: ctx.now().toISOString() }, projectId: run.project_id });
      publishRun(ctx, run);
    }
    await deliverAnswer(ctx, engine, result.question, answer, { authorName: actor.authorName ?? actor.actor, channel: actor.channel ?? "control_tower" });
    return result.question;
  }

  /** The thread service recorded the first member answer itself: count it and resume the waiting stage. */
  async function questionAnswered(question: QuestionRow): Promise<void> {
    const run = await ctx.store.getRun(question.run_id);
    if (run) {
      ctx.events.publish({ event: { type: "question.updated", runId: run.id, questionId: question.id, at: ctx.now().toISOString() }, projectId: run.project_id });
      await patchRun(ctx, run.id, () => ({ patch: { interventionsDelta: 1 } }));
    }
    const channel = (question.answered_via ?? "control_tower") as ThreadChannel;
    await deliverAnswer(ctx, engine, question, question.answer ?? "", { authorName: "Project member", channel });
  }

  /** A member message reached an agent mid-stage or started a respond step (spec "Metrics": interventions). */
  async function noteIntervention(runId: string): Promise<void> {
    await patchRun(ctx, runId, () => ({ patch: { interventionsDelta: 1 } }));
  }

  async function applyCommand(runId: string, command: FactoryCommandName, actor: FactoryCommandActor): Promise<FactoryCommandResult> {
    if (!actor.member) throw new FactoryError("not_a_member", 403);
    const run = await ctx.store.getRun(runId);
    if (!run) throw new FactoryError("not_found", 404);
    const done = async (reply: string | null): Promise<FactoryCommandResult> => {
      const current = (await ctx.store.getRun(runId)) ?? run;
      if (reply) await note(ctx, current, reply, undefined, actor.replyToMessageId ? { replyToMessageId: actor.replyToMessageId, sourceId: `command:${actor.replyToMessageId}` } : {});
      return { run: current, reply };
    };
    switch (command) {
      case "status":
        return { run, reply: describeRun(run) };
      case "stop": {
        if (!isActiveRun(run)) throw new FactoryError("run_not_active", 409);
        await cancelActiveStage(ctx, run, "cancelled");
        await finishRun(ctx, run.id, { status: "cancelled", outcome: "cancelled", interventionsDelta: 1, message: null });
        return done("Stopped. The branch and pull request are kept.");
      }
      case "pause": {
        if (!isActiveRun(run) || run.status === "paused") throw new FactoryError("run_not_active", 409);
        await cancelActiveStage(ctx, run, "cancelled");
        await patchRun(ctx, run.id, (current) => (isActiveRun(current) && current.status !== "paused" ? {
          patch: { status: "paused", interventionsDelta: 1 }, event: { type: "run.paused", data: { from: current.status } },
        } : null));
        return done("Paused. Use /resume to continue.");
      }
      case "resume": {
        if (run.status !== "paused") throw new FactoryError("run_not_active", 409);
        const resumed = await patchRun(ctx, run.id, (current) => (current.status === "paused" ? {
          patch: { status: "running", interventionsDelta: 1 }, event: { type: "run.resumed", data: {} },
        } : null));
        if (resumed) await engine.rerunLatest(resumed);
        return done("Resumed.");
      }
      case "retry": {
        const reopen = run.status === "failed" || (run.status === "waiting_human" && REOPENABLE_FAILURES.has(run.failure_code ?? ""));
        if (!reopen) throw new FactoryError("run_not_active", 409);
        const reopened = await patchRun(ctx, run.id, (current) => (current.status === run.status ? {
          patch: { status: "running", outcome: null, failureCode: null, finishedAt: null, interventionsDelta: 1 },
          event: { type: "run.retried", data: { from: current.status, code: current.failure_code } },
        } : null));
        if (reopened) await engine.rerunLatest(reopened);
        return done("Retrying.");
      }
      case "approve": {
        const open = (await ctx.store.listQuestions(run.id, { openOnly: true })).find((question) => question.kind === "approve");
        if (!open) return { run, reply: "Nothing is waiting for approval." };
        await answerQuestion(open.id, "approved", actor);
        return done("Approved.");
      }
      default:
        throw new FactoryError("unknown_command", 400);
    }
  }

  return { applyCommand, answerQuestion, questionAnswered, noteIntervention };
}

export type FactoryCommands = ReturnType<typeof createFactoryCommands>;
