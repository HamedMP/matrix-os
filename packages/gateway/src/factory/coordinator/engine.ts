/**
 * The stage engine (spec 2730 "Stage engine"): schedule a stage on an employee, advance on a valid result, follow review rounds, check failures and
 * the ship gate, retry retryable failures once on another employee, and enforce budgets. Stages never overlap within a run: the one-active-stage
 * index refuses a second dispatch, so restarts and races cannot double-dispatch.
 */
import {
  FactoryError, isRetryableFactoryCode,
  type FactoryDefinition, type FactoryErrorCode, type FactoryStage, type StageKind,
} from "@matrix-os/contracts/factory";
import type { RunRow, StageRunRow } from "../store/repository.js";
import { isFactoryHarnessVerified } from "../runner/harness-support.js";
import { publishStage, type CoordinatorContext } from "./context.js";
import { buildStageDispatch, candidateEmployees, checksRunFailed, type DispatchKind } from "./dispatch.js";
import {
  cancelActiveStage, failRun, finishRun, isActiveRun, loadDefinition, moveCard, note, orderedStageRuns, patchRun, reviewRoundsInCycle,
} from "./run-ops.js";
import { isPrBlocked, parkForPrLimits } from "./pr-limits.js";
import type { FactoryReworkInput } from "./types.js";

/** Resends to the first employee before trying another one (spec "Failure modes": 30 s / 2 min / 10 min). */
export const DISPATCH_RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const;

/** A dispatched stage run's resend deadline, set before its send so a crash in between is resent (longer than the 60 s wake; a send clears it). */
export const DISPATCH_UNSENT_DEADLINE_MS = 120_000;

export interface ScheduleOptions {
  /** Override the stage's own kind (a review stage's fix runs as `implement`). */
  kind?: DispatchKind;
  roleId?: string;
  attempt?: number;
  excludeEmployeeId?: string | null;
}

/** Findings that block the `findings_only` gate: `blocking` when given, else the findings whose severity is `blocking`. */
export function blockingFindings(result: unknown): number {
  if (!result || typeof result !== "object") return 0;
  const record = result as { blocking?: unknown; findings?: unknown };
  if (typeof record.blocking === "number" && Number.isFinite(record.blocking)) return Math.max(0, Math.floor(record.blocking));
  if (Array.isArray(record.findings)) {
    return record.findings.filter((finding) => (finding as { severity?: unknown } | null)?.severity === "blocking").length;
  }
  return typeof record.findings === "number" ? Math.max(0, Math.floor(record.findings)) : 0;
}

/** A checks result passes only when it says so explicitly. */
export function checksPassed(result: unknown): boolean {
  return Boolean(result && typeof result === "object" && (result as { passed?: unknown }).passed === true);
}

export class FactoryEngine {
  constructor(private readonly ctx: CoordinatorContext) {}

  firstImplement(def: FactoryDefinition): FactoryStage | undefined {
    return def.stages.find((stage) => stage.kind === "implement");
  }

  /** Start a freshly claimed run at its first stage. */
  async startRun(run: RunRow): Promise<void> {
    const def = await loadDefinition(this.ctx, run);
    if (!def) {
      await failRun(this.ctx, run, "invalid_factory_file");
      return;
    }
    await this.enterStage(run, def, def.stages[0]!);
  }

  /** Go to a stage, `ship` gate, or `stop`. */
  async goTo(run: RunRow, def: FactoryDefinition, target: string | undefined): Promise<void> {
    if (!target || target === "stop") {
      await finishRun(this.ctx, run.id, { status: "done", outcome: null, message: "The factory finished this run." });
      return;
    }
    const stage = def.stages.find((candidate) => candidate.id === target);
    if (!stage) {
      await failRun(this.ctx, run, "invalid_factory_file");
      return;
    }
    await this.enterStage(run, def, stage);
  }

  async enterStage(run: RunRow, def: FactoryDefinition, stage: FactoryStage, options: ScheduleOptions = {}): Promise<void> {
    if (stage.kind === "ship") {
      await this.enterShipGate(run, stage);
      return;
    }
    await this.schedule(run, def, stage, options);
  }

