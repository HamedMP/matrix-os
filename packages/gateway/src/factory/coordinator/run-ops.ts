/**
 * Small run operations every engine module uses: revision-guarded patches with
 * a bounded retry, ending a run, cancelling its active stage, card moves and
 * thread notes. Every state change and its event commit together.
 */
import {
  ACTIVE_RUN_STATUSES, ACTIVE_STAGE_RUN_STATUSES, FactoryError, factoryErrorCopy,
  type FactoryDefinition, type FactoryErrorCode, type RunOutcome, type RunStatus, type StageRunStatus,
} from "@matrix-os/contracts/factory";
import type { FactoryMessageOptions, FactoryMoveRule } from "./types.js";
import type { FactoryRepository, RunEventInput, RunPatch, RunRow, StageRunRow } from "../store/repository.js";
import { factoryActorOf, publishRun, publishStage, type CoordinatorContext } from "./context.js";

const PATCH_ATTEMPTS = 4;

export function isActiveRun(run: Pick<RunRow, "status">): boolean {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(run.status);
}

export function isActiveStage(stage: Pick<StageRunRow, "status">): boolean {
  return stage.status === "queued" || (ACTIVE_STAGE_RUN_STATUSES as readonly string[]).includes(stage.status);
}

/**
 * Read the run, ask `mutate` for a patch, and write it guarded by the revision
 * just read; a concurrent writer makes us re-read and decide again. Returns
 * null when `mutate` declines (the run no longer needs the change).
 */
export async function patchRun(
  ctx: CoordinatorContext,
  runId: string,
  mutate: (run: RunRow) => { patch: RunPatch; event?: RunEventInput } | null,
): Promise<RunRow | null> {
  const updated = await patchRunIn(ctx.store, runId, mutate);
  if (updated) publishRun(ctx, updated);
  return updated;
}

/**
 * `patchRun` on a given store (one bound to a transaction) without publishing:
 * the caller publishes after its transaction commits.
 */
export async function patchRunIn(
  store: FactoryRepository,
  runId: string,
  mutate: (run: RunRow) => { patch: RunPatch; event?: RunEventInput } | null,
): Promise<RunRow | null> {
  for (let attempt = 0; attempt < PATCH_ATTEMPTS; attempt += 1) {
    const run = await store.getRun(runId);
    if (!run) return null;
    const change = mutate(run);
    if (!change) return null;
    try {
      return await store.updateRun(run.id, Number(run.revision), change.patch, change.event);
    } catch (error) {
      if (error instanceof FactoryError && error.code === "revision_conflict") continue;
      throw error;
    }
  }
  throw new FactoryError("revision_conflict", 409);
}

/**
 * A run's stage runs in the order they were created. Rows can share a
 * `created_at`, so the order comes from each row's first run event (its
 * dispatch or queue event, whose seq is strictly increasing).
 */
