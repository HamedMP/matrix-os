/**
 * Coordinator restart (spec 2730 "Robustness", "Failure modes"): every unfinished run is reconciled against its card, and a run whose last stage
 * ended without the engine acting on it is advanced (or failed) exactly once. Stages still dispatched or running are left alone: their runners keep
 * working and report through their outboxes, so nothing is dispatched twice.
 */
import { isRetryableFactoryCode, type FactoryErrorCode } from "@matrix-os/contracts/factory";
import type { RunRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";
import type { FactoryEngine } from "./engine.js";
import { failRun, isActiveRun, loadDefinition, note, orderedStageRuns, patchRun } from "./run-ops.js";

export interface RunRepairResult {
  runId: string;
  action: "none" | "started" | "advanced" | "failed";
}

/**
 * Repair one run that is `queued`/`running` with no active stage. `graceMs`
 * skips stages that ended moments ago, whose event handler may still be
 * advancing them (the live tick passes 30 s; startup passes 0).
 */
export async function repairIdleRun(ctx: CoordinatorContext, engine: FactoryEngine, run: RunRow, graceMs = 0): Promise<RunRepairResult["action"]> {
  if (!isActiveRun(run) || (run.status !== "running" && run.status !== "queued")) return "none";
  if (await ctx.store.activeStageRunForRun(run.id)) return "none";
  const rows = (await orderedStageRuns(ctx, run.id)).filter((row) => row.kind === "stage");
  const latest = rows.at(-1);
  if (!latest) {
    await engine.startRun(run);
    return "started";
  }
  // An interrupted /resume, /retry or rework reopened the run after its latest stage ended but never created the replacement.
  const events = await ctx.store.listControlEvents(run.id);
  const stageSeq = events.findLast((event) => event.stage_run_id === latest.id)?.seq ?? 0;
  const reopened = events.findLast((event) => ["run.resumed", "run.retried", "run.rework"].includes(event.type) && event.seq > stageSeq);
  const def = reopened?.type === "run.rework" ? await loadDefinition(ctx, run) : null;
  if (reopened) await (def ? engine.startRework(run, def) : engine.rerunLatest(run));
  if (reopened) return "started";
  const endedAt = latest.finished_at ? new Date(latest.finished_at).getTime() : 0;
  if (graceMs > 0 && ctx.now().getTime() - endedAt < graceMs) return "none";
  if (latest.status === "finished") {
    await engine.advance(latest);
    return "advanced";
  }
  if (latest.status === "failed") {
    const code = (latest.failure_code ?? "internal_error") as FactoryErrorCode;
    await engine.onStageFailed(latest, code, isRetryableFactoryCode(code));
    return "failed";
  }
  // A cancelled latest stage is a step interrupted after the cancel: a failure ends the run, a command or timeout parks it for /retry.
  const code = (latest.failure_code ?? "cancelled") as FactoryErrorCode;
  if (code !== "cancelled" && code !== "human_timeout") return (await failRun(ctx, run, code), "failed");
  const parked = await patchRun(ctx, run.id, (current) => (current.status === run.status ? {
    patch: { status: "waiting_human", failureCode: code }, event: { type: "run.waiting_human", data: { code } } } : null));
  if (parked) await note(ctx, parked, "The run stopped without a next step. Use /retry to continue or /stop to end it.");
  return "failed";
}

export function createCoordinatorStartup(
  ctx: CoordinatorContext,
  engine: FactoryEngine,
  automation: { reconcileRun(run: RunRow): Promise<unknown> },
) {
  return async function reconcileOnStart(): Promise<RunRepairResult[]> {
    const results: RunRepairResult[] = [];
    for (const run of await ctx.store.listActiveRuns()) {
      try {
        await automation.reconcileRun(run);
        const current = await ctx.store.getRun(run.id);
        const action = current ? await repairIdleRun(ctx, engine, current) : "none";
        results.push({ runId: run.id, action });
      } catch (error) {
        ctx.log("startup reconcile of a run failed", error);
        results.push({ runId: run.id, action: "none" });
      }
    }
    return results;
  };
}