  /** Create the stage run (dispatched to the first free employee, else queued) and send it. */
  async schedule(run: RunRow, def: FactoryDefinition, stage: FactoryStage, options: ScheduleOptions = {}): Promise<StageRunRow | null> {
    const ctx = this.ctx;
    const kind = options.kind ?? (stage.kind as DispatchKind);
    const implement = this.firstImplement(def);
    let roleId = options.roleId ?? (kind === "checks" ? implement?.role : stage.role);
    let preferred = run.pinned_employee_id;
    if (kind === "checks") {
      // Checks run on the computer that implemented the change.
      const stages = await orderedStageRuns(ctx, run.id);
      const implementer = [...stages].reverse().find((row) => row.stage_kind === "implement" && row.status === "finished");
      preferred = implementer?.employee_id ?? preferred;
      roleId = implementer?.role_id ?? roleId;
    }
    if (!roleId) {
      await failRun(ctx, run, "invalid_factory_file");
      return null;
    }
    const thread = await ctx.store.threadForRun(run.id);
    const threadId = thread?.id ?? (await ctx.threads.openRunThread(run, await ctx.board.getCard(run.task_id))).threadId;
    const candidates = await candidateEmployees(ctx, roleId, { preferred, exclude: options.excludeEmployeeId ?? null });
    const base = {
      runId: run.id, threadId, stageId: stage.id, stageKind: kind, kind: "stage" as const,
      attempt: options.attempt ?? 1, roleId,
    };
    for (const employee of candidates) {
      const pin = (await ctx.store.listEmployeeRoles([employee.id])).find((row) => row.role_id === roleId);
      try {
        const row = await ctx.store.transaction(async (store) => {
          const created = await store.createStageRun({
            ...base, id: ctx.newId("stg"), employeeId: employee.id, roleVersion: pin?.role_version ?? null,
            accessSource: employee.access_source as "matrix_ai" | "own_login", status: "dispatched",
          }, { type: "stage.dispatched", data: { stageId: stage.id, kind, employeeId: employee.id, attempt: base.attempt } });
          return store.updateStageRun(created.id, ["dispatched"], { nextAttemptAt: this.unsentDeadline() });
        });
        await this.markRunning(run, stage.id, stage.kind);
        await this.send(row);
        return row;
      } catch (error) {
        if (error instanceof FactoryError && error.code === "employee_busy") continue;
        if (error instanceof FactoryError && error.code === "stage_already_active") return null;
        throw error;
      }
    }
    try {
      const queued = await ctx.store.createStageRun({ ...base, id: ctx.newId("stg"), employeeId: null, status: "queued" },
        { type: "stage.queued", data: { stageId: stage.id, kind } });
      // A run that already started is working again (waiting for an employee); a fresh run stays `queued`.
      await patchRun(ctx, run.id, (current) => (isActiveRun(current) ? {
        patch: { currentStage: stage.id, currentStageKind: stage.kind, ...(current.started_at && current.status !== "running" ? { status: "running" as const, failureCode: null } : {}) },
      } : null));
      publishStage(ctx, run, queued.id);
      return queued;
    } catch (error) {
      if (error instanceof FactoryError && error.code === "stage_already_active") return null;
      throw error;
    }
  }

  private unsentDeadline(): Date {
    return new Date(this.ctx.now().getTime() + DISPATCH_UNSENT_DEADLINE_MS);
  }

  /** The run is working on `stageId`; the first stage moves the card to In progress. */
  private async markRunning(run: RunRow, stageId: string, stageKind: StageKind): Promise<void> {
    const updated = await patchRun(this.ctx, run.id, (current) => {
      if (!isActiveRun(current)) return null;
      if (current.status === "running" && current.current_stage === stageId) return null;
      return { patch: { status: "running", currentStage: stageId, currentStageKind: stageKind, failureCode: null, ...(current.started_at ? {} : { startedAt: this.ctx.now() }) } };
    });
    if (updated || run.started_at === null) await moveCard(this.ctx, run, "start");
  }

