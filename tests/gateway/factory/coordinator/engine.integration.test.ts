import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CHECKS_PASSED, IMPLEMENT_DONE, REVIEW_CLEAN, createCoordinatorFixture, factoryYaml, lastDispatch, type CoordinatorFixture,
} from "./helpers.js";

let fx: CoordinatorFixture;
afterEach(async () => { await fx.destroy(); });

const FINDINGS = { findings: [{ title: "Missing test" }, { title: "Unchecked error" }, { title: "Rename" }], blocking: 3 };
const PR = { kind: "pr_opened" as const, prNumber: 3770, prUrl: "https://github.com/HamedMP/matrix-os/pull/3770", branch: "factory/run-x", headSha: "a".repeat(40) };

async function startCard(taskId = "task_engine") {
  await fx.card(taskId);
  await fx.coordinator.tick();
  const run = await fx.activeRun(taskId);
  if (!run) throw new Error("run not started");
  return run;
}

describe("stage engine", () => {
  beforeEach(async () => {
    fx = await createCoordinatorFixture();
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_lin000001", "lin", ["engineer"]);
    await fx.hire("emp_rex000001", "rex", ["reviewer"]);
  });

  // Fault detected: review findings were dropped, or a fix went to the reviewer instead of the fix role.
  it("runs review rounds through the fix role and continues to checks once clean", async () => {
    const run = await startCard();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, { kind: "accepted" });
    await fx.emit(implement.stageRunId, PR);
    await fx.emit(implement.stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
    const review1 = lastDispatch(fx);
    expect(review1).toMatchObject({ stageKind: "review", slot: "rex", options: { reviewRound: 1, maxRounds: 3 }, prNumber: 3770 });

    await fx.complete(review1.stageRunId, FINDINGS);
    const fix = lastDispatch(fx);
    expect(fix).toMatchObject({ stageKind: "implement", stageId: "review", role: { id: "engineer" } });
    expect(["ada", "lin"]).toContain(fix.slot);
    expect(fix.prior).toMatchObject({ kind: "review_findings", findings: FINDINGS });

    await fx.complete(fix.stageRunId, IMPLEMENT_DONE);
    const review2 = lastDispatch(fx);
    expect(review2).toMatchObject({ stageKind: "review", options: { reviewRound: 2 } });
    await fx.complete(review2.stageRunId, REVIEW_CLEAN);
    const checks = lastDispatch(fx);
    expect(checks).toMatchObject({ stageKind: "checks", options: { command: "pnpm exec vitest run --changed origin/main" } });
    // Checks run on the computer that implemented the last change.
    expect(checks.employeeId).toBe(fix.employeeId);
    expect((await fx.store.getRun(run.id))?.pr_number).toBe(3770);
  });

  // Fault detected: an endless review loop when findings never cleared.
  it("fails the run with review_rounds_exhausted after maxRounds", async () => {
    await fx.saveFactory(factoryYaml(fx.template, [["maxRounds: 3", "maxRounds: 2"]]));
    const run = await startCard();
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    for (let round = 0; round < 2; round += 1) {
      await fx.complete(lastDispatch(fx).stageRunId, FINDINGS);
      if (round === 0) await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    }
    const ended = await fx.store.getRun(run.id);
    expect(ended).toMatchObject({ status: "failed", failure_code: "review_rounds_exhausted", outcome: "failed" });
  });

  // Fault detected: failing checks looped forever, or the log never reached the next implement.
  it("sends a checks failure back to implement at most maxTimes, then waits for a person", async () => {
    const run = await startCard();
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    for (let failure = 1; failure <= 3; failure += 1) {
      const checks = lastDispatch(fx);
      expect(checks.stageKind).toBe("checks");
      await fx.complete(checks.stageRunId, { passed: false, exitCode: 1, outputTail: `FAIL login.test.ts #${failure}` });
      if (failure === 3) break;
      const retry = lastDispatch(fx);
      expect(retry).toMatchObject({ stageKind: "implement", stageId: "implement" });
      expect(retry.prior).toMatchObject({ kind: "checks_failed", result: { outputTail: `FAIL login.test.ts #${failure}` } });
      await fx.complete(retry.stageRunId, IMPLEMENT_DONE);
      await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    }
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", failure_code: "checks_failed" });
  });

  // Fault detected: a later checks stage spent its own onFailure budget on an earlier stage's failures.
  it("counts checks failures per checks stage", async () => {
    await fx.saveFactory(factoryYaml(fx.template, [[
      "    onFailure: { goto: implement, maxTimes: 2 }\n    next: ship",
      "    onFailure: { goto: implement, maxTimes: 1 }\n    next: integration\n  - id: integration\n    kind: checks\n    command: \"pnpm test:integration\"\n    requireCi: false\n    onFailure: { goto: implement, maxTimes: 1 }\n    next: ship",
    ]]));
    const run = await startCard();
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, { passed: false, exitCode: 1, outputTail: "FAIL unit" });
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    const integration = lastDispatch(fx);
    expect(integration).toMatchObject({ stageKind: "checks", stageId: "integration" });
    await fx.complete(integration.stageRunId, { passed: false, exitCode: 1, outputTail: "FAIL integration" });
    expect(lastDispatch(fx)).toMatchObject({ stageKind: "implement", prior: { kind: "checks_failed", result: { outputTail: "FAIL integration" } } });
    expect((await fx.store.getRun(run.id))?.status).toBe("running");
  });

  it("waits for CI when requireCi is set and follows the CI result", async () => {
    await fx.saveFactory(factoryYaml(fx.template).replace("requireCi: false", "requireCi: true"));
    const run = await startCard();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, PR);
    await fx.emit(implement.stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    expect((await fx.store.getRun(run.id))?.status).toBe("waiting_ci");

    fx.github.prs.set(3770, { state: "open", mergedAt: null, checks: "failure", checksSummary: "lint failed" });
    await fx.coordinator.onPrEvent({ repo: "HamedMP/matrix-os", prNumber: 3770, action: "checks_completed" });
    const fix = lastDispatch(fx);
    expect(fix).toMatchObject({ stageKind: "implement", prior: { kind: "checks_failed", source: "ci", summary: "lint failed" } });

    await fx.complete(fix.stageRunId, IMPLEMENT_DONE);
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    fx.github.prs.set(3770, { state: "open", mergedAt: null, checks: "success" });
    await fx.coordinator.onPrEvent({ repo: "HamedMP/matrix-os", prNumber: 3770, action: "checks_completed" });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", current_stage: "ship" });
  });

  // Fault detected: a stalled agent failed the whole run instead of retrying once elsewhere.
  it("retries a retryable failure once on another employee, then fails the run", async () => {
    const run = await startCard();
    const first = lastDispatch(fx);
    await fx.emit(first.stageRunId, { kind: "failed", code: "stalled", retryable: true });
    const retry = lastDispatch(fx);
    expect(retry).toMatchObject({ stageKind: "implement", attempt: 2 });
    expect(retry.employeeId).not.toBe(first.employeeId);
    await fx.emit(retry.stageRunId, { kind: "failed", code: "stalled", retryable: true });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "failed", failure_code: "stalled" });
    expect(fx.relay.dispatches()).toHaveLength(2);
  });

  const advance = async (ms: number) => {
    fx.clock.now = new Date(fx.clock.now.getTime() + ms);
    await fx.coordinator.tick();
  };

  // Fault detected: an employee that was asleep or restarting lost the stage at once instead of being retried.
  it("retries an unreachable computer after 30 s, 2 min and 10 min, then on another employee once", async () => {
    fx.relay.reply = (slot) => (slot === "ada" ? { status: 503 } : { status: 202 });
    const run = await startCard();
    const slots = () => fx.relay.dispatches().map((dispatch) => dispatch.slot);
    expect(slots()).toEqual(["ada"]);
    const first = lastDispatch(fx);
    expect(await fx.store.getStageRun(first.stageRunId)).toMatchObject({ status: "dispatched", dispatch_retries: 1 });
    // Not before each delay has passed.
    await advance(29_000);
    expect(slots()).toEqual(["ada"]);
    await advance(1_000);
    expect(slots()).toEqual(["ada", "ada"]);
    await advance(119_000);
    expect(slots()).toEqual(["ada", "ada"]);
    await advance(1_000);
    expect(slots()).toEqual(["ada", "ada", "ada"]);
    await advance(599_000);
    expect(slots()).toEqual(["ada", "ada", "ada"]);
    // The same stage run is resent (the runner dedupes it), and nothing is cancelled while it is retried.
    expect(new Set(fx.relay.dispatches().map((dispatch) => dispatch.stageRunId))).toEqual(new Set([first.stageRunId]));
    expect(fx.relay.ofType("stage.cancel")).toEqual([]);
    await advance(1_000);
    expect(slots()).toEqual(["ada", "ada", "ada", "ada", "lin"]);
    expect(lastDispatch(fx)).toMatchObject({ attempt: 2, employeeId: "emp_lin000001" });
    expect((await fx.store.getRun(run.id))?.status).toBe("running");
    // Fault detected: a dispatch whose outcome was unknown kept running on the first computer while a second one took the run.
    expect(fx.relay.ofType("stage.cancel")).toEqual([expect.objectContaining({ stageRunId: first.stageRunId, slot: "ada", reason: "dispatch_unreachable" })]);
  });

  it("fails dispatch_unreachable when the other employee cannot be reached either", async () => {
    fx.relay.reply = () => ({ status: 503 });
    const run = await startCard();
    for (const ms of [30_000, 120_000, 600_000]) await advance(ms);
    expect(fx.relay.dispatches().map((dispatch) => dispatch.slot)).toEqual(["ada", "ada", "ada", "ada", "lin"]);
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "failed", failure_code: "dispatch_unreachable" });
  });

  // Fault detected: a coordinator restart forgot a pending retry, leaving the stage dispatched to nobody.
  it("keeps the retry schedule across a coordinator restart", async () => {
    fx.relay.reply = (slot) => (slot === "ada" && fx.relay.dispatches().length < 2 ? { status: 503 } : { status: 202 });
    await startCard();
    const first = lastDispatch(fx);
    await fx.coordinator.stop();
    fx.coordinator = fx.restart();
    await fx.coordinator.reconcileOnStart();
    await advance(30_000);
    expect(fx.relay.dispatches().map((dispatch) => dispatch.slot)).toEqual(["ada", "ada"]);
    expect(await fx.store.getStageRun(first.stageRunId)).toMatchObject({ status: "dispatched", next_attempt_at: null });
    await fx.emit(first.stageRunId, { kind: "accepted" });
    await advance(600_000);
    expect(fx.relay.dispatches()).toHaveLength(2);
  });

  // Fault detected: usage past the budget kept the agent running and spending.
  it("cancels the active stage and fails budget_exceeded when usage passes the budget", async () => {
    const run = await startCard();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, { kind: "started", terminalRef: null });
    await fx.emit(implement.stageRunId, {
      kind: "usage", inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 61, costBasis: "metered",
    });
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "failed", failure_code: "budget_exceeded" });
    expect(fx.relay.ofType("stage.cancel")).toEqual([expect.objectContaining({ stageRunId: implement.stageRunId, reason: "budget_exceeded", slot: implement.slot })]);
    expect((await fx.store.getStageRun(implement.stageRunId))?.status).toBe("cancelled");
  });

  // Fault detected: respond steps (talking to an idle employee) spent past the run's budget without failing the run.
  it("re-checks the run budget on respond-step usage", async () => {
    const run = await startCard("task_respond_budget");
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", current_stage: "ship" });
    const thread = (await fx.store.threadForRun(run.id))!;
    // The conversation's handler records respond usage (threads/respond-events.ts); the coordinator owns the budget.
    fx.coordinator.setRespondEvents({
      async handle(message) {
        if (message.event.kind === "usage") {
          await fx.store.addStageUsage(message.stageRunId, {
            inputTokens: message.event.inputTokens, outputTokens: message.event.outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0,
            costUsd: message.event.costUsd, costBasis: message.event.costBasis,
          });
        }
        return { status: 200, applied: true };
      },
    });
    const respond = await fx.store.createStageRun({
      id: "stg_respond00001", runId: run.id, threadId: thread.id, stageId: "respond", stageKind: null, kind: "respond", attempt: 1,
      employeeId: "emp_lin000001", status: "running",
    });
    const usage = { kind: "usage" as const, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 61, costBasis: "metered" as const };
    const result = await fx.coordinator.onStageEvent({
      type: "stage.event", stageRunId: respond.id, runId: run.id, employeeId: "emp_lin000001", seq: 1, at: fx.clock.now.toISOString(), event: usage,
    }, { slot: "lin" });
    expect(result.status).toBe(200);
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "failed", failure_code: "budget_exceeded" });
  });

  // Fault detected: a run parked at the ship gate for days failed budget_exceeded, or a stuck agent ran past the time budget.
  it("counts working time against maxRunMinutes, not time waiting at the ship gate", async () => {
    const run = await startCard("task_time");
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, { kind: "started", terminalRef: null });
    fx.clock.now = new Date(fx.clock.now.getTime() + 10 * 60_000);
    await fx.emit(implement.stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    fx.clock.now = new Date(fx.clock.now.getTime() + 3 * 24 * 3_600_000);
    await fx.coordinator.tick();
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", current_stage: "ship" });

    await fx.coordinator.requestRework(run.id, { reason: "message", messages: [] });
    await fx.emit(lastDispatch(fx).stageRunId, { kind: "started", terminalRef: null });
    fx.clock.now = new Date(fx.clock.now.getTime() + 351 * 60_000);
    await fx.coordinator.tick();
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "failed", failure_code: "budget_exceeded" });
  });

  // Fault detected: the same Linear issue started two runs (delegation and board sync at once).
  it("starts one run when Linear delegation and the board tick reach the same card together", async () => {
    await fx.card("task_linear");
    const [linear] = await Promise.all([
      fx.coordinator.claimCard("task_linear", "linear"), fx.coordinator.tick(), fx.coordinator.claimCard("task_linear", "board"),
    ]);
    expect((await fx.store.listRuns({ taskId: "task_linear" })).rows).toHaveLength(1);
    expect(linear).toMatchObject({ ok: true, run: { source: "linear" } });
    expect(fx.relay.dispatches()).toHaveLength(1);
  });

  // Fault detected: a redelivered runner event advanced the run twice.
  it("applies each runner event seq once and refuses gaps", async () => {
    await startCard();
    const implement = lastDispatch(fx);
    const row = (await fx.store.getStageRun(implement.stageRunId))!;
    const send = (seq: number) => fx.coordinator.onStageEvent({
      type: "stage.event", stageRunId: row.id, runId: row.run_id, employeeId: row.employee_id!, seq, at: fx.clock.now.toISOString(),
      event: seq === 1 ? { kind: "accepted" } : { kind: "finished", result: IMPLEMENT_DONE },
    }, { slot: implement.slot });
    expect((await send(1)).status).toBe(200);
    expect((await send(3)).status).toBe(409);
    expect((await send(2)).status).toBe(200);
    expect(await send(2)).toMatchObject({ status: 200, body: { ok: true, result: { duplicate: true } } });
    expect(fx.relay.dispatches().filter((dispatch) => dispatch.stageKind === "review")).toHaveLength(1);
  });

  it("refuses events from a computer that does not hold the stage", async () => {
    await startCard();
    const implement = lastDispatch(fx);
    const row = (await fx.store.getStageRun(implement.stageRunId))!;
    const result = await fx.coordinator.onStageEvent({
      type: "stage.event", stageRunId: row.id, runId: row.run_id, employeeId: row.employee_id!, seq: 1, at: fx.clock.now.toISOString(),
      event: { kind: "finished", result: IMPLEMENT_DONE },
    }, { slot: "rex" });
    expect(result.status).toBe(403);
    expect((await fx.store.getStageRun(row.id))?.status).toBe("dispatched");
  });

  it("queues a stage when no employee is free and dispatches it once one is", async () => {
    await fx.store.retireEmployee("emp_rex000001", 1);
    const run = await startCard();
    await fx.complete(lastDispatch(fx).stageRunId, IMPLEMENT_DONE);
    const queued = await fx.store.activeStageRunForRun(run.id);
    expect(queued).toMatchObject({ status: "queued", stage_kind: "review", employee_id: null });
    await fx.hire("emp_rex000002", "rex2", ["reviewer"]);
    await fx.coordinator.tick();
    expect(lastDispatch(fx)).toMatchObject({ stageRunId: queued!.id, slot: "rex2", stageKind: "review" });
  });
});