export async function orderedStageRuns(ctx: CoordinatorContext, runId: string): Promise<StageRunRow[]> {
  const rows = await ctx.store.listStageRuns(runId);
  const events = await ctx.store.listControlEvents(runId);
  const first = new Map<string, number>();
  for (const event of events) if (event.stage_run_id && !first.has(event.stage_run_id)) first.set(event.stage_run_id, event.seq);
  const at = (row: StageRunRow) => new Date(row.created_at).getTime();
  return [...rows].sort((a, b) => (first.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (first.get(b.id) ?? Number.MAX_SAFE_INTEGER) || at(a) - at(b));
}

/**
 * Finished review rounds of a review stage in the current cycle: rounds count
 * from the latest primary implement, so a rework starts a fresh set of rounds.
 * `rows` must be in creation order (`orderedStageRuns`).
 */
export function reviewRoundsInCycle(rows: readonly StageRunRow[], reviewStageId: string): number {
  let cycleStart = -1;
  rows.forEach((row, index) => { if (row.stage_kind === "implement" && row.stage_id !== reviewStageId) cycleStart = index; });
  return rows.filter((row, index) => index > cycleStart && row.stage_id === reviewStageId && row.stage_kind === "review"
    && row.status === "finished").length;
}

export async function loadDefinition(ctx: CoordinatorContext, run: Pick<RunRow, "factory_id" | "factory_version">): Promise<FactoryDefinition | null> {
  const served = await ctx.registry.getFactory(run.factory_id, run.factory_version);
  return served?.definition ?? null;
}

export async function threadIdFor(ctx: CoordinatorContext, run: RunRow): Promise<string | null> {
  const thread = await ctx.store.threadForRun(run.id);
  return thread?.id ?? null;
}

/** A coordinator note in the run thread (a command's confirmation replies to the command); delivery problems never block the run. */
export async function note(ctx: CoordinatorContext, run: RunRow, body: string, questionId?: string, reply: Pick<FactoryMessageOptions, "replyToMessageId" | "sourceId"> = {}): Promise<void> {
  try {
    const threadId = await threadIdFor(ctx, run);
    if (!threadId) return;
    await ctx.threads.postFactoryMessage(threadId, body, {
      author: factoryActorOf(run.factory_id), authorName: "Factory", ...(questionId ? { questionId } : {}), ...reply,
    });
  } catch (error) {
    ctx.log("thread note failed", error);
  }
}

/** Factory automation card move (a registered rule); failures are logged, never fatal. False when the write failed. */
export async function moveCard(ctx: CoordinatorContext, run: RunRow, rule: FactoryMoveRule): Promise<boolean> {
  try {
    await ctx.board.moveCard(run.task_id, rule, factoryActorOf(run.factory_id));
    return true;
  } catch (error) {
    ctx.log(`card move (${rule}) failed`, error);
    return false;
  }
}

/** Cancel the run's active stage (queued or live) and tell its runner; returns the cancelled row. */
export async function cancelActiveStage(ctx: CoordinatorContext, run: RunRow, reason: FactoryErrorCode): Promise<StageRunRow | null> {
  const active = await ctx.store.activeStageRunForRun(run.id);
  if (!active) return null;
  let cancelled: StageRunRow;
  try {
    // The cancelled stage's questions close with it, not when they expire.
    cancelled = await ctx.store.transaction(async (store) => {
      const row = await store.updateStageRun(active.id, [active.status as StageRunStatus], {
        status: "cancelled", failureCode: reason, finishedAt: ctx.now(),
      }, { type: "stage.cancelled", data: { reason } });
      await store.cancelOpenQuestions(run.id, { stageRunId: active.id });
      return row;
    });
  } catch (error) {
    if (error instanceof FactoryError && error.code === "revision_conflict") return null;
    throw error;
  }
  publishStage(ctx, run, cancelled.id);
  if (active.status !== "queued" && active.employee_id) {
    const employee = await ctx.store.getEmployee(active.employee_id);
    if (employee) {
      const result = await ctx.relay.send(employee.runtime_slot, { type: "stage.cancel", stageRunId: active.id, runId: run.id, reason });
      if (result.status >= 300) ctx.log(`stage.cancel not delivered (${result.status})`);
    }
  }
  return cancelled;
}

export interface FinishRunInput {
  status: Extract<RunStatus, "done" | "failed" | "cancelled">;
  outcome: RunOutcome | null;
  failureCode?: FactoryErrorCode | null;
  prState?: RunPatch["prState"];
  mergedAt?: Date | null;
  interventionsDelta?: number;
  /** Thread copy; defaults to the code's fixed copy for failures. */
  message?: string | null;
}

/** End an active run with its outcome; open questions are cancelled. Null when it had already ended. */
export async function finishRun(ctx: CoordinatorContext, runId: string, input: FinishRunInput): Promise<RunRow | null> {
  // The run's end and its questions' cancel commit together.
  const ended = await ctx.store.transaction(async (store) => {
    const row = await patchRunIn(store, runId, (run) => (isActiveRun(run) ? {
      patch: {
        status: input.status, outcome: input.outcome, failureCode: input.failureCode ?? null, finishedAt: ctx.now(),
        ...(input.prState !== undefined ? { prState: input.prState } : {}),
        ...(input.mergedAt !== undefined ? { mergedAt: input.mergedAt } : {}),
        ...(input.interventionsDelta ? { interventionsDelta: input.interventionsDelta } : {}),
      },
      event: { type: `run.${input.status}`, data: { outcome: input.outcome, code: input.failureCode ?? null } },
    } : null));
    if (row) await store.cancelOpenQuestions(row.id);
    return row;
  });
  if (!ended) return null;
  publishRun(ctx, ended);
  const message = input.message !== undefined ? input.message : input.failureCode ? factoryErrorCopy(input.failureCode) : null;
  if (message) await note(ctx, ended, message);
  return ended;
}

/** Fail the run: cancel whatever is still active, then end it with `code`. */
export async function failRun(ctx: CoordinatorContext, run: RunRow, code: FactoryErrorCode): Promise<RunRow | null> {
  await cancelActiveStage(ctx, run, code);
  return finishRun(ctx, run.id, { status: "failed", outcome: "failed", failureCode: code });
}