  /** Send a dispatched stage run; an unreachable first employee is retried after 30 s, 2 min and 10 min, then fails `dispatch_unreachable` (retryable). */
  async send(stageRun: StageRunRow): Promise<void> {
    const ctx = this.ctx;
    const run = stageRun.run_id ? await ctx.store.getRun(stageRun.run_id) : undefined;
    const employee = stageRun.employee_id ? await ctx.store.getEmployee(stageRun.employee_id) : undefined;
    if (!run || !employee) return;
    const def = await loadDefinition(ctx, run);
    const stage = def?.stages.find((candidate) => candidate.id === stageRun.stage_id);
    const message = def && stage ? await buildStageDispatch(ctx, { run, stageRun, employee, def, stage }) : null;
    publishStage(ctx, run, stageRun.id);
    if (!message) {
      await this.failStageRun(stageRun, "invalid_role_file", false);
      return;
    }
    const result = await ctx.relay.send(employee.runtime_slot, message, { wake: true });
    if (result.status >= 200 && result.status < 300) {
      if (stageRun.next_attempt_at) await this.updateDispatched(stageRun, { nextAttemptAt: null });
      // Local test mode runs claude and codex before their live spike is recorded; say so where people follow the run.
      const harness = message.harness;
      if (employee.local && harness && !isFactoryHarnessVerified(harness) && Number(stageRun.dispatch_retries ?? 0) === 0) {
        await note(ctx, run, `Unverified harness: ${harness} has not passed the factory harness check yet; local test mode runs it anyway.`);
      }
      return;
    }
    ctx.log(`dispatch to employee not accepted (${result.status})`);
    // The first employee is retried on a durable schedule; the runner dedupes a resent stage run by id.
    const retries = Number(stageRun.dispatch_retries ?? 0);
    if (stageRun.attempt === 1 && retries < DISPATCH_RETRY_DELAYS_MS.length) {
      const delayMs = DISPATCH_RETRY_DELAYS_MS[retries]!;
      const scheduled = await this.updateDispatched(stageRun, {
        nextAttemptAt: new Date(ctx.now().getTime() + delayMs), dispatchRetries: retries + 1,
      }, { type: "stage.dispatch_retry", data: { retry: retries + 1, delayMs } });
      if (scheduled && retries === 0) await note(ctx, run, "Could not reach the employee; retrying shortly.");
      return;
    }
    // The outcome may be unknown (the runner may have accepted it): end it there before trying anyone else.
    const cancel = await ctx.relay.send(employee.runtime_slot, { type: "stage.cancel", stageRunId: stageRun.id, runId: run.id, reason: "dispatch_unreachable" });
    if (cancel.status >= 300 && cancel.status !== 404) ctx.log(`stage.cancel after a failed dispatch not delivered (${cancel.status})`);
    await this.failStageRun(stageRun, "dispatch_unreachable", true);
  }

  /** Patch a stage run that is still `dispatched`; false when it moved on meanwhile (accepted, cancelled). */
  private async updateDispatched(stageRun: StageRunRow, patch: { nextAttemptAt: Date | null; dispatchRetries?: number }, event?: { type: string; data: Record<string, unknown> }): Promise<boolean> {
    try {
      await this.ctx.store.updateStageRun(stageRun.id, ["dispatched"], patch, event);
      return true;
    } catch (error) {
      if (error instanceof FactoryError && error.code === "revision_conflict") return false;
      throw error;
    }
  }

  /** Resend dispatches whose retry is due (reconcile tick); the schedule lives in the store, so it survives restarts. */
  async retryDueDispatches(): Promise<number> {
    const ctx = this.ctx;
    let resent = 0;
    for (const due of await ctx.store.listDispatchRetriesDue(ctx.now())) {
      if (!due.run_id) continue;
      try {
        const sent = await ctx.runLock(due.run_id, async () => {
          const current = await ctx.store.getStageRun(due.id);
          if (!current || current.status !== "dispatched" || !current.next_attempt_at) return false;
          if (new Date(current.next_attempt_at).getTime() > ctx.now().getTime()) return false;
          const run = await ctx.store.getRun(due.run_id!);
          if (!run || !isActiveRun(run) || run.status === "paused") return false;
          await this.send(current);
          return true;
        });
        if (sent) resent += 1;
      } catch (error) {
        ctx.log("dispatch retry failed", error);
      }
    }
    return resent;
  }