describe("ship gate rework", () => {
  beforeEach(async () => {
    fx = await createCoordinatorFixture();
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_rex000001", "rex", ["reviewer"]);
  });

  // Fault detected: a PR review comment at the ship gate was lost, or the run skipped review and checks after the fix.
  it("loops a PR comment at the ship gate through implement, review and checks back to the gate", async () => {
    const run = await startCard("task_shiprework");
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, PR);
    await fx.emit(implement.stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
    await expect(fx.coordinator.requestRework(run.id, { reason: "pr_comment", messages: [] })).rejects.toMatchObject({ code: "stage_already_active" });
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", current_stage: "ship" });

    await fx.coordinator.requestRework(run.id, {
      reason: "pr_comment", messages: [{ authorName: "Nima", body: "Please rename useToggle to useSettingsToggle", channel: "github" }],
    });
    const rework = lastDispatch(fx);
    expect(rework).toMatchObject({
      stageKind: "implement", stageId: "implement", branch: "factory/run-x", prNumber: 3770,
      prior: { kind: "rework", reason: "pr_comment", messages: [{ authorName: "Nima", body: "Please rename useToggle to useSettingsToggle", channel: "github" }] },
    });
    await fx.complete(rework.stageRunId, IMPLEMENT_DONE);
    // A rework starts a fresh set of review rounds.
    expect(lastDispatch(fx)).toMatchObject({ stageKind: "review", options: { reviewRound: 1 } });
    await fx.complete(lastDispatch(fx).stageRunId, REVIEW_CLEAN);
    await fx.complete(lastDispatch(fx).stageRunId, CHECKS_PASSED);
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", current_stage: "ship", interventions: 1 });
  });

  it("reacts to a board signal without waiting for the next tick", async () => {
    const { createFactoryBoardEventSource } = await import("../../../../packages/gateway/src/factory/coordinator/index.js");
    const source = createFactoryBoardEventSource(() => undefined);
    const live = fx.restart({ boardEvents: source.events });
    await live.start();
    await fx.card("task_signal");
    source.emit({ type: "task.created", taskId: "task_signal" });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(await fx.activeRun("task_signal")).toMatchObject({ status: "running" });
    await live.stop();
  });
});

