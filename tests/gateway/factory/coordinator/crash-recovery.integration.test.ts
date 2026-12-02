import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCardAutomation } from "../../../../packages/gateway/src/factory/coordinator/automation.js";
import { blockingFindings } from "../../../../packages/gateway/src/factory/coordinator/engine.js";
import { cancelActiveStage, finishRun } from "../../../../packages/gateway/src/factory/coordinator/run-ops.js";
import { createCoordinatorStartup } from "../../../../packages/gateway/src/factory/coordinator/startup.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { CHECKS_PASSED, IMPLEMENT_DONE, REVIEW_CLEAN, SCOPE, createEngineFixture, type EngineFixture } from "./engine-fixture.js";

const PR = { kind: "pr_opened" as const, prNumber: 41, prUrl: "https://github.com/HamedMP/matrix-os/pull/41", branch: "factory/run-x", headSha: "a".repeat(40) };
let fx: EngineFixture;

async function startCard(taskId: string) {
  await fx.card(taskId);
  await fx.reconciler.tick();
  const run = await fx.activeRun(taskId);
  if (!run) throw new Error("run not started");
  return run;
}
async function toShipGate(taskId: string) {
  const run = await startCard(taskId);
  const implement = fx.lastDispatch();
  await fx.emit(implement.stageRunId, { kind: "accepted" });
  await fx.emit(implement.stageRunId, PR);
  await fx.emit(implement.stageRunId, { kind: "finished", result: IMPLEMENT_DONE });
  await fx.complete(fx.lastDispatch().stageRunId, REVIEW_CLEAN);
  await fx.complete(fx.lastDispatch().stageRunId, CHECKS_PASSED);
  expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", current_stage: "ship" });
  return run;
}
const cardStatus = async (taskId: string) => (await fx.tasks.getTask(SCOPE, taskId))?.status;
const restart = () => createCoordinatorStartup(fx.ctx, fx.engine, createCardAutomation(fx.ctx, fx.engine, fx.ship))();

describe("review gate findings", () => {
  // Fault detected: a review with only important or nit findings sent the change back for a fix and could exhaust the rounds.
  it("counts only findings whose severity is blocking", () => {
    const finding = (severity: string) => ({ severity, title: "t", body: "b" });
    expect(blockingFindings({ summary: "s", round: 1, findings: [finding("important"), finding("nit")] })).toBe(0);
    expect(blockingFindings({ summary: "s", round: 1, findings: [finding("blocking"), finding("nit"), finding("blocking")] })).toBe(2);
  });
});

describe("coordinator crash recovery", () => {
  beforeEach(async () => {
    fx = await createEngineFixture();
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_rex000001", "rex", ["reviewer"]);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.destroy();
  });

  // Fault detected: a rework saved at the ship gate never started after the coordinator stopped before creating its stage.
  it("replays a saved rework whose implement stage was never created", async () => {
    const run = await toShipGate("task_rework");
    const dispatches = fx.relay.ofType("stage.dispatch").length;
    const move = vi.spyOn(fx.board, "moveCard").mockRejectedValueOnce(new Error("board down"));
    vi.spyOn(fx.engine, "schedule").mockRejectedValueOnce(new Error("coordinator stopped"));
    await expect(fx.engine.rework(run.id, {
      reason: "message", messages: [{ authorName: "Nima", body: "Rename the hook", channel: "control_tower" }],
    })).rejects.toThrow("coordinator stopped");
    expect(fx.relay.ofType("stage.dispatch")).toHaveLength(dispatches);
    move.mockRestore();
    await restart();
    expect(fx.lastDispatch()).toMatchObject({
      stageKind: "implement", prior: { kind: "rework", messages: [{ authorName: "Nima", body: "Rename the hook" }] },
    });
    expect(await cardStatus("task_rework")).toBe("in_progress");
  });

  // Fault detected: a merged run ended while its card never reached Done because the board write failed.
  it("retries the Done move until it succeeds before ending a merged run", async () => {
    const run = await toShipGate("task_merged");
    fx.github.prs.set(41, { state: "merged", mergedAt: "2026-11-29T11:00:00.000Z", checks: "success" });
    const move = vi.spyOn(fx.board, "moveCard").mockRejectedValueOnce(new Error("board down"));
    await fx.ship.pollAll();
    move.mockRestore();
    await fx.ship.pollAll();
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "done", pr_state: "merged" });
    expect(await cardStatus("task_merged")).toBe("done");
  });

  // Fault detected: a card the factory moved to Done before a crash ended closed_by_person while GitHub could not be read.
  it("keeps a run whose card is Done when the merge cannot be read yet", async () => {
    const run = await toShipGate("task_unread");
    fx.github.prs.set(41, { state: "merged", mergedAt: "2026-11-29T11:00:00.000Z", checks: "success" });
    await fx.board.moveCard("task_unread", "merged", "factory:matrix-os");
    const commits = vi.spyOn(fx.github, "commits").mockRejectedValueOnce(new Error("GitHub down"));
    await fx.reconciler.tick();
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human" });
    commits.mockRestore();
    await fx.reconciler.tick();
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "done", outcome: "merged_clean" });
  });

  // Fault detected: a /pause or /stop interrupted after cancelling the stage left the run running with nothing to do, forever.
  it("parks a run whose stage a command cancelled before it could finish", async () => {
    const run = await startCard("task_paused");
    await cancelActiveStage(fx.ctx, run, "cancelled");
    expect(await restart()).toEqual([{ runId: run.id, action: "failed" }]);
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "waiting_human", failure_code: "cancelled" });
    const dispatches = fx.relay.ofType("stage.dispatch").length;
    await fx.commands.applyCommand(run.id, "retry", { member: true, actor: "user:user_owner" });
    expect(fx.relay.ofType("stage.dispatch")).toHaveLength(dispatches + 1);
  });

  // Fault detected: a run ended while its open questions stayed open, because the two writes committed separately.
  it("ends a run and closes its questions together", async () => {
    const run = await startCard("task_questions");
    const active = (await fx.store.activeStageRunForRun(run.id))!;
    await fx.store.createQuestion({ id: "q_open000001", runId: run.id, stageRunId: active.id, kind: "answer", prompt: "Which?", options: [] });
    vi.spyOn(FactoryRepository.prototype, "cancelOpenQuestions").mockRejectedValueOnce(new Error("connection lost"));
    await expect(finishRun(fx.ctx, run.id, { status: "cancelled", outcome: "cancelled" })).rejects.toThrow("connection lost");
    expect(await fx.store.getRun(run.id)).toMatchObject({ status: "running" });
  });
});