  /** Mark a live stage run failed (coordinator side) and apply the failure rules. */
  async failStageRun(stageRun: StageRunRow, code: FactoryErrorCode, retryable: boolean): Promise<void> {
    let failed: StageRunRow;
    try {
      failed = await this.ctx.store.updateStageRun(stageRun.id, ["queued", "dispatched", "accepted", "running", "waiting_human"], {
        status: "failed", failureCode: code, finishedAt: this.ctx.now(),
      }, { type: "stage.failed", data: { code, retryable } });
    } catch (error) {
      if (error instanceof FactoryError && error.code === "revision_conflict") return;
      throw error;
    }
    await this.onStageFailed(failed, code, retryable);
  }

  /** Failure rules: retryable codes retry once (on another employee when possible); anything else fails the run. */
  async onStageFailed(stageRun: StageRunRow, code: FactoryErrorCode, retryable: boolean): Promise<void> {
    const ctx = this.ctx;
    if (!stageRun.run_id) return;
    const run = await ctx.store.getRun(stageRun.run_id);
    if (!run || !isActiveRun(run) || run.status === "paused") return;
    const def = await loadDefinition(ctx, run);
    const stage = def?.stages.find((candidate) => candidate.id === stageRun.stage_id);
    if (def && stage && isRetryableFactoryCode(code) && stageRun.attempt < 2) {
      await note(ctx, run, `${code === "dispatch_unreachable" ? "Could not reach the employee" : "The stage stopped"}; retrying once.`);
      await this.schedule(run, def, stage, {
        kind: stageRun.stage_kind as DispatchKind, ...(stageRun.role_id ? { roleId: stageRun.role_id } : {}),
        attempt: stageRun.attempt + 1, excludeEmployeeId: stageRun.employee_id,
      });
      return;
    }
    await failRun(ctx, run, code);
  }

  /** Advance after a stage run finished with a valid result. */
  async advance(stageRun: StageRunRow): Promise<void> {
    const ctx = this.ctx;
    if (!stageRun.run_id) return;
    const run = await ctx.store.getRun(stageRun.run_id);
    if (!run || !isActiveRun(run) || run.status === "paused") return;
    const def = await loadDefinition(ctx, run);
    const stage = def?.stages.find((candidate) => candidate.id === stageRun.stage_id);
    if (!def || !stage) {
      await failRun(ctx, run, "invalid_factory_file");
      return;
    }
    if (stageRun.stage_kind === "implement") {
      // Over the PR limits: wait for /approve (or a smaller change) instead of moving on without a PR.
      if (isPrBlocked(stageRun.result) && run.pr_number === null) {
        await parkForPrLimits(ctx, this, run, stageRun);
        return;
      }
      // A review fix goes back to its review; a primary implement follows `next`.
      if (stage.kind === "review") await this.schedule(run, def, stage);
      else await this.goTo(run, def, stage.next);
      return;
    }
    if (stageRun.stage_kind === "review") {
      await this.afterReview(run, def, stage, stageRun);
      return;
    }
    if (stageRun.stage_kind === "checks") {
      if (!checksPassed(stageRun.result)) {
        await this.checksFailed(run, def, stage, { source: "command", stageRunId: stageRun.id });
        return;
      }
      if (stage.requireCi) await this.waitForCi(run, stage);
      else await this.goTo(run, def, stage.next);
    }
  }