describe("unverified harnesses in local test mode", () => {
  beforeEach(async () => {
    fx = await createCoordinatorFixture();
  });

  async function hire(id: string, slot: string, roleId: string, local: boolean) {
    const role = (await fx.registry.getRole(roleId))!;
    await fx.store.createEmployee({
      id, name: slot, runtimeSlot: slot, local, accessSource: "own_login", status: "ready", roles: [{ roleId, roleVersion: role.version }],
    });
  }

  async function threadBodies(runId: string) {
    const thread = (await fx.store.threadForRun(runId))!;
    return (await fx.store.listMessages(thread.id, { limit: 200 })).map((message) => message.body);
  }

  // Fault detected: a local run used a harness that never passed the live check without telling anyone in the run thread.
  it("notes once per stage in the run thread when a local employee runs a harness the spike has not verified", async () => {
    await hire("emp_loc000001", "local-aaaaaaaaaaaa", "engineer", true);
    await hire("emp_loc000002", "local-bbbbbbbbbbbb", "reviewer", true);
    const run = await startCard("task_unverified");
    const notes = (await threadBodies(run.id)).filter((body) => body.includes("Unverified harness"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("claude");
    expect(notes[0]).toContain("local test mode");
  });

  it("adds no note for employees on factory computers", async () => {
    await hire("emp_rem000001", "ada", "engineer", false);
    await hire("emp_rem000002", "rex", "reviewer", false);
    const run = await startCard("task_remote");
    expect((await threadBodies(run.id)).some((body) => body.includes("Unverified harness"))).toBe(false);
  });
});
