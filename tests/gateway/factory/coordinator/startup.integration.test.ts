import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyMergedOutcome } from "../../../../packages/gateway/src/factory/coordinator/index.js";
import { IMPLEMENT_DONE, createCoordinatorFixture, lastDispatch, type CoordinatorFixture } from "./helpers.js";

describe("classifyMergedOutcome", () => {
  const opened = new Date("2026-11-29T10:00:00.000Z");
  const app = ["matrix-factory[bot]"];

  it("is merged_clean when every commit after the PR opened is the app's", () => {
    expect(classifyMergedOutcome([
      { authorLogin: "hamedmp", committedAt: "2026-11-29T09:00:00.000Z" },
      { authorLogin: "Matrix-Factory[bot]", committedAt: "2026-11-29T10:30:00.000Z" },
    ], opened, app)).toBe("merged_clean");
    expect(classifyMergedOutcome([], opened, app)).toBe("merged_clean");
  });

  // Fault detected: a person's fix-up commit before merge was counted as a clean factory merge.
  it("is merged_rework when anyone else committed after the PR opened, or the author is unknown", () => {
    expect(classifyMergedOutcome([{ authorLogin: "nima", committedAt: "2026-11-29T10:05:00.000Z" }], opened, app)).toBe("merged_rework");
    expect(classifyMergedOutcome([{ authorLogin: null, committedAt: "2026-11-29T10:05:00.000Z" }], opened, app)).toBe("merged_rework");
  });
});

let fx: CoordinatorFixture;

describe("coordinator restart", () => {
  beforeEach(async () => {
    fx = await createCoordinatorFixture();
    await fx.hire("emp_ada000001", "ada", ["engineer"]);
    await fx.hire("emp_rex000001", "rex", ["reviewer"]);
  });
  afterEach(async () => { await fx.destroy(); });

  // Fault detected: a coordinator restart dispatched a stage that was still running on its runner.
  it("leaves dispatched and running stages alone on restart", async () => {
    await fx.card("task_live");
    await fx.coordinator.tick();
    const implement = lastDispatch(fx);
    await fx.emit(implement.stageRunId, { kind: "started", terminalRef: "main:tab_1" });
    const restarted = fx.restart();
    const results = await restarted.reconcileOnStart();
    expect(results).toEqual([expect.objectContaining({ action: "none" })]);
    await restarted.tick();
    expect(fx.relay.dispatches()).toHaveLength(1);
    expect((await fx.store.getStageRun(implement.stageRunId))?.status).toBe("running");
    await restarted.stop();
  });

  // Fault detected: a stage that finished just before a crash left the run stuck, or advanced twice.
  it("advances a run whose last stage finished before the crash, exactly once", async () => {
    await fx.card("task_crash");
    await fx.coordinator.tick();
    const implement = lastDispatch(fx);
    // The runner's finished event committed, but the coordinator died before advancing.
    await fx.store.applyStageEvent(implement.stageRunId, 1, {}, { type: "stage.finished" });
    await fx.store.updateStageRun(implement.stageRunId, ["dispatched"], { status: "finished", result: IMPLEMENT_DONE, finishedAt: new Date() });

    const restarted = fx.restart();
    expect(await restarted.reconcileOnStart()).toEqual([expect.objectContaining({ action: "advanced" })]);
    expect(await restarted.reconcileOnStart()).toEqual([expect.objectContaining({ action: "none" })]);
    const reviews = fx.relay.dispatches().filter((dispatch) => dispatch.stageKind === "review");
    expect(reviews).toHaveLength(1);
    await restarted.stop();
  });

  it("reconciles unfinished runs against their cards on start", async () => {
    await fx.card("task_gone");
    await fx.coordinator.tick();
    await fx.move("task_gone", "canceled");
    const restarted = fx.restart();
    await restarted.reconcileOnStart();
    expect((await fx.store.listRuns({ taskId: "task_gone" })).rows[0]).toMatchObject({ status: "cancelled" });
    await restarted.stop();
  });

  it("starts a claimed run that never got its first stage", async () => {
    await fx.card("task_claimed");
    const card = (await fx.tasks.getTask({ ownerId: "user_owner", projectId: "proj_demo" }, "task_claimed"))!;
    await fx.store.claimRun({
      ownerId: "user_owner", taskId: "task_claimed", cardRevision: Number(card.revision), runId: "run_claimed01", projectId: "proj_demo",
      taskKey: "MOS-1", title: "Card", factoryId: "matrix-os", factoryVersion: 1, source: "board",
    });
    const restarted = fx.restart();
    expect(await restarted.reconcileOnStart()).toEqual([{ runId: "run_claimed01", action: "started" }]);
    expect(lastDispatch(fx)).toMatchObject({ runId: "run_claimed01", stageKind: "implement" });
    await restarted.stop();
  });
});