  private async afterReview(run: RunRow, def: FactoryDefinition, stage: FactoryStage, stageRun: StageRunRow): Promise<void> {
    const blocking = blockingFindings(stageRun.result);
    if (blocking === 0) {
      await this.goTo(run, def, stage.next);
      return;
    }
    const rounds = reviewRoundsInCycle(await orderedStageRuns(this.ctx, run.id), stage.id);
    if (rounds >= (stage.maxRounds ?? 3)) {
      await failRun(this.ctx, run, "review_rounds_exhausted");
      return;
    }
    await note(this.ctx, run, `Review round ${rounds} found ${blocking} blocking finding${blocking === 1 ? "" : "s"}; sending them back for a fix.`);
    await this.schedule(run, def, stage, { kind: "implement", ...(stage.fixRole ? { roleId: stage.fixRole } : {}) });
  }

  /** A checks command or CI failure: follow `onFailure` up to `maxTimes`, then wait for a person. */
  async checksFailed(run: RunRow, def: FactoryDefinition, stage: FactoryStage, data: Record<string, unknown>): Promise<void> {
    // Count this checks stage's own failed runs (stage runs are durable; the event log stops at its cap). The failing run itself is
    // not counted, so a replay after a crash (repairIdleRun) counts it once.
    const key = typeof data.stageRunId === "string" ? data.stageRunId : null;
    const previous = (await this.ctx.store.listStageRuns(run.id)).filter((row) => row.id !== key && row.stage_id === stage.id
      && row.stage_kind === "checks" && row.status === "finished" && checksRunFailed(row.result)).length;
    const logged = key !== null && (await this.ctx.store.listControlEvents(run.id)).some((event) => event.type === "checks.failed"
      && (event.data as { stageRunId?: unknown } | null)?.stageRunId === key);
    if (!logged) await this.ctx.store.appendRunEvent(run.id, { type: "checks.failed", data: { ...data, stageId: stage.id } });
    const target = stage.onFailure;
    if (target && previous < target.maxTimes) {
      await note(this.ctx, run, "Checks failed; sending the log back for a fix.");
      await this.goTo(run, def, target.goto);
      return;
    }
    await patchRun(this.ctx, run.id, (current) => (isActiveRun(current) ? {
      patch: { status: "waiting_human", currentStage: stage.id, currentStageKind: stage.kind, failureCode: "checks_failed" },
      event: { type: "run.waiting_human", data: { code: "checks_failed" } },
    } : null));
    await note(this.ctx, run, "The checks kept failing. A person needs to look; use /retry to run them again.");
  }

  private async waitForCi(run: RunRow, stage: FactoryStage): Promise<void> {
    await patchRun(this.ctx, run.id, (current) => (isActiveRun(current) ? {
      patch: { status: "waiting_ci", currentStage: stage.id, currentStageKind: stage.kind }, event: { type: "checks.waiting_ci", data: { stageId: stage.id } },
    } : null));
  }

  /** CI on the PR finished (ship poller or webhook). */
  async ciFinished(run: RunRow, passed: boolean, summary: string | null): Promise<void> {
    if (run.status !== "waiting_ci") return;
    const def = await loadDefinition(this.ctx, run);
    const stage = def?.stages.find((candidate) => candidate.id === run.current_stage);
    if (!def || !stage) return;
    const resumed = await patchRun(this.ctx, run.id, (current) => (current.status === "waiting_ci" ? { patch: { status: "running" } } : null));
    if (!resumed) return;
    if (passed) await this.goTo(resumed, def, stage.next);
    else {
      // Key the failure to the checks run that passed before CI, so a replay after a crash is not counted twice.
      const checksRun = (await orderedStageRuns(this.ctx, run.id)).filter((row) => row.stage_id === stage.id).at(-1);
      // The CI failure is kept on the checks run itself, which is what checksFailed counts.
      if (checksRun?.status === "finished" && !checksRunFailed(checksRun.result)) {
        await this.ctx.store.updateStageRun(checksRun.id, ["finished"], { result: { ...(checksRun.result as Record<string, unknown>), ciFailed: true } });
      }
      await this.checksFailed(resumed, def, stage, { source: "ci", summary: (summary ?? "").slice(0, 4000), ...(checksRun ? { stageRunId: checksRun.id } : {}) });
    }
  }

  /** The ship gate: card to In review, ask "Ready to merge?", then the poller waits for the merge. */
  async enterShipGate(run: RunRow, stage: FactoryStage): Promise<void> {
    const updated = await patchRun(this.ctx, run.id, (current) => (isActiveRun(current) ? {
      patch: { status: "waiting_human", currentStage: stage.id, currentStageKind: stage.kind, failureCode: null },
      event: { type: "ship.ready", data: { prNumber: current.pr_number } },
    } : null));
    if (!updated) return;
    // Recorded only once the card reached In review: until then an In progress card is our failed move, not a person's rework.
    if (await moveCard(this.ctx, updated, "ship_gate")) await this.ctx.store.appendRunEvent(run.id, { type: "ship.card_moved", data: {} });
    await note(this.ctx, updated, `Ready to merge?${updated.pr_url ? ` ${updated.pr_url}` : ""}`);
  }

  /** True once the card was moved to In review after the run's latest ship gate entry. */
  async shipGateCardMoved(runId: string): Promise<boolean> {
    const events = await this.ctx.store.listControlEvents(runId);
    const gate = events.findLast((event) => event.type === "ship.ready")?.seq ?? 0;
    return events.some((event) => event.type === "ship.card_moved" && event.seq > gate);
  }

  /** True when the run is parked at its ship gate. */
  async atShipGate(run: RunRow): Promise<boolean> {
    if (run.status !== "waiting_human" || !run.current_stage) return false;
    const def = await loadDefinition(this.ctx, run);
    return def?.stages.find((stage) => stage.id === run.current_stage)?.kind === "ship";
  }

  /** Re-run implement with new input (card moved back, member message, ship gate PR comments); refused while a stage is active. */
  async rework(runId: string, input: FactoryReworkInput): Promise<RunRow> {
    const ctx = this.ctx;
    const run = await ctx.store.getRun(runId);
    if (!run || !isActiveRun(run)) throw new FactoryError("run_not_active", 409);
    if (await ctx.store.activeStageRunForRun(run.id)) throw new FactoryError("stage_already_active", 409);
    const def = await loadDefinition(ctx, run);
    const implement = def ? this.firstImplement(def) : undefined;
    if (!def || !implement) throw new FactoryError("invalid_factory_file", 409);
    const messages = input.messages.slice(0, 20).map((message) => ({
      authorName: message.authorName.slice(0, 120), channel: message.channel, body: message.body.slice(0, 1500),
    }));
    // The decision commits with the run leaving the gate, so repairIdleRun replays it if its implement stage is never created.
    const updated = await patchRun(ctx, run.id, (current) => (isActiveRun(current) ? {
      patch: { interventionsDelta: 1, status: "running", currentStage: implement.id, currentStageKind: implement.kind, failureCode: null },
      event: { type: "run.rework", data: { reason: input.reason, messages } },
    } : null));
    if (!updated) throw new FactoryError("run_not_active", 409);
    await this.startRework(updated, def);
    return (await ctx.store.getRun(run.id)) ?? updated;
  }

  /** The card back to In progress and implement for the run's saved rework (also replayed by repairIdleRun). */
  async startRework(run: RunRow, def: FactoryDefinition): Promise<void> {
    await moveCard(this.ctx, run, "rework");
    await this.schedule(run, def, this.firstImplement(def)!);
  }

  /** Re-run the run's latest stage (resume after pause, /retry); a run parked at its ship gate returns to the gate. */
  async rerunLatest(run: RunRow): Promise<void> {
    const def = await loadDefinition(this.ctx, run);
    if (!def) return;
    const current = def.stages.find((candidate) => candidate.id === run.current_stage);
    if (current?.kind === "ship") {
      // Ship gates have no stage run: re-running the last worker stage would repeat finished work.
      await this.enterShipGate(run, current);
      return;
    }
    const rows = await orderedStageRuns(this.ctx, run.id);
    const latest = [...rows].reverse().find((row) => row.kind === "stage");
    const stage = def.stages.find((candidate) => candidate.id === (latest?.stage_id ?? run.current_stage));
    if (!latest || !stage) {
      await this.enterStage(run, def, stage ?? def.stages[0]!);
      return;
    }
    await this.enterStage(run, def, stage, {
      kind: latest.stage_kind as DispatchKind, ...(latest.role_id ? { roleId: latest.role_id } : {}),
    });
  }

  /** Budgets (spec "Stage engine" 5): passing one cancels the active stage and fails the run. */
  async checkBudgets(runId: string): Promise<boolean> {
    const run = await this.ctx.store.getRun(runId);
    if (!run || !isActiveRun(run)) return false;
    const def = await loadDefinition(this.ctx, run);
    if (!def) return false;
    const cost = Number(run.cost_usd);
    const overCost = cost > 0 && cost >= def.budgets.maxCostUsd;
    // Run time is time spent working in stages; waiting at the ship gate, on CI or on a person does not count.
    const nowMs = this.ctx.now().getTime();
    const ms = (value: Date | string | null) => (value ? new Date(value).getTime() : null);
    let workedMs = 0;
    const working = new Map<string, { start: number; end: number }>();
    for (const row of await this.ctx.store.listStageRuns(run.id)) {
      const start = ms(row.started_at);
      if (start === null) continue;
      const end = ms(row.finished_at) ?? nowMs;
      working.set(row.id, { start, end });
      workedMs += end - start;
    }
    for (const question of await this.ctx.store.listQuestions(run.id)) {
      // Time a stage spent blocked on a person's answer is not working time; only the overlap with that
      // stage's counted time is taken off (a PR-limits approval asked after its stage ended overlaps nothing).
      const window = question.stage_run_id ? working.get(question.stage_run_id) : undefined;
      if (!window) continue;
      const asked = ms(question.created_at)!;
      const end = ms(question.answered_at) ?? (question.status === "open" ? nowMs : Math.min(nowMs, ms(question.expires_at)!));
      workedMs -= Math.max(0, Math.min(end, window.end) - Math.max(asked, window.start));
    }
    const overTime = workedMs > def.budgets.maxRunMinutes * 60_000;
    if (!overCost && !overTime) return false;
    await cancelActiveStage(this.ctx, run, "budget_exceeded");
    await finishRun(this.ctx, run.id, { status: "failed", outcome: "failed", failureCode: "budget_exceeded" });
    return true;
  }

  /** Dispatch queued stage runs to employees that became free (reconcile tick). */
  async dispatchQueued(): Promise<number> {
    const ctx = this.ctx;
    let dispatched = 0;
    for (const queued of await ctx.store.listUnfinishedStageRuns()) {
      if (queued.status !== "queued" || queued.kind !== "stage" || !queued.run_id || !queued.role_id) continue;
      if (await ctx.runLock(queued.run_id, () => this.dispatchOne(queued))) dispatched += 1;
    }
    return dispatched;
  }

  private async dispatchOne(queued: StageRunRow): Promise<boolean> {
    const ctx = this.ctx;
    const run = await ctx.store.getRun(queued.run_id!);
    if (!run || !isActiveRun(run) || run.status === "paused" || !queued.role_id) return false;
    const candidates = await candidateEmployees(ctx, queued.role_id, { preferred: run.pinned_employee_id });
    for (const employee of candidates) {
      const pin = (await ctx.store.listEmployeeRoles([employee.id])).find((row) => row.role_id === queued.role_id);
      try {
        const row = await ctx.store.updateStageRun(queued.id, ["queued"], {
          status: "dispatched", employeeId: employee.id, roleVersion: pin?.role_version ?? null,
          accessSource: employee.access_source as "matrix_ai" | "own_login", nextAttemptAt: this.unsentDeadline(),
        }, { type: "stage.dispatched", data: { stageId: queued.stage_id, employeeId: employee.id } });
        await this.markRunning(run, queued.stage_id, queued.stage_kind as StageKind);
        await this.send(row);
        return true;
      } catch (error) {
        if (error instanceof FactoryError && error.code === "employee_busy") continue;
        if (error instanceof FactoryError && error.code === "revision_conflict") return false;
        throw error;
      }
    }
    return false;
  }
}
